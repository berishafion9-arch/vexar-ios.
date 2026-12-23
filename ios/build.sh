#!/usr/bin/env bash
# Baut die iOS-App VEXAR ohne Signatur und packt eine IPA für AltStore.
# Braucht macOS mit Xcode (xcodebuild). Aufruf:  bash ios/build.sh
set -euo pipefail
cd "$(dirname "$0")"

OUT="build"
IPA="$OUT/X3Ride.ipa"

rm -rf "$OUT"
xcodebuild \
  -project X3Ride.xcodeproj \
  -scheme X3Ride \
  -configuration Release \
  -sdk iphoneos \
  -derivedDataPath "$OUT/DerivedData" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  build

APP="$OUT/DerivedData/Build/Products/Release-iphoneos/X3Ride.app"
if [ ! -d "$APP" ]; then
  echo "Fehler: $APP wurde nicht gebaut." >&2
  exit 1
fi

mkdir -p "$OUT/ipa/Payload"
cp -R "$APP" "$OUT/ipa/Payload/"
( cd "$OUT/ipa" && zip -qry "../X3Ride.ipa" Payload )
rm -rf "$OUT/ipa"

echo ""
echo "Fertig: ios/$IPA"
echo "Nächster Schritt: IPA aufs iPhone (Dateien) legen, AltStore öffnen, My Apps, +, IPA wählen."
