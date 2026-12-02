import 'package:docuscan/models/scan_settings.dart';
import 'package:docuscan/services/image_processor.dart';
import 'package:docuscan/services/page_order.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('duplex interleave, backs reversed', () {
    expect(interleaveDuplex(['f1', 'f2', 'f3'], ['b3', 'b2', 'b1']),
        ['f1', 'b1', 'f2', 'b2', 'f3', 'b3']);
  });

  test('duplex interleave, backs in order', () {
    expect(interleaveDuplex([1, 2], [10, 20], backsReversed: false), [1, 10, 2, 20]);
  });

  test('duplex with missing page throws', () {
    expect(() => interleaveDuplex([1, 2], [3]), throwsArgumentError);
  });

  test('DPI -> pixels for A4', () {
    expect(const ScanSettings(dpi: 300).pagePixels, (2481, 3507));
    expect(const ScanSettings(dpi: 600).pagePixels, (4962, 7014));
  });

  test('settings JSON roundtrip never stores password', () {
    final s = const ScanSettings(dpi: 600, password: 'x', colorMode: ColorMode.grayscale);
    final r = ScanSettings.fromJson(s.toJson());
    expect(r.dpi, 600);
    expect(r.colorMode, ColorMode.grayscale);
    expect(r.password, isNull);
  });

  test('orderCorners', () {
    final o = orderCorners([(100, 100), (0, 100), (100, 0), (0, 0)]);
    expect(o, [(0, 0), (100, 0), (100, 100), (0, 100)]);
  });
}
