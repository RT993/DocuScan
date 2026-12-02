#!/usr/bin/env bash
# Generates android/ + ios/ (if missing) and applies the permissions DocuScan needs.
# Safe to re-run. iOS part needs macOS (PlistBuddy).
set -euo pipefail
cd "$(dirname "$0")/.."

[ -d ios ] && [ -d android ] || flutter create . --platforms=ios,android --project-name docuscan --org app.docuscan

# ---------- iOS ----------
if [ -d ios ] && command -v /usr/libexec/PlistBuddy >/dev/null; then
  P=ios/Runner/Info.plist
  pb() { /usr/libexec/PlistBuddy -c "$1" "$P" 2>/dev/null || true; }
  pb "Delete :NSCameraUsageDescription";            pb "Add :NSCameraUsageDescription string 'DocuScan uses the camera to scan documents.'"
  pb "Delete :NSPhotoLibraryUsageDescription";      pb "Add :NSPhotoLibraryUsageDescription string 'Import existing photos of documents.'"
  pb "Delete :NSLocalNetworkUsageDescription";      pb "Add :NSLocalNetworkUsageDescription string 'Find and use network scanners on your Wi-Fi (AirScan/eSCL).'"
  pb "Delete :NSBonjourServices"
  pb "Add :NSBonjourServices array"
  pb "Add :NSBonjourServices:0 string _uscan._tcp"
  pb "Add :NSBonjourServices:1 string _uscans._tcp"
  pb "Delete :NSAppTransportSecurity"
  pb "Add :NSAppTransportSecurity dict"
  pb "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true"
  # ML Kit + OpenCV need a modern deployment target.
  if [ -f ios/Podfile ]; then
    sed -i.bak -E "s/^# *platform :ios.*/platform :ios, '15.5'/; s/^platform :ios.*/platform :ios, '15.5'/" ios/Podfile && rm -f ios/Podfile.bak
  fi
  [ -f ios/Podfile ] && python3 scripts/patch_podfile.py ios/Podfile
  sed -i.bak "s/IPHONEOS_DEPLOYMENT_TARGET = [0-9.]*;/IPHONEOS_DEPLOYMENT_TARGET = 15.5;/" ios/Runner.xcodeproj/project.pbxproj && rm -f ios/Runner.xcodeproj/project.pbxproj.bak
fi

# ---------- Android ----------
M=android/app/src/main/AndroidManifest.xml
if [ -f "$M" ] && ! grep -q 'android.permission.CAMERA' "$M"; then
  python3 - "$M" <<'PY'
import sys
p=sys.argv[1]; s=open(p).read()
perms=('    <uses-permission android:name="android.permission.CAMERA"/>\n'
       '    <uses-permission android:name="android.permission.INTERNET"/>\n'
       '    <uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE"/>\n')
s=s.replace('<application', perms+'    <application',1)
s=s.replace('<application','<application android:usesCleartextTraffic="true"',1)
open(p,'w').write(s)
PY
fi
echo "platforms configured"
