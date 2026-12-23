import UIKit
import CoreBluetooth

/* Einfache Geräteauswahl für die Bluetooth-Suche (Ersatz für den Web-Bluetooth-Dialog). */
final class DevicePickerViewController: UIViewController, UITableViewDataSource, UITableViewDelegate {
    var onSelect: ((CBPeripheral) -> Void)?
    var onCancel: (() -> Void)?

    private struct Item {
        let peripheral: CBPeripheral
        let name: String
        let rssi: Int
    }

    private var items: [Item] = []
    private let table = UITableView(frame: .zero, style: .plain)

    override func viewDidLoad() {
        super.viewDidLoad()
        let bg = UIColor(red: 4.0 / 255.0, green: 6.0 / 255.0, blue: 13.0 / 255.0, alpha: 1)
        view.backgroundColor = bg

        let titleLabel = UILabel()
        titleLabel.text = "Roller auswählen"
        titleLabel.font = .boldSystemFont(ofSize: 22)
        titleLabel.textColor = .white

        let hintLabel = UILabel()
        hintLabel.text = "Bluetooth muss an sein. Tippe deinen Roller an. Es werden nur Geräte mit den Namen 1CG, Ninebot oder Segway angezeigt."
        hintLabel.font = .systemFont(ofSize: 14)
        hintLabel.textColor = UIColor(white: 0.65, alpha: 1)
        hintLabel.numberOfLines = 0

        let cancel = UIButton(type: .system)
        cancel.setTitle("Abbrechen", for: .normal)
        cancel.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
        cancel.contentHorizontalAlignment = .leading
        cancel.addTarget(self, action: #selector(tapCancel), for: .touchUpInside)

        table.dataSource = self
        table.delegate = self
        table.backgroundColor = .clear
        table.separatorColor = UIColor(white: 0.2, alpha: 1)
        table.register(UITableViewCell.self, forCellReuseIdentifier: "cell")
        table.rowHeight = 60

        let header = UIStackView(arrangedSubviews: [titleLabel, hintLabel, cancel])
        header.axis = .vertical
        header.spacing = 10
        header.alignment = .fill
        header.translatesAutoresizingMaskIntoConstraints = false
        table.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(header)
        view.addSubview(table)

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: guide.topAnchor, constant: 18),
            header.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 20),
            header.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -20),
            table.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 12),
            table.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            table.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            table.bottomAnchor.constraint(equalTo: guide.bottomAnchor)
        ])
    }

    @objc private func tapCancel() {
        onCancel?()
    }

    func upsert(peripheral: CBPeripheral, name: String, rssi: Int) {
        let pid = peripheral.identifier
        if let i = items.firstIndex(where: { $0.peripheral.identifier == pid }) {
            let n = name.isEmpty ? items[i].name : name
            items[i] = Item(peripheral: peripheral, name: n, rssi: rssi)
            table.reloadRows(at: [IndexPath(row: i, section: 0)], with: .none)
        } else {
            items.append(Item(peripheral: peripheral, name: name.isEmpty ? "Unbekanntes Gerät" : name, rssi: rssi))
            table.reloadData()
        }
    }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        items.count
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "cell", for: indexPath)
        let it = items[indexPath.row]
        var content = cell.defaultContentConfiguration()
        content.text = it.name
        content.secondaryText = "\(it.rssi) dBm"
        content.textProperties.color = .white
        content.secondaryTextProperties.color = UIColor(white: 0.6, alpha: 1)
        cell.contentConfiguration = content
        cell.backgroundColor = .clear
        let bg = UIView()
        bg.backgroundColor = UIColor(white: 1, alpha: 0.08)
        cell.selectedBackgroundView = bg
        return cell
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        onSelect?(items[indexPath.row].peripheral)
    }
}
