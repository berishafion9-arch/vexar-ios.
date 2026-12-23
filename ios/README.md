# VEXAR für iPhone (AltStore)

Diese Hülle macht aus der Web-App eine iOS-App (`.ipa`) für AltStore.
Die Web-App selbst bleibt unverändert: `public/` wird mitgeliefert und in einer
WKWebView vollflächig angezeigt.

Weil iOS in einer App kein Web Bluetooth hat, bringt die Hülle eine eigene
Bluetooth-Brücke mit (CoreBluetooth). `Bridge.js` setzt `navigator.bluetooth`
auf die gleiche API um, die die Web-App schon nutzt. Auch der Export von
Dateien (Flash-Datei, Diagnosebericht) läuft über das iOS-Teilen-Menü
("In Dateien sichern").

## Was drin ist

| Datei | Aufgabe |
| --- | --- |
| `X3Ride/X3RideApp.swift` | App-Start, Fenster, Standort-Antrag |
| `X3Ride/WebViewController.swift` | WKWebView, lädt `public/` über `x3ride://localhost/`, Brücke zu JS, Teilen-Menü |
| `X3Ride/BleBridge.swift` | CoreBluetooth: suchen, verbinden, Dienste, schreiben, melden |
| `X3Ride/DevicePicker.swift` | Geräteauswahl beim Suchen |
| `X3Ride/Bridge.js` | Web-Bluetooth-Ersatz in JavaScript + Speichern von Export-Dateien |
| `X3Ride/Info.plist` | Bluetooth- und Standort-Begründungen |
| `build.sh` | Baut die IPA ohne Signatur (AltStore signiert selbst) |

## Bauen auf GitHub (ohne Mac)

Der Workflow `.github/workflows/ios-build.yml` baut die IPA auf einem
macOS-Runner von GitHub und legt sie als Download ab.

1. Das Projekt auf GitHub legen (Repo anlegen, Code hochladen). Der Workflow
   läuft automatisch bei Änderungen an `ios/`, `public/` oder am Workflow selbst.
   Man kann ihn auch von Hand starten: Repo → **Actions** → **iOS-App bauen
   (X3Ride.ipa)** → **Run workflow**.
2. Nach dem Lauf (ca. 2–5 Minuten) auf der Lauf-Seite unter **Artifacts** die
   Datei **X3Ride-ipa** herunterladen. Darin liegt `X3Ride.ipa`.
3. Die IPA entpacken (das Artifact ist ein ZIP) und wie unten beschrieben mit
   AltStore installieren.

Der Lauf kompiliert den Swift-Code wirklich. Schlägt der Swift-Code fehl, wird
der Lauf rot und es gibt keine IPA. Für private Repos braucht GitHub Actions
einen bezahlten Plan; öffentliche Repos sind kostenlos.

## Bauen auf einem Mac (braucht macOS mit Xcode)

```bash
bash ios/build.sh
```

Ergebnis: `ios/build/X3Ride.ipa` (ohne Signatur).

Alternativ: `ios/X3Ride.xcodeproj` in Xcode öffnen, unter "Signing & Capabilities"
dein Team wählen, iPhone anschließen und auf "Run" drücken.

## Mit AltStore installieren

1. AltStore Classic auf dem iPhone installieren und AltServer auf Mac/PC starten
   (gleiches WLAN oder USB). Beides braucht deine Apple-ID.
2. `ios/build/X3Ride.ipa` aufs iPhone legen (z. B. per AirDrop in "Dateien").
3. AltStore öffnen → **My Apps** → **+** → die IPA wählen.
4. AltStore/AltServer signiert die App mit deiner Apple-ID und installiert sie.
5. Falls iOS meckert: Einstellungen → Allgemein → VPN & Geräteverwaltung →
   deine Apple-ID vertrauen. Ab iOS 16 zusätzlich: Einstellungen → Datenschutz &
   Sicherheit → Entwicklermodus einschalten.
6. Beim ersten Start: Bluetooth erlauben. Standort erlauben, wenn du Karte und
   Fahrtaufzeichnung nutzen willst.

Mit einer kostenlosen Apple-ID muss die App alle 7 Tage über AltServer
aktualisiert werden. Die Bundle-ID ist `com.x3ride.app`; wenn AltStore die ID
schon belegt meldet, ändere `PRODUCT_BUNDLE_IDENTIFIER` in
`ios/X3Ride.xcodeproj/project.pbxproj` (2 Stellen).

## Wichtig: was hier getestet ist und was nicht

- **Geprüft:** `Bridge.js` und die native Nachrichten-Schnittstelle wurden in
  Node mit einem simulierten Bluetooth-Gegenstück getestet, zusammen mit der
  echten `public/bt.js` (Verbinden, Dienste, Melden, Lesen, Trennen).
  Info.plist und Asset-Katalog sind gültig, das Projekt ist strukturell geprüft.
- **Nicht geprüft:** Der Swift-Code wurde hier nicht kompiliert (diese Umgebung
  hat kein macOS/Xcode). Die App lief noch nicht auf einem iPhone und die
  Bluetooth-Brücke wurde nicht mit einem echten Roller getestet. Firmware-Flash,
  ROP-Schlüssellesen und Unlock über die App sind ebenfalls nicht am Roller
  getestet.
- Die Web-Version (Browser, Bluefy) bleibt unverändert und ist davon nicht
  betroffen.
