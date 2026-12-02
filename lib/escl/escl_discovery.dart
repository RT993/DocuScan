import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:nsd/nsd.dart' as nsd;

import 'escl_models.dart';

/// Finds eSCL scanners via Bonjour/mDNS (`_uscan._tcp`, `_uscans._tcp`).
/// Uses the platform's native service discovery (NWBrowser/Bonjour on iOS,
/// NsdManager on Android), so no iOS multicast entitlement is needed.
class EsclDiscovery {
  final _found = <String, EsclDevice>{};
  final _controller = StreamController<List<EsclDevice>>.broadcast();
  final _handles = <nsd.Discovery>[];

  Stream<List<EsclDevice>> get devices => _controller.stream;

  Future<void> start() async {
    for (final (type, secure) in [('_uscan._tcp', false), ('_uscans._tcp', true)]) {
      final d = await nsd.startDiscovery(type, ipLookupType: nsd.IpLookupType.any);
      d.addServiceListener((service, status) async {
        if (status != nsd.ServiceStatus.found) return;
        final r = service.host == null ? await nsd.resolve(service) : service;
        final dev = fromService(r, secure: secure);
        if (dev != null) {
          _found['${dev.host}:${dev.port}'] = dev;
          _controller.add(_found.values.toList());
        }
      });
      _handles.add(d);
    }
  }

  static EsclDevice? fromService(nsd.Service s, {required bool secure}) {
    final host = (s.addresses != null && s.addresses!.isNotEmpty)
        ? s.addresses!.first.address
        : s.host;
    if (host == null || s.port == null) return null;
    return EsclDevice(
      name: s.name ?? host,
      host: host,
      port: s.port!,
      secure: secure,
      rootPath: txt(s.txt, 'rs') ?? 'eSCL',
    );
  }

  static String? txt(Map<String, Uint8List?>? t, String key) {
    final v = t?[key];
    return v == null ? null : utf8.decode(v, allowMalformed: true);
  }

  Future<void> stop() async {
    for (final h in _handles) {
      await nsd.stopDiscovery(h);
    }
    _handles.clear();
  }
}
