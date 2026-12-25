#!/bin/bash
# Builds Firstline.app on a Mac without an Xcode project. Usage: ios/build.sh iphoneos|iphonesimulator <out folder>
set -euo pipefail
cd "$(dirname "$0")/.."
sdk=$1 app=$2/Firstline.app target=arm64-apple-ios15.0 src=(ios/main.swift) flags=()
if [ "$sdk" = iphonesimulator ]; then target=$(uname -m)-apple-ios15.0-simulator; src+=(ios/selftest.swift); flags=(-D SELFTEST); fi
rm -rf "$app"; mkdir -p "$app/web"
xcrun -sdk "$sdk" swiftc -O -swift-version 5 -module-name Firstline -target "$target" ${flags[@]+"${flags[@]}"} "${src[@]}" -o "$app/Firstline"
cp ios/Info.plist "$app/"
platform=iPhoneOS; [ "$sdk" = iphoneos ] || platform=iPhoneSimulator
plutil -insert CFBundleSupportedPlatforms -json "[\"$platform\"]" "$app/Info.plist"
plutil -insert DTPlatformName -string "$sdk" "$app/Info.plist"
plutil -insert DTSDKName -string "$sdk$(xcrun -sdk "$sdk" --show-sdk-version)" "$app/Info.plist"
cp icon-180.png "$app/Icon60x60@3x.png"
sips -z 120 120 icon-180.png --out "$app/Icon60x60@2x.png" >/dev/null
cp ./*.js ./*.css ./*.html ./*.woff2 ./*.png ./*.webmanifest barlow-OFL.txt "$app/web/"
rm "$app/web/sw.js"
codesign --force --sign - "$app"
