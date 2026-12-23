#!/usr/bin/env python3
"""Erzeugt die AltStore-Quelle (altstore.json) für VEXAR.

Aufruf: python3 ios/make_altstore_source.py <ipa-groesse-in-bytes> <datum YYYY-MM-DD>
Die Ausgabe wird nach stdout geschrieben.
"""
import json
import sys

if len(sys.argv) != 3:
    print("Aufruf: make_altstore_source.py <groesse> <datum>", file=sys.stderr)
    sys.exit(1)

size = int(sys.argv[1])
date = sys.argv[2]

REPO = "berishafion9-arch/vexar-ios."
RELEASE = f"https://github.com/{REPO}/releases/download/altstore"
ICON = f"https://raw.githubusercontent.com/{REPO}/main/public/img/vexar-logo.png"

DESCRIPTION = (
    "VEXAR (früher X3 RIDE) ist eine Web-App für Segway-Roller "
    "(Max G3, F3 Pro, ZT3 Pro). Sie verbindet sich per Bluetooth mit dem "
    "Roller, zeigt Daten, verwaltet Firmware und speichert Einstellungen. "
    "Die IPA ist nicht signiert. AltStore signiert sie mit deiner Apple ID."
)

# Muss mit ios/VEXAR/Info.plist übereinstimmen.
PRIVACY = {
    "NSBluetoothAlwaysUsageDescription": (
        "VEXAR verbindet sich per Bluetooth mit deinem Segway-Roller "
        "(Max G3, ZT3 Pro, F3 Pro), um Daten zu lesen und Firmware zu übertragen."
    ),
    "NSBluetoothPeripheralUsageDescription": (
        "VEXAR verbindet sich per Bluetooth mit deinem Segway-Roller, "
        "um Daten zu lesen und Firmware zu übertragen."
    ),
    "NSLocationWhenInUseUsageDescription": (
        "VEXAR nutzt deinen Standort für Karte und Fahrtaufzeichnung. "
        "Der Ort bleibt auf dem iPhone."
    ),
}

source = {
    "name": "VEXAR",
    "identifier": "com.vexar.altstore",
    "sourceURL": f"{RELEASE}/altstore.json",
    "subtitle": "VEXAR für Segway Max G3, F3 Pro und ZT3 Pro",
    "description": DESCRIPTION,
    "iconURL": ICON,
    "headerURL": ICON,
    "website": f"https://github.com/{REPO}",
    "tintColor": "#00D4FF",
    "featuredApps": ["com.vexar.app"],
    "apps": [
        {
            "name": "VEXAR",
            "bundleIdentifier": "com.vexar.app",
            "developerName": "VEXAR",
            "subtitle": "Segway-Roller: Daten, Firmware, Bluetooth",
            "localizedDescription": DESCRIPTION,
            "iconURL": ICON,
            "tintColor": "#00D4FF",
            "category": "utilities",
            "versions": [
                {
                    "version": "1.5",
                    "buildVersion": "1",
                    "date": date,
                    "localizedDescription": (
                        "VEXAR 1.5 für AltStore. Enthält die App mit Web-App, "
                        "Bluetooth-Brücke und Firmware-Bibliothek. Nicht signiert."
                    ),
                    "downloadURL": f"{RELEASE}/VEXAR.ipa",
                    "size": size,
                    "minOSVersion": "15.0",
                }
            ],
            "appPermissions": {
                "entitlements": [],
                "privacy": PRIVACY,
            },
        }
    ],
    "news": [],
}

json.dump(source, sys.stdout, ensure_ascii=False, indent=2)
sys.stdout.write("\n")
