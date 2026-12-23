import UIKit
import WebKit

/* VEXAR — iOS-Hülle.
 * Zeigt die unveränderte Web-App aus dem Bundle-Ordner "public" über das eigene Schema
 * x3ride://localhost/ an (damit fetch, localStorage und relative Pfade funktionieren).
 * Bridge.js wird vor den Seitenskripten injiziert und verbindet navigator.bluetooth
 * mit der nativen CoreBluetooth-Brücke (BleBridge).
 */
final class WebViewController: UIViewController {
    private var webView: WKWebView!
    private let bridge = NativeBridge()

    override func viewDidLoad() {
        super.viewDidLoad()
        let bg = UIColor(red: 4.0 / 255.0, green: 6.0 / 255.0, blue: 13.0 / 255.0, alpha: 1)
        view.backgroundColor = bg

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(self, forURLScheme: "x3ride")

        let ucc = WKUserContentController()
        ucc.add(bridge, name: "x3ride")
        if let url = Bundle.main.url(forResource: "Bridge", withExtension: "js"),
           let js = try? String(contentsOf: url, encoding: .utf8) {
            ucc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        config.userContentController = ucc
        config.allowsInlineMediaPlayback = true

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = bg
        webView.scrollView.backgroundColor = bg
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        bridge.webView = webView
        bridge.presenter = self
        BleBridge.shared.onEvent = { [weak bridge = self.bridge] name, data in
            bridge?.emit(name, data)
        }

        if let url = URL(string: "x3ride://localhost/index.html") {
            webView.load(URLRequest(url: url))
        }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}

/* MARK: - Dateien aus dem Bundle ausliefern */

extension WebViewController: WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "x3ride", code: 400))
            return
        }
        var path = url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let rel = String(path.drop(while: { $0 == "/" }))
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("public", isDirectory: true).standardizedFileURL else {
            urlSchemeTask.didFailWithError(NSError(domain: "x3ride", code: 500))
            return
        }
        let target = root.appendingPathComponent(rel).standardizedFileURL
        guard target.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: target) else {
            let headers = ["Content-Type": "text/plain; charset=utf-8"]
            if let resp = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: headers) {
                urlSchemeTask.didReceive(resp)
                urlSchemeTask.didReceive(Data("Nicht gefunden".utf8))
                urlSchemeTask.didFinish()
            } else {
                urlSchemeTask.didFailWithError(NSError(domain: "x3ride", code: 404))
            }
            return
        }
        let headers = [
            "Content-Type": WebViewController.mimeType(for: target.pathExtension),
            "Content-Length": String(data.count),
            "Cache-Control": "no-cache"
        ]
        guard let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else {
            urlSchemeTask.didFailWithError(NSError(domain: "x3ride", code: 500))
            return
        }
        urlSchemeTask.didReceive(resp)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        /* Alles wird sofort geliefert; nichts abzubrechen. */
    }

    static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "webmanifest": return "application/manifest+json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "ico": return "image/x-icon"
        case "zip": return "application/zip"
        case "txt": return "text/plain; charset=utf-8"
        default: return "application/octet-stream"
        }
    }
}

extension WebViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if url.scheme == "x3ride" || url.scheme == "blob" || url.scheme == "data" {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }
}

/* MARK: - Nachrichten von Bridge.js */

