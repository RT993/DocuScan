import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../escl/escl_client.dart';
import '../escl/escl_discovery.dart';
import '../escl/escl_models.dart';
import '../models/scan_settings.dart';

/// Pick a network scanner (AirScan/eSCL), choose flatbed / feeder / duplex,
/// scan, and return the page image paths to the caller.
class NetworkScannerScreen extends StatefulWidget {
  const NetworkScannerScreen({super.key, required this.settings});
  final ScanSettings settings;

  @override
  State<NetworkScannerScreen> createState() => _NetworkScannerScreenState();
}

class _NetworkScannerScreenState extends State<NetworkScannerScreen> {
  final _discovery = EsclDiscovery();
  StreamSubscription<List<EsclDevice>>? _sub;
  List<EsclDevice> _devices = [];
  String? _discoveryError;

  EsclDevice? _device;
  EsclCapabilities? _caps;
  EsclSource? _source;
  bool _busy = false;
  String _status = '';

  @override
  void initState() {
    super.initState();
    _sub = _discovery.devices.listen((d) => setState(() => _devices = d));
    _discovery.start().catchError((Object e) {
      if (mounted) setState(() => _discoveryError = '$e');
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    _discovery.stop();
    super.dispose();
  }

  Future<void> _select(EsclDevice d) async {
    setState(() {
      _device = d;
      _caps = null;
      _busy = true;
      _status = 'Contacting scanner…';
    });
    final c = EsclClient(d);
    try {
      final caps = await c.capabilities();
      setState(() {
        _caps = caps;
        _source = caps.sources.isEmpty ? null : caps.sources.first;
      });
    } catch (e) {
      _error('Could not reach ${d.name}: $e');
      setState(() => _device = null);
    } finally {
      c.close();
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _manual() async {
    final c = TextEditingController();
    final host = await showDialog<String>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Scanner address'),
        content: TextField(
            controller: c,
            autofocus: true,
            decoration: const InputDecoration(hintText: '192.168.1.50')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, c.text.trim()), child: const Text('Connect')),
        ],
      ),
    );
    if (host == null || host.isEmpty) return;
    // Plain HTTP on port 80 is the common default; most scanners also offer 443.
    await _select(EsclDevice(name: host, host: host, port: 80, secure: false));
  }

  Future<void> _scan() async {
    final dev = _device!, caps = _caps!;
    final s = widget.settings;
    final color = switch (s.colorMode) {
      ColorMode.color => EsclColor.rgb,
      ColorMode.grayscale => EsclColor.gray,
      // Scanner-side 1-bit is low quality; scan gray, threshold in the pipeline.
      ColorMode.blackWhite => EsclColor.gray,
    };
    setState(() {
      _busy = true;
      _status = 'Scanning…';
    });
    final client = EsclClient(dev);
    try {
      final pages = await client.scan(
        source: _source!,
        dpi: caps.nearestResolution(s.dpi),
        color: color,
        onPage: (n) {
          if (mounted) setState(() => _status = 'Received page $n…');
        },
      );
      final dir = await getTemporaryDirectory();
      final stamp = DateTime.now().millisecondsSinceEpoch;
      final paths = <String>[];
      for (var i = 0; i < pages.length; i++) {
        final f = File(p.join(dir.path, 'escl_${stamp}_${i + 1}.jpg'));
        await f.writeAsBytes(pages[i]);
        paths.add(f.path);
      }
      if (mounted) Navigator.pop(context, paths);
    } catch (e) {
      _error('$e');
    } finally {
      client.close();
      if (mounted) setState(() => _busy = false);
    }
  }

  void _error(String m) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));
  }

  String _label(EsclSource s) => switch (s) {
        EsclSource.platen => 'Flatbed (glass)',
        EsclSource.adfSimplex => 'Feeder – one side',
        EsclSource.adfDuplex => 'Feeder – both sides (duplex)',
      };

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Network scanner')),
      body: _busy
          ? Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
              const CircularProgressIndicator(), const SizedBox(height: 16), Text(_status)]))
          : _caps == null ? _list() : _options(),
    );
  }

  Widget _list() => ListView(children: [
        if (_discoveryError != null)
          ListTile(
              leading: const Icon(Icons.warning_amber),
              title: const Text('Automatic discovery unavailable'),
              subtitle: Text('$_discoveryError\nEnter the scanner IP instead.')),
        if (_devices.isEmpty && _discoveryError == null)
          const ListTile(
              leading: SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2)),
              title: Text('Searching for AirScan / eSCL scanners…'),
              subtitle: Text('Phone and scanner must be on the same Wi-Fi.')),
        for (final d in _devices)
          ListTile(
              leading: const Icon(Icons.print_outlined),
              title: Text(d.name),
              subtitle: Text('${d.host}:${d.port}${d.secure ? ' (secure)' : ''}'),
              onTap: () => _select(d)),
        ListTile(
            leading: const Icon(Icons.edit_outlined),
            title: const Text('Enter IP address manually'),
            onTap: _manual),
      ]);

  Widget _options() {
    final caps = _caps!;
    final s = widget.settings;
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text(caps.make, style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: 4),
      Text('Resolutions: ${caps.resolutions.join(', ')} dpi'),
      Text('Will scan at ${caps.nearestResolution(s.dpi)} dpi (preset: ${s.dpi})'),
      const SizedBox(height: 16),
      if (caps.sources.isEmpty)
        const Text('This scanner reports no usable input source.')
      else
        RadioGroup<EsclSource>(
          groupValue: _source,
          onChanged: (v) => setState(() => _source = v),
          child: Column(children: [
            for (final src in caps.sources)
              RadioListTile<EsclSource>(value: src, title: Text(_label(src))),
          ]),
        ),
      const SizedBox(height: 8),
      const Text('Feeder: load the stack face-up/as per your scanner, then press Scan. '
          'All sheets (and both sides for duplex) are captured in one pass.'),
      const SizedBox(height: 16),
      FilledButton.icon(
          onPressed: _source == null ? null : _scan,
          icon: const Icon(Icons.document_scanner),
          label: const Text('Scan')),
      TextButton(onPressed: () => setState(() => _caps = null), child: const Text('Choose another scanner')),
    ]);
  }
}
