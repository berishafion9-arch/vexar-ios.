import UIKit
import CoreLocation

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var locationManager: CLLocationManager?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let bg = UIColor(red: 4.0 / 255.0, green: 6.0 / 255.0, blue: 13.0 / 255.0, alpha: 1)

        // Standort für Karte und Fahrtaufzeichnung: Antrag auf App-Ebene, sonst blockt WKWebView die Ortung.
        let loc = CLLocationManager()
        if loc.authorizationStatus == .notDetermined {
            loc.requestWhenInUseAuthorization()
        }
        locationManager = loc

        let win = UIWindow(frame: UIScreen.main.bounds)
        win.backgroundColor = bg
        win.rootViewController = WebViewController()
        win.makeKeyAndVisible()
        window = win
        return true
    }
}
