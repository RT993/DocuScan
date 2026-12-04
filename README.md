# DocuScan

Flutter document scanner (Android + iOS): auto-crop, perspective correction, cleanup, OCR, searchable PDF, presets, folders, password-protected export.

> **Status: first draft, not yet compiled or run.** Written without a Flutter SDK available. Expect to fix API drift in `opencv_dart` / `syncfusion_flutter_pdf` / `pdf` on first build.

## Setup
```bash
flutter create . --org com.example --project-name docuscan   # generates android/ ios/
flutter pub get
flutter test
flutter run
```
Add after `flutter create`:
- **Android** `AndroidManifest.xml`: `<uses-permission android:name="android.permission.CAMERA"/>`; minSdk 24+ (ML Kit / OpenCV).
- **iOS** `Info.plist`: `NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription`; iOS 15.5+ for ML Kit.

## Web app (PWA) — `web/`
No build step: static HTML/JS (OpenCV.js, Tesseract.js, jsPDF from a CDN). Works in iOS Safari — open it, then Share ▸ Add to Home Screen. Camera capture, auto-crop with draggable corners, cleanup, OCR (English + Italian), searchable PDF, presets, folders, search. **No network-scanner (eSCL) support** — browsers can't discover or call scanners on your LAN.
**Settings:** Mode (Document / Photo), Colour (Colour / Grayscale / B&W), Export as, Searchable text, optional PDF password. Resolution and page size are automatic; text recognition reads English and Italian.
**Look:** charcoal, frosted-glass panels and a pale-yellow accent (camera-app style, dark only). The camera has a glass toolbar (HD quality, Grid, Flash, Auto, Filters, Close), a dashed yellow page outline with corner brackets, an Edit button with the page count, and a dock with Gallery, the yellow shutter and DOC Presets.
**Live scanner (modelled on the iOS Files scanner):** tap *Scan* for a full-screen camera with a yellow page outline; in Auto mode it captures when the page is held steady and re-arms when you move to the next page (Manual = shutter button). **Capture guidance:** the outline turns orange with a hint (*Move closer*, *Fit the whole page in view*, *Too dark — add light*, *Glare — tilt the page*, *Too blurry — hold steady*) and auto-capture waits until the frame is good. Each capture is the sharpest of a 3-frame burst, and a page that still looks blurry, dark or glary is flagged (orange `!` badge, banner in review) so you can Retake. Thresholds (`QUALITY` in `web/lib/scanner.js`) were tuned on synthetic frames only; expect to adjust them with real cameras. The blur check needs enough text to judge, so very sparse pages can read as sharp or trigger it falsely — manual shutter always works.
The review screen has Crop (drag corners), Filters (Color / Grayscale / Black & White / Photo), Rotate, Retake and Delete; *Save* processes and files everything. Needs a normal HTTPS page with camera access; inside the claude.ai preview the sandbox blocks the live camera, so use *Take one photo* / *Import* there.
**Document mode (default):** crops tightly to the page (edge detection, with a colour-based fallback), trims leftover table/shadow strips, and normalises lighting so paper turns clean white while ink keeps its colour. **Transparent background** (PNG export) turns the paper itself transparent — for signatures, stamps and logos. 
Run locally: `cd web && python3 -m http.server 8000`, then open http://localhost:8000.
Claude.ai artifact build: `python3 scripts/build_artifact.py OUTDIR`.
Hosting: `.github/workflows/pages.yml` publishes `web/` with GitHub Pages once it is on `main` (Settings ▸ Pages ▸ Source: GitHub Actions).
Limits: PDF password is RC4-128 (jsPDF); the page is never enlarged beyond what the camera captured (the app says when a photo was small); Tesseract can drop small accents on tiny print.

## iOS build (GitHub Actions)
Every push builds on a macOS runner (`.github/workflows/build.yml`) and uploads the `DocuScan-iOS` artifact:
- `DocuScan-simulator.zip` — unzip and drag `Runner.app` onto a running iOS Simulator (needs a Mac with Xcode).
- `DocuScan-unsigned.ipa` — **not installable as-is**. Apple requires signing: re-sign it with Sideloadly/AltStore (free Apple ID, 7-day validity) or build from Xcode with your own team.
- Network scanning on iOS asks for **Local Network** permission on first use; allow it or scanners won't be found (manual IP still needs it).

## Feature map
| Feature | Where |
|---|---|
| OCR + searchable PDF (invisible text layer) | `ocr_service.dart`, `pdf_service.dart` |
| Auto-crop & perspective | native scanner in `scan_screen.dart`; OpenCV contour + `warpPerspective` in `image_processor.dart` (used for gallery imports) |
| DPI 150/200/300/600 | `ScanSettings.dpi` → output pixels and PDF page size |
| Duplex (manual 2-pass) | `page_order.dart` `interleaveDuplex` |
| Colour / grayscale / B&W, shadow removal, background whitening, JPEG quality | `image_processor.dart` |
| PDF, searchable PDF, JPEG, PNG; share sheet (email, Drive, etc.) | `scan_pipeline.dart`, `home_screen.dart` |
| AES-256 PDF password | `PdfService.protect` |
| Folders, full-text search, reusable presets | `library_store.dart` |
| Network scanner (eSCL/AirScan): flatbed, ADF, duplex; Bonjour discovery + manual IP | `lib/escl/`, `network_scanner_screen.dart` |

## Known limits / roadmap
- **DPI is effective, not optical.** A phone camera can't add detail; 600 dpi helps only if the source has the pixels.
- **ADF/duplex needs an eSCL/AirScan network scanner** (most modern Wi-Fi/Ethernet scanners and MFPs). USB-only or TWAIN/WIA scanners are not supported. Without one, duplex = scan fronts, flip stack, scan backs.
- **OCR is Latin-script only** (ML Kit) and the invisible text layer uses Helvetica (Latin-1). CJK etc. needs another recogniser + embedded Unicode font.
- **Digital signatures** (certificate-based) not implemented; password encryption only. Syncfusion's community license has revenue limits — swap if that matters.
- **Cloud export** goes through the OS share sheet; direct Drive/Dropbox APIs not implemented.
- Presets never store passwords.

## Workflow checklist (prep → filing)
1. **Prep:** remove staples/clips, flatten folds, sort the stack, good even light, dark background, no glare.
2. **Pick a preset:** text = 300 dpi B&W; receipts = 200 dpi gray; fine print/graphics = 600 dpi colour.
3. **Capture:** Scan pages (auto-detects edges). Duplex: fronts first, then "Backs" pass.
4. **Review:** check each thumbnail for blur/cut-off corners; reorder or remove; rescan bad pages.
5. **Clean up:** shadow removal / whiten background; keep OCR on.
6. **Name & file:** descriptive title (date + sender + subject), choose folder.
7. **Secure:** set a password for sensitive documents.
8. **Export/back up:** share to cloud/email; confirm the PDF opens and text is searchable.
9. **Dispose:** shred originals only after verifying the digital copy (and any retention rules).
