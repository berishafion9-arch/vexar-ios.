import Foundation
import CoreBluetooth
import UIKit

/* Fehler mit Web-Bluetooth-Namen, damit die Web-App sie wie gewohnt anzeigt. */
struct BridgeError: Error {
    let name: String
    let message: String
}

/* Native Bluetooth-Brücke: übernimmt Suche, Verbinden, Dienste, Schreiben und Melden.
 * Alles läuft auf dem Haupt-Thread (CBCentralManager-Queue = main).
 */
final class BleBridge: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    static let shared = BleBridge()

    /* Wird von NativeBridge gesetzt: schickt Ereignisse (notification, disconnected) an die Seite. */
    var onEvent: ((String, [String: Any]) -> Void)?

    private var central: CBCentralManager!
    private var peripherals: [String: CBPeripheral] = [:]
    private var names: [String: String] = [:]
    private var chars: [String: [String: CBCharacteristic]] = [:]
    private var pendingConnect: [String: (Result<[String: Any], BridgeError>) -> Void] = [:]
    private var connectTimers: [String: Timer] = [:]
    private var servicesLeft: [String: Int] = [:]
    private var connectResult: [String: [String: Any]] = [:]
    private var pendingNotify: [String: (Result<Void, BridgeError>) -> Void] = [:]
    private var pendingWrites: [String: (Result<Void, BridgeError>) -> Void] = [:]
    private var pendingNoResp: [String: [(Result<Void, BridgeError>) -> Void]] = [:]

    private var picker: DevicePickerViewController?
    private var scanPrefixes: [String] = []
    private var scanAll = false
    private var scanCompletion: ((Result<(String, String), BridgeError>) -> Void)?
    private var startupRequests: [() -> Void] = []

    private override init() {
        super.init()
        central = CBCentralManager(delegate: self, queue: .main)
    }

    /* MARK: - Hilfen */

    private func normUuid(_ s: String) -> String {
        let u = s.uppercased()
        if u.count == 4 { return "0000" + u + "-0000-1000-8000-00805F9B34FB" }
        if u.count == 8 { return u + "-0000-1000-8000-00805F9B34FB" }
        return u
    }

    private func stateError() -> BridgeError? {
        switch central.state {
        case .poweredOn:
            return nil
        case .unauthorized:
            return BridgeError(name: "SecurityError", message: "Bluetooth-Berechtigung fehlt. Einstellungen → Datenschutz & Sicherheit → Bluetooth.")
        case .poweredOff:
            return BridgeError(name: "NotSupportedError", message: "Bluetooth ist aus. Schalte Bluetooth am iPhone ein.")
        case .unsupported:
            return BridgeError(name: "NotSupportedError", message: "Dieses Gerät hat kein Bluetooth.")
        default:
            return BridgeError(name: "NetworkError", message: "Bluetooth ist noch nicht bereit.")
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn {
            let queue = startupRequests
            startupRequests = []
            queue.forEach { $0() }
        }
    }

    /* MARK: - Gerätesuche */

    func requestDevice(prefixes: [String], all: Bool, presenter: UIViewController, completion: @escaping (Result<(String, String), BridgeError>) -> Void) {
        if central.state == .unknown || central.state == .resetting {
            startupRequests.append { [weak self, weak presenter] in
                guard let self = self, let presenter = presenter else {
                    completion(.failure(BridgeError(name: "NetworkError", message: "Abgebrochen")))
                    return
                }
                self.requestDevice(prefixes: prefixes, all: all, presenter: presenter, completion: completion)
            }
            return
        }
        if let err = stateError() {
            completion(.failure(err))
            return
        }
        if scanCompletion != nil {
            completion(.failure(BridgeError(name: "InvalidStateError", message: "Suche läuft bereits")))
            return
        }
        scanPrefixes = prefixes
        scanAll = all
        scanCompletion = completion

        let vc = DevicePickerViewController()
        vc.onSelect = { [weak self] peripheral in self?.finishScan(peripheral) }
        vc.onCancel = { [weak self] in self?.cancelScan() }
        picker = vc
        central.stopScan()
        presenter.present(vc, animated: true) { [weak self] in
            guard let self = self else { return }
            self.central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
        }
    }

    private func finishScan(_ peripheral: CBPeripheral) {
        central.stopScan()
        let id = peripheral.identifier.uuidString
        peripherals[id] = peripheral
        let cb = scanCompletion
        scanCompletion = nil
        picker?.dismiss(animated: true) { [weak self] in self?.picker = nil }
        cb?(.success((id, peripheral.name ?? "")))
    }

    private func cancelScan() {
        central.stopScan()
        let cb = scanCompletion
        scanCompletion = nil
        picker?.dismiss(animated: true) { [weak self] in self?.picker = nil }
        cb?(.failure(BridgeError(name: "NotFoundError", message: "Kein Gerät gewählt")))
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard scanCompletion != nil else { return }
        let advName = advertisementData[CBAdvertisementDataLocalNameKey] as? String
        let name = advName ?? peripheral.name ?? ""
        if !scanAll {
            if name.isEmpty { return }
            if !scanPrefixes.contains(where: { name.hasPrefix($0) }) { return }
        }
        var rssi = RSSI.intValue
        if rssi == 127 { rssi = -100 }
        picker?.upsert(peripheral: peripheral, name: name, rssi: rssi)
    }

    /* MARK: - Verbinden */

    func connect(id: String, completion: @escaping (Result<[String: Any], BridgeError>) -> Void) {
        guard let p = peripherals[id] else {
            completion(.failure(BridgeError(name: "NotFoundError", message: "Gerät nicht gefunden. Neu suchen.")))
            return
        }
        if p.state == .connected, let cached = connectResult[id], !(chars[id]?.isEmpty ?? true) {
            completion(.success(cached))
            return
        }
        pendingConnect[id] = completion
        p.delegate = self
        if p.state == .connected {
            startDiscovery(p)
        } else {
            connectTimers[id]?.invalidate()
            connectTimers[id] = Timer.scheduledTimer(withTimeInterval: 20, repeats: false) { [weak self] _ in
                guard let self = self, let cb = self.pendingConnect.removeValue(forKey: id) else { return }
                self.central.cancelPeripheralConnection(p)
                cb(.failure(BridgeError(name: "NetworkError", message: "Verbindung fehlgeschlagen (Zeitüberschreitung). Der Roller ist aus, zu weit weg oder schon mit einem anderen Handy verbunden.")))
            }
            central.connect(p, options: nil)
        }
    }

    private func startDiscovery(_ peripheral: CBPeripheral) {
        let id = peripheral.identifier.uuidString
        chars[id] = [:]
        servicesLeft[id] = -1
        connectResult[id] = nil
        peripheral.delegate = self
        peripheral.discoverServices(nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        startDiscovery(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier.uuidString
        connectTimers[id]?.invalidate()
        connectTimers[id] = nil
        if let cb = pendingConnect.removeValue(forKey: id) {
            cb(.failure(BridgeError(name: "NetworkError", message: error?.localizedDescription ?? "Verbindung fehlgeschlagen.")))
        }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier.uuidString
        connectTimers[id]?.invalidate()
        connectTimers[id] = nil
        chars[id] = nil
        connectResult[id] = nil
        servicesLeft[id] = nil
        pendingNotify = pendingNotify.filter { !$0.key.hasPrefix(id + "|") }
        for (k, cb) in pendingWrites where k.hasPrefix(id + "|") {
            cb(.failure(BridgeError(name: "NetworkError", message: "Verbindung getrennt.")))
        }
        pendingWrites = pendingWrites.filter { !$0.key.hasPrefix(id + "|") }
        if let list = pendingNoResp.removeValue(forKey: id) {
            list.forEach { $0(.failure(BridgeError(name: "NetworkError", message: "Verbindung getrennt."))) }
        }
        if let cb = pendingConnect.removeValue(forKey: id) {
            cb(.failure(BridgeError(name: "NetworkError", message: error?.localizedDescription ?? "Verbindung fehlgeschlagen.")))
        } else {
            onEvent?("disconnected", ["id": id])
        }
    }

    func disconnect(id: String, completion: @escaping (Result<Void, BridgeError>) -> Void) {
        if let p = peripherals[id] {
            central.cancelPeripheralConnection(p)
        }
        completion(.success(()))
    }

    /* MARK: - Dienste und Merkmale */

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let id = peripheral.identifier.uuidString
        if let error = error {
            connectTimers[id]?.invalidate()
            connectTimers[id] = nil
            if let cb = pendingConnect.removeValue(forKey: id) {
                cb(.failure(BridgeError(name: "NetworkError", message: error.localizedDescription)))
            }
            return
        }
        let services = peripheral.services ?? []
        if services.isEmpty {
            finishConnect(peripheral)
            return
        }
        servicesLeft[id] = services.count
        for s in services {
            peripheral.discoverCharacteristics(nil, for: s)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let id = peripheral.identifier.uuidString
        let svc = normUuid(service.uuid.uuidString)
        if error == nil {
            var map = chars[id] ?? [:]
            for c in service.characteristics ?? [] {
                map[svc + "|" + normUuid(c.uuid.uuidString)] = c
            }
            chars[id] = map
        }
        let left = (servicesLeft[id] ?? 0) - 1
        servicesLeft[id] = left
        if left <= 0 {
            finishConnect(peripheral)
        }
    }

    private func finishConnect(_ peripheral: CBPeripheral) {
        let id = peripheral.identifier.uuidString
        connectTimers[id]?.invalidate()
        connectTimers[id] = nil
        guard let cb = pendingConnect.removeValue(forKey: id) else { return }
        if let n = peripheral.name, !n.isEmpty { names[id] = n }
        let name = names[id] ?? ""

        var svcList: [[String: Any]] = []
        for service in peripheral.services ?? [] {
            let svcUuid = normUuid(service.uuid.uuidString)
            var chList: [[String: Any]] = []
            for c in service.characteristics ?? [] {
                let pr = c.properties
                let props: [String: Any] = [
                    "broadcast": pr.contains(.broadcast),
                    "read": pr.contains(.read),
                    "writeWithoutResponse": pr.contains(.writeWithoutResponse),
                    "write": pr.contains(.write),
                    "notify": pr.contains(.notify),
                    "indicate": pr.contains(.indicate),
                    "authenticatedSignedWrites": pr.contains(.authenticatedSignedWrites)
                ]
                let maxNo = min(180, max(20, peripheral.maximumWriteValueLength(for: .withoutResponse)))
                let maxWith = min(512, max(20, peripheral.maximumWriteValueLength(for: .withResponse)))
                chList.append([
                    "uuid": normUuid(c.uuid.uuidString),
                    "properties": props,
                    "maxWriteWithoutResponse": maxNo,
                    "maxWriteWithResponse": maxWith
                ])
            }
            svcList.append(["uuid": svcUuid, "characteristics": chList])
        }
        let result: [String: Any] = ["id": id, "name": name, "services": svcList]
        connectResult[id] = result
        cb(.success(result))
    }

    /* MARK: - Melden (Notifications) */

    func setNotify(id: String, service: String, char: String, enable: Bool, completion: @escaping (Result<Void, BridgeError>) -> Void) {
        let svc = normUuid(service)
        let cu = normUuid(char)
        guard let p = peripherals[id], p.state == .connected, let c = chars[id]?[svc + "|" + cu] else {
            completion(.failure(BridgeError(name: "NetworkError", message: "Nicht verbunden.")))
            return
        }
        let key = id + "|" + svc + "|" + cu
        pendingNotify[key] = completion
        p.setNotifyValue(enable, for: c)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        let id = peripheral.identifier.uuidString
        let svc = normUuid(characteristic.service?.uuid.uuidString ?? "")
        let key = id + "|" + svc + "|" + normUuid(characteristic.uuid.uuidString)
        if let cb = pendingNotify.removeValue(forKey: key) {
            if let error = error {
                cb(.failure(BridgeError(name: "NetworkError", message: error.localizedDescription)))
            } else {
                cb(.success(()))
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard error == nil, let value = characteristic.value else { return }
        let id = peripheral.identifier.uuidString
        let svc = normUuid(characteristic.service?.uuid.uuidString ?? "")
        let cu = normUuid(characteristic.uuid.uuidString)
        onEvent?("notification", ["id": id, "service": svc, "char": cu, "data": value.base64EncodedString()])
    }

    /* MARK: - Schreiben */

    func write(id: String, service: String, char: String, data: Data, withResponse: Bool, completion: @escaping (Result<Void, BridgeError>) -> Void) {
        let svc = normUuid(service)
        let cu = normUuid(char)
        guard let p = peripherals[id], p.state == .connected, let c = chars[id]?[svc + "|" + cu] else {
            completion(.failure(BridgeError(name: "NetworkError", message: "Nicht verbunden.")))
            return
        }
        let key = id + "|" + svc + "|" + cu
        if withResponse {
            if let old = pendingWrites[key] {
                old(.failure(BridgeError(name: "NetworkError", message: "Schreiben überschrieben.")))
            }
            pendingWrites[key] = completion
            p.writeValue(data, for: c, type: .withResponse)
        } else {
            let ready = p.canSendWriteWithoutResponse
            p.writeValue(data, for: c, type: .withoutResponse)
            if ready {
                completion(.success(()))
            } else {
                /* CoreBluetooth hat die Daten gepuffert; fertig melden, sobald der Roller wieder annimmt. */
                pendingNoResp[id, default: []].append { res in
                    switch res {
                    case .success: completion(.success(()))
                    case .failure(let e): completion(.failure(e))
                    }
                }
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        let id = peripheral.identifier.uuidString
        let svc = normUuid(characteristic.service?.uuid.uuidString ?? "")
        let key = id + "|" + svc + "|" + normUuid(characteristic.uuid.uuidString)
        guard let cb = pendingWrites.removeValue(forKey: key) else { return }
        if let error = error {
            cb(.failure(BridgeError(name: "NetworkError", message: error.localizedDescription)))
        } else {
            cb(.success(()))
        }
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        let id = peripheral.identifier.uuidString
        if let list = pendingNoResp.removeValue(forKey: id) {
            list.forEach { $0(.success(())) }
        }
    }
}
