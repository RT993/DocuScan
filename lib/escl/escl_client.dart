import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:xml/xml.dart';

import 'escl_models.dart';

/// Minimal eSCL client: capabilities, scan job (flatbed / ADF / duplex),
/// page download. Spec: Mopria eSCL 2.x over HTTP(S).
class EsclClient {
  EsclClient(this.device, {this.pageTimeout = const Duration(seconds: 90)}) {
    _http = HttpClient()..connectionTimeout = const Duration(seconds: 10);
    if (device.secure) {
      // Scanners ship self-signed certificates. Trust ONLY this device's host.
      _http.badCertificateCallback =
          (cert, host, port) => host == device.host && port == device.port;
    }
  }

  final EsclDevice device;
  final Duration pageTimeout;
  late final HttpClient _http;

  Uri _u(String path) => device.base.replace(path: '${device.base.path}/$path');

  // ---- capabilities -------------------------------------------------------

  Future<EsclCapabilities> capabilities() async {
    final r = await _request('GET', _u('ScannerCapabilities'));
    if (r.status != 200) throw EsclException('capabilities HTTP ${r.status}');
    return parseCapabilities(String.fromCharCodes(r.body));
  }

  static EsclCapabilities parseCapabilities(String xml) {
    final doc = XmlDocument.parse(xml);
    Iterable<XmlElement> all(String local) =>
        doc.descendantElements.where((e) => e.name.local == local);
    String? first(String local) {
      final it = all(local);
      return it.isEmpty ? null : it.first.innerText.trim();
    }

    final res = <int>{
      for (final e in all('DiscreteResolution'))
        if (int.tryParse(e.childElements
                .firstWhere((c) => c.name.local == 'XResolution')
                .innerText
                .trim()) !=
            null)
          int.parse(e.childElements
              .firstWhere((c) => c.name.local == 'XResolution')
              .innerText
              .trim()),
    }.toList()
      ..sort();

    return EsclCapabilities(
      make: first('MakeAndModel') ?? first('Make') ?? 'Scanner',
      platen: all('Platen').isNotEmpty,
      adf: all('AdfSimplexInputCaps').isNotEmpty,
      adfDuplex: all('AdfDuplexInputCaps').isNotEmpty,
      resolutions: res,
      formats: {for (final e in all('DocumentFormat')) e.innerText.trim()}.toList(),
      colors: {for (final e in all('ColorMode')) e.innerText.trim()}.toList(),
    );
  }

  // ---- scanning -----------------------------------------------------------

  static String buildScanSettings({
    required EsclSource source,
    required int dpi,
    required EsclColor color,
    String format = 'image/jpeg',
  }) {
    final input = source == EsclSource.platen ? 'Platen' : 'Feeder';
    return '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<scan:ScanSettings xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" '
        'xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">'
        '<pwg:Version>2.0</pwg:Version>'
        '<pwg:InputSource>$input</pwg:InputSource>'
        '${source == EsclSource.adfDuplex ? '<scan:Duplex>true</scan:Duplex>' : ''}'
        '<scan:ColorMode>${color.wire}</scan:ColorMode>'
        '<scan:XResolution>$dpi</scan:XResolution>'
        '<scan:YResolution>$dpi</scan:YResolution>'
        '<pwg:DocumentFormat>$format</pwg:DocumentFormat>'
        '</scan:ScanSettings>';
  }

  /// Runs one scan job and returns every page (both sides when duplex).
  /// [onPage] fires as each page arrives.
  Future<List<Uint8List>> scan({
    required EsclSource source,
    required int dpi,
    required EsclColor color,
    void Function(int pageCount)? onPage,
  }) async {
    final body = buildScanSettings(source: source, dpi: dpi, color: color);
    final create = await _request('POST', _u('ScanJobs'),
        body: body, contentType: 'text/xml');
    if (create.status == 503) throw EsclException('Scanner is busy');
    if (create.status != 201) {
      throw EsclException('scan job rejected (HTTP ${create.status}) — '
          'check paper in feeder / cover closed');
    }
    final loc = create.headers['location'];
    if (loc == null) throw EsclException('no job location returned');
    final job = resolveLocation(device.base, loc);

    final pages = <Uint8List>[];
    final deadline = DateTime.now().add(pageTimeout);
    try {
      while (true) {
        final r = await _request('GET', Uri.parse('$job/NextDocument'));
        if (r.status == 200) {
          pages.add(r.body);
          onPage?.call(pages.length);
          if (source == EsclSource.platen) break; // flatbed = one sheet
          continue;
        }
        if (r.status == 404) break; // no more pages
        if (r.status == 503) {
          // Scanner still working on the next sheet.
          if (DateTime.now().isAfter(deadline)) {
            throw EsclException('timed out waiting for the next page');
          }
          await Future<void>.delayed(const Duration(milliseconds: 700));
          continue;
        }
        throw EsclException('page download failed (HTTP ${r.status})');
      }
    } finally {
      // Best effort; most scanners end the job themselves.
      unawaited(_request('DELETE', job).then((_) {}, onError: (_) {}));
    }
    if (pages.isEmpty) {
      throw EsclException('scanner returned no pages — is paper loaded?');
    }
    return pages;
  }

  /// Location may be absolute or a path; some firmware returns http:// even
  /// for https devices or an internal IP. Always talk to the device we know.
  static Uri resolveLocation(Uri base, String location) {
    final l = Uri.parse(location);
    final path = l.path.endsWith('/') && l.path.length > 1
        ? l.path.substring(0, l.path.length - 1)
        : l.path;
    return base.replace(path: path, query: null);
  }

  // ---- plumbing -----------------------------------------------------------

  Future<_Resp> _request(String method, Uri url,
      {String? body, String? contentType}) async {
    final req = await _http.openUrl(method, url);
    if (body != null) {
      req.headers.contentType = ContentType.parse(contentType ?? 'text/xml');
      req.add(body.codeUnits);
    }
    final res = await req.close().timeout(const Duration(seconds: 60));
    final bytes = BytesBuilder(copy: false);
    await for (final c in res) {
      bytes.add(c);
    }
    final h = <String, String>{};
    res.headers.forEach((k, v) => h[k.toLowerCase()] = v.first);
    return _Resp(res.statusCode, h, bytes.takeBytes());
  }

  void close() => _http.close(force: true);
}

class _Resp {
  _Resp(this.status, this.headers, this.body);
  final int status;
  final Map<String, String> headers;
  final Uint8List body;
}
