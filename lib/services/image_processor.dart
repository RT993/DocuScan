import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:opencv_dart/opencv_dart.dart' as cv;

import '../models/scan_settings.dart';

/// Image pipeline: auto-crop + perspective correction, cleanup, colour mode,
/// resize to the target DPI. Runs in a background isolate.
///
/// Note: DPI here is *effective* DPI (output pixels / paper inches). It cannot
/// add real detail beyond what the camera captured.
class ImageProcessor {
  static Future<Uint8List> process(Uint8List input, ScanSettings s) =>
      compute(_run, _Job(input, s.toJson()));
}

class _Job {
  _Job(this.bytes, this.settings);
  final Uint8List bytes;
  final Map<String, dynamic> settings;
}

Uint8List _run(_Job job) {
  final s = ScanSettings.fromJson(job.settings);
  var img = cv.imdecode(job.bytes, cv.IMREAD_COLOR);

  if (s.autoCrop) img = _cropAndFlatten(img);
  img = _resizeToDpi(img, s);

  if (s.removeShadows) img = _removeShadows(img);

  if (s.colorMode != ColorMode.color) {
    img = cv.cvtColor(img, cv.COLOR_BGR2GRAY);
  }
  if (s.whitenBackground && s.colorMode != ColorMode.blackWhite) {
    img = _whitenBackground(img);
  }
  if (s.colorMode == ColorMode.blackWhite) {
    img = cv.adaptiveThreshold(
        img, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 31, 15);
  }

  // PNG keeps B&W pages tiny and lossless; JPEG for colour/gray.
  final lossless = s.colorMode == ColorMode.blackWhite ||
      s.format == ExportFormat.png;
  final (ok, out) = lossless
      ? cv.imencode('.png', img)
      : cv.imencode('.jpg', img,
          params: cv.VecI32.fromList([cv.IMWRITE_JPEG_QUALITY, s.jpegQuality]));
  if (!ok) throw StateError('Image encoding failed');
  return out;
}

/// Finds the largest 4-corner contour (the page) and warps it flat.
/// Falls back to the original image when no page is found.
cv.Mat _cropAndFlatten(cv.Mat src) {
  // Detect on a downscaled copy for speed and stable edges.
  const detectH = 600.0;
  final scale = src.rows / detectH;
  final small = cv.resize(src, ((src.cols / scale).round(), detectH.round()));
  final gray = cv.cvtColor(small, cv.COLOR_BGR2GRAY);
  final blur = cv.gaussianBlur(gray, (5, 5), 0);
  var edges = cv.canny(blur, 50, 150);
  final kernel = cv.getStructuringElement(cv.MORPH_RECT, (5, 5));
  edges = cv.dilate(edges, kernel);

  final (contours, _) =
      cv.findContours(edges, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
  final minArea = small.rows * small.cols * 0.2; // page must fill >=20% of frame

  cv.VecPoint? best;
  double bestArea = 0;
  for (final c in contours) {
    final peri = cv.arcLength(c, true);
    final approx = cv.approxPolyDP(c, 0.02 * peri, true);
    if (approx.length != 4) continue;
    final area = cv.contourArea(approx);
    if (area > minArea && area > bestArea) {
      best = approx;
      bestArea = area;
    }
  }
  if (best == null) return src;

  final ordered = orderCorners(
      [for (final p in best) (p.x * scale, p.y * scale)]);
  final (tl, tr, br, bl) = (ordered[0], ordered[1], ordered[2], ordered[3]);
  double dist((double, double) a, (double, double) b) =>
      ((a.$1 - b.$1) * (a.$1 - b.$1) + (a.$2 - b.$2) * (a.$2 - b.$2)).toDouble();
  final w = [dist(tl, tr), dist(bl, br)].reduce((a, b) => a > b ? a : b);
  final h = [dist(tl, bl), dist(tr, br)].reduce((a, b) => a > b ? a : b);
  final outW = math.sqrt(w).round();
  final outH = math.sqrt(h).round();
  if (outW < 100 || outH < 100) return src;

  final from = cv.VecPoint.fromList(
      [for (final p in ordered) cv.Point(p.$1.round(), p.$2.round())]);
  final to = cv.VecPoint.fromList([
    cv.Point(0, 0),
    cv.Point(outW - 1, 0),
    cv.Point(outW - 1, outH - 1),
    cv.Point(0, outH - 1),
  ]);
  final m = cv.getPerspectiveTransform(from, to);
  return cv.warpPerspective(src, m, (outW, outH));
}

/// Orders 4 points as top-left, top-right, bottom-right, bottom-left.
/// Exposed for testing.
List<(double, double)> orderCorners(List<(double, double)> pts) {
  assert(pts.length == 4);
  final bySum = [...pts]..sort((a, b) => (a.$1 + a.$2).compareTo(b.$1 + b.$2));
  final byDiff = [...pts]..sort((a, b) => (a.$2 - a.$1).compareTo(b.$2 - b.$1));
  return [bySum.first, byDiff.first, bySum.last, byDiff.last];
}

cv.Mat _resizeToDpi(cv.Mat src, ScanSettings s) {
  final (pageW, pageH) = s.pagePixels;
  // Fit the page into the paper box at the chosen DPI, preserving aspect.
  final factor = [pageW / src.cols, pageH / src.rows]
      .reduce((a, b) => a < b ? a : b);
  final w = (src.cols * factor).round(), h = (src.rows * factor).round();
  return cv.resize(src, (w, h),
      interpolation: factor < 1 ? cv.INTER_AREA : cv.INTER_CUBIC);
}

/// Divides by an estimated background so uneven lighting/shadows flatten out.
cv.Mat _removeShadows(cv.Mat src) {
  final planes = cv.split(src);
  final out = <cv.Mat>[];
  for (final p in planes) {
    final k = cv.getStructuringElement(cv.MORPH_RECT, (7, 7));
    final bg = cv.medianBlur(cv.dilate(p, k), 21);
    final diff = cv.absDiff(p, bg);
    final inv = cv.bitwiseNOT(diff); // 255 - diff
    out.add(cv.normalize(inv, inv, alpha: 0, beta: 255, normType: cv.NORM_MINMAX));
  }
  return cv.merge(cv.VecMat.fromList(out));
}

/// Pushes near-white paper to pure white (smaller files, cleaner look).
cv.Mat _whitenBackground(cv.Mat gray) {
  final (_, mask) = cv.threshold(gray, 200, 255, cv.THRESH_BINARY);
  return cv.max(gray, mask);
}