final class NativeBridge: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    weak var presenter: UIViewController?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let id = body["id"] as? Int,
              let action = body["action"] as? String else { return }
        let payload = body["payload"] as? [String: Any] ?? [:]
        let ble = BleBridge.shared

        switch action {
        case "requestDevice":
            let prefixes = payload["prefixes"] as? [String] ?? []
            let all = payload["all"] as? Bool ?? true
            guard let presenter = presenter else {
                reply(id: id, error: BridgeError(name: "NetworkError", message: "Keine Anzeige verfügbar"))
                return
            }
            ble.requestDevice(prefixes: prefixes, all: all, presenter: presenter) { [weak self] res in
                switch res {
                case .success(let v): self?.reply(id: id, result: ["id": v.0, "name": v.1])
                case .failure(let e): self?.reply(id: id, error: e)
                }
            }

        case "connect":
            guard let did = payload["id"] as? String else {
                reply(id: id, error: BridgeError(name: "NetworkError", message: "Gerät fehlt"))
                return
            }
            ble.connect(id: did) { [weak self] res in
                switch res {
                case .success(let v): self?.reply(id: id, result: v)
                case .failure(let e): self?.reply(id: id, error: e)
                }
            }

        case "disconnect":
            let did = payload["id"] as? String ?? ""
            ble.disconnect(id: did) { [weak self] _ in self?.reply(id: id) }

        case "write":
            let did = payload["id"] as? String ?? ""
            let service = payload["service"] as? String ?? ""
            let char = payload["char"] as? String ?? ""
            let mode = payload["mode"] as? String ?? "with"
            let data = Data(base64Encoded: payload["data"] as? String ?? "") ?? Data()
            ble.write(id: did, service: service, char: char, data: data, withResponse: mode == "with") { [weak self] res in
                switch res {
                case .success: self?.reply(id: id)
                case .failure(let e): self?.reply(id: id, error: e)
                }
            }

        case "notify":
            let did = payload["id"] as? String ?? ""
            let service = payload["service"] as? String ?? ""
            let char = payload["char"] as? String ?? ""
            let enable = payload["enable"] as? Bool ?? true
            ble.setNotify(id: did, service: service, char: char, enable: enable) { [weak self] res in
                switch res {
                case .success: self?.reply(id: id)
                case .failure(let e): self?.reply(id: id, error: e)
                }
            }

        case "save":
            let name = payload["name"] as? String ?? "x3ride-datei"
            let mime = payload["mime"] as? String ?? "application/octet-stream"
            guard let data = Data(base64Encoded: payload["data"] as? String ?? ""), let presenter = presenter else {
                reply(id: id, error: BridgeError(name: "NetworkError", message: "Speichern fehlgeschlagen"))
                return
            }
            DownloadSaver.save(data: data, name: name, mime: mime, presenter: presenter) { [weak self] err in
                if let err = err { self?.reply(id: id, error: err) } else { self?.reply(id: id) }
            }

        default:
            reply(id: id, error: BridgeError(name: "NotSupportedError", message: "Unbekannte Aktion"))
        }
    }

    private func reply(id: Int, result: [String: Any]? = nil, error: BridgeError? = nil) {
        var msg: [String: Any] = ["id": id]
        if let error = error {
            msg["ok"] = false
            msg["error"] = ["name": error.name, "message": error.message]
        } else {
            msg["ok"] = true
            msg["result"] = result ?? [:]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: msg, options: []),
              let json = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript("window.__x3rideNativeReply && window.__x3rideNativeReply(\(json));", completionHandler: nil)
        }
    }

    func emit(_ name: String, _ data: [String: Any]) {
        guard let d = try? JSONSerialization.data(withJSONObject: data, options: []),
              let json = String(data: d, encoding: .utf8) else { return }
        let js = "window.__x3rideNativeEvent && window.__x3rideNativeEvent(\(String(reflecting: name)), \(json));"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}

/* MARK: - Export-Dateien teilen / in "Dateien" sichern */

enum DownloadSaver {
    static func save(data: Data, name: String, mime: String, presenter: UIViewController, completion: @escaping (BridgeError?) -> Void) {
        let clean = name
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: ":", with: "_")
            .replacingOccurrences(of: "\0", with: "_")
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("x3ride-export", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(clean.isEmpty ? "x3ride-datei" : clean)
            try data.write(to: url, options: .atomic)
            let av = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            if let pop = av.popoverPresentationController {
                pop.sourceView = presenter.view
                pop.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
                pop.permittedArrowDirections = []
            }
            presenter.present(av, animated: true) { completion(nil) }
        } catch {
            completion(BridgeError(name: "NetworkError", message: error.localizedDescription))
        }
    }
}
