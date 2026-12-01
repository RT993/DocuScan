import 'dart:async';
import 'dart:io';

import 'package:docuscan/escl/escl_client.dart';
import 'package:docuscan/escl/escl_models.dart';
import 'package:flutter_test/flutter_test.dart';

const _caps = '''<?xml version="1.0" encoding="UTF-8"?>
<scan:ScannerCapabilities xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
  <pwg:Version>2.6</pwg:Version><pwg:MakeAndModel>Test Scan 9000</pwg:MakeAndModel>
  <scan:Platen><scan:PlatenInputCaps><scan:SettingProfiles><scan:SettingProfile>
    <scan:ColorModes><scan:ColorMode>RGB24</scan:ColorMode><scan:ColorMode>Grayscale8</scan:ColorMode></scan:ColorModes>
    <scan:DocumentFormats><pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat></scan:DocumentFormats>
    <scan:SupportedResolutions><scan:DiscreteResolutions>
      <scan:DiscreteResolution><scan:XResolution>300</scan:XResolution><scan:YResolution>300</scan:YResolution></scan:DiscreteResolution>
      <scan:DiscreteResolution><scan:XResolution>600</scan:XResolution><scan:YResolution>600</scan:YResolution></scan:DiscreteResolution>
      <scan:DiscreteResolution><scan:XResolution>150</scan:XResolution><scan:YResolution>150</scan:YResolution></scan:DiscreteResolution>
    </scan:DiscreteResolutions></scan:SupportedResolutions>
  </scan:SettingProfile></scan:SettingProfiles></scan:PlatenInputCaps></scan:Platen>
  <scan:Adf><scan:AdfSimplexInputCaps/><scan:AdfDuplexInputCaps/></scan:Adf>
</scan:ScannerCapabilities>''';

/// Fake scanner: serves [pages] from the feeder, with one 503 in between.
class _FakeScanner {
  _FakeScanner(this.pages);
  final List<List<int>> pages;
  late HttpServer server;
  String? lastSettings;
  int next = 0;
  bool deleted = false;
  bool sent503 = false;

  Future<EsclDevice> start() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((req) async {
      final p = req.uri.path;
      if (req.method == 'GET' && p == '/eSCL/ScannerCapabilities') {
        req.response.write(_caps);
      } else if (req.method == 'POST' && p == '/eSCL/ScanJobs') {
        lastSettings = await const SystemEncoding().decoder.bind(req).join();
        req.response.statusCode = 201;
        // absolute URL with a wrong internal host, like some firmware does
        req.response.headers.set('Location', 'http://10.9.9.9/eSCL/ScanJobs/42/');
      } else if (req.method == 'GET' && p == '/eSCL/ScanJobs/42/NextDocument') {
        if (next == 1 && !sent503) {
          sent503 = true;
          req.response.statusCode = 503;
        } else if (next < pages.length) {
          req.response.add(pages[next++]);
        } else {
          req.response.statusCode = 404;
        }
      } else if (req.method == 'DELETE') {
        deleted = true;
      } else {
        req.response.statusCode = 400;
      }
      await req.response.close();
    });
    return EsclDevice(
        name: 'fake', host: '127.0.0.1', port: server.port, secure: false);
  }
}

void main() {
  test('parses capabilities', () {
    final c = EsclClient.parseCapabilities(_caps);
    expect(c.make, 'Test Scan 9000');
    expect(c.platen && c.adf && c.adfDuplex, isTrue);
    expect(c.resolutions, [150, 300, 600]);
    expect(c.nearestResolution(200), 150);
    expect(c.nearestResolution(450), 300); // tie goes to lower
    expect(c.colors, ['RGB24', 'Grayscale8']);
    expect(c.sources.length, 3);
  });

  test('scan settings XML', () {
    final x = EsclClient.buildScanSettings(
        source: EsclSource.adfDuplex, dpi: 300, color: EsclColor.gray);
    expect(x, contains('<pwg:InputSource>Feeder</pwg:InputSource>'));
    expect(x, contains('<scan:Duplex>true</scan:Duplex>'));
    expect(x, contains('<scan:ColorMode>Grayscale8</scan:ColorMode>'));
    expect(x, contains('<scan:XResolution>300</scan:XResolution>'));
    final flat = EsclClient.buildScanSettings(
        source: EsclSource.platen, dpi: 600, color: EsclColor.rgb);
    expect(flat, contains('Platen'));
    expect(flat, isNot(contains('Duplex')));
  });

  test('location is pinned to the known device', () {
    final base = Uri.parse('http://192.168.1.5:80/eSCL');
    expect(EsclClient.resolveLocation(base, 'http://10.0.0.1/eSCL/ScanJobs/7/').toString(),
        'http://192.168.1.5/eSCL/ScanJobs/7');
    expect(EsclClient.resolveLocation(base, '/eSCL/ScanJobs/8').path, '/eSCL/ScanJobs/8');
  });

  test('device base honours rs path', () {
    const d = EsclDevice(name: 'x', host: 'h', port: 443, secure: true, rootPath: '/scan/');
    expect(d.base.toString(), 'https://h/scan');
  });

  test('ADF duplex scan end-to-end against fake scanner (503 retry, 404 end)', () async {
    final fake = _FakeScanner([
      [1, 1, 1], [2, 2, 2], [3, 3, 3], [4, 4, 4],
    ]);
    final dev = await fake.start();
    final c = EsclClient(dev);
    final seen = <int>[];
    final pages = await c.scan(
        source: EsclSource.adfDuplex,
        dpi: 300,
        color: EsclColor.rgb,
        onPage: seen.add);
    expect(pages.map((p) => p.first), [1, 2, 3, 4]);
    expect(seen, [1, 2, 3, 4]);
    expect(fake.lastSettings, contains('<scan:Duplex>true</scan:Duplex>'));
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(fake.deleted, isTrue);
    expect((await c.capabilities()).adfDuplex, isTrue);
    c.close();
    await fake.server.close(force: true);
  });

  test('flatbed stops after one page', () async {
    final fake = _FakeScanner([[9], [8]]);
    final dev = await fake.start();
    final c = EsclClient(dev);
    final pages = await c.scan(
        source: EsclSource.platen, dpi: 300, color: EsclColor.rgb);
    expect(pages.length, 1);
    c.close();
    await fake.server.close(force: true);
  });

  test('empty feeder -> clear error', () async {
    final fake = _FakeScanner([]);
    final dev = await fake.start();
    final c = EsclClient(dev);
    await expectLater(
        c.scan(source: EsclSource.adfSimplex, dpi: 300, color: EsclColor.rgb),
        throwsA(isA<EsclException>()));
    c.close();
    await fake.server.close(force: true);
  });
}
