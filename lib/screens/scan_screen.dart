import 'dart:io';

import 'package:cunning_document_scanner/cunning_document_scanner.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../models/scan_settings.dart';
import '../services/library_store.dart';
import 'network_scanner_screen.dart';
import '../services/page_order.dart';
import '../services/scan_pipeline.dart';

/// Workflow: capture pages -> review/reorder -> options/preset -> process
/// (crop, clean, OCR) -> export & file.
class ScanScreen extends StatefulWidget {
  const ScanScreen({super.key, required this.store, required this.folder});
  final LibraryStore store;
  final String folder;

  @override
  State<ScanScreen> createState() => _ScanScreenState();
}

class _ScanScreenState extends State<ScanScreen> {
  final _pages = <String>[];
  final _backs = <String>[]; // duplex: back sides captured in a 2nd pass
  final _flat = <String>{}; // pages from a network scanner: already flat, skip auto-crop
  bool _duplexPass = false;
  ScanSettings _s = ScanPreset.defaults.first.settings;
  late String _folder = widget.folder;
  final _title = TextEditingController(
      text: 'Scan ${DateTime.now().toString().substring(0, 16)}');
  bool _busy = false;
  String _status = '';

  List<String> get _target => _duplexPass ? _backs : _pages;

  /// Native edge detection + perspective correction (ML Kit / VisionKit).
  Future<void> _capture() async {
    final paths = await CunningDocumentScanner.getPictures(noOfPages: 50);
    if (paths != null) setState(() => _target.addAll(paths));
  }

  /// Network scanner (eSCL/AirScan): flatbed, feeder, or duplex feeder.
  Future<void> _network() async {
    final paths = await Navigator.push<List<String>>(
        context,
        MaterialPageRoute(
            builder: (_) => NetworkScannerScreen(settings: _s)));
    if (paths != null) {
      setState(() {
        _target.addAll(paths);
        _flat.addAll(paths);
      });
    }
  }

  /// Gallery import; OpenCV auto-crop in the pipeline handles the flattening.
  Future<void> _import() async {
    final files = await ImagePicker().pickMultiImage();
    setState(() => _target.addAll(files.map((f) => f.path)));
  }

  Future<void> _finish() async {
    var pages = [..._pages];
    if (_backs.isNotEmpty) {
      try {
        pages = interleaveDuplex(_pages, _backs);
      } on ArgumentError catch (e) {
        _snack(e.message.toString());
        return;
      }
    }
    if (pages.isEmpty) return _snack('Capture at least one page.');
    setState(() => _busy = true);
    final pipeline = ScanPipeline(widget.store);
    try {
      await pipeline.run(
        pagePaths: pages,
        title: _title.text.trim().isEmpty ? 'Scan' : _title.text.trim(),
        folder: _folder,
        settings: _s,
        noCropPaths: _flat,
        onProgress: (d, t) => setState(() => _status = 'Processing page $d of $t…'),
      );
      if (mounted) Navigator.pop(context);
    } catch (e) {
      _snack('Failed: $e');
    } finally {
      await pipeline.dispose();
      if (mounted) setState(() => _busy = false);
    }
  }

  void _snack(String m) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));

  @override
  Widget build(BuildContext context) {
    final total = _pages.length + _backs.length;
    return Scaffold(
      appBar: AppBar(title: const Text('New scan')),
      body: _busy
          ? Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
              const CircularProgressIndicator(), const SizedBox(height: 16), Text(_status)]))
          : ListView(padding: const EdgeInsets.all(16), children: [
              TextField(controller: _title, decoration: const InputDecoration(labelText: 'Title')),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                initialValue: _folder,
                decoration: const InputDecoration(labelText: 'Folder'),
                items: [for (final f in widget.store.folders) DropdownMenuItem(value: f, child: Text(f))],
                onChanged: (v) => setState(() => _folder = v ?? _folder),
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<ScanPreset>(
                decoration: const InputDecoration(labelText: 'Preset'),
                items: [for (final p in widget.store.presets) DropdownMenuItem(value: p, child: Text(p.name))],
                onChanged: (p) => setState(() => _s = p?.settings ?? _s),
              ),
              const SizedBox(height: 8),
              _options(),
              const Divider(height: 32),
              SegmentedButton<bool>(
                segments: const [
                  ButtonSegment(value: false, label: Text('Fronts / single-sided')),
                  ButtonSegment(value: true, label: Text('Backs (duplex)')),
                ],
                selected: {_duplexPass},
                onSelectionChanged: (v) => setState(() => _duplexPass = v.first),
              ),
              if (_duplexPass)
                const Padding(
                  padding: EdgeInsets.only(top: 8),
                  child: Text('Flip the whole stack and scan the backs. They are merged in the right order automatically.'),
                ),
              const SizedBox(height: 12),
              Row(children: [
                Expanded(child: FilledButton.icon(
                    onPressed: _capture, icon: const Icon(Icons.camera_alt), label: const Text('Scan pages'))),
                const SizedBox(width: 8),
                OutlinedButton.icon(onPressed: _import, icon: const Icon(Icons.photo_library), label: const Text('Import')),
              ]),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                  onPressed: _network,
                  icon: const Icon(Icons.print_outlined),
                  label: const Text('Network scanner (feeder / duplex)')),
              const SizedBox(height: 12),
              Text('${_pages.length} front · ${_backs.length} back'),
              _thumbs(_target),
              const SizedBox(height: 16),
              FilledButton(onPressed: total == 0 ? null : _finish, child: const Text('Process & save')),
            ]),
    );
  }

  Widget _thumbs(List<String> list) => SizedBox(
        height: 120,
        child: ReorderableListView(
          scrollDirection: Axis.horizontal,
          buildDefaultDragHandles: true,
          onReorder: (a, b) => setState(() {
            if (b > a) b--;
            list.insert(b, list.removeAt(a));
          }),
          children: [
            for (final p in list)
              Padding(
                key: ValueKey('$p${_duplexPass}'),
                padding: const EdgeInsets.all(4),
                child: Stack(children: [
                  Image.file(File(p), height: 112, fit: BoxFit.cover),
                  Positioned(
                    right: 0,
                    child: GestureDetector(
                      onTap: () => setState(() => list.remove(p)),
                      child: const CircleAvatar(radius: 10, child: Icon(Icons.close, size: 12)),
                    ),
                  ),
                ]),
              ),
          ],
        ),
      );

  Widget _options() => ExpansionTile(
        title: const Text('Scan options'),
        subtitle: Text('${_s.dpi} dpi · ${_s.colorMode.name} · ${_s.format.name}'),
        children: [
          ListTile(
            title: const Text('Resolution'),
            subtitle: const Text('200–300 dpi for text, 600+ for fine print/graphics'),
            trailing: DropdownButton<int>(
              value: _s.dpi,
              items: [for (final d in dpiChoices) DropdownMenuItem(value: d, child: Text('$d dpi'))],
              onChanged: (v) => setState(() => _s = _s.copyWith(dpi: v)),
            ),
          ),
          ListTile(
            title: const Text('Colour mode'),
            trailing: DropdownButton<ColorMode>(
              value: _s.colorMode,
              items: [for (final c in ColorMode.values) DropdownMenuItem(value: c, child: Text(c.name))],
              onChanged: (v) => setState(() => _s = _s.copyWith(colorMode: v)),
            ),
          ),
          ListTile(
            title: const Text('Paper size'),
            trailing: DropdownButton<PaperSize>(
              value: _s.paper,
              items: [for (final p in PaperSize.values) DropdownMenuItem(value: p, child: Text(p.name))],
              onChanged: (v) => setState(() => _s = _s.copyWith(paper: v)),
            ),
          ),
          ListTile(
            title: const Text('Export as'),
            trailing: DropdownButton<ExportFormat>(
              value: _s.format,
              items: [for (final f in ExportFormat.values) DropdownMenuItem(value: f, child: Text(f.name))],
              onChanged: (v) => setState(() => _s = _s.copyWith(format: v)),
            ),
          ),
          SwitchListTile(title: const Text('Auto-crop & flatten'), value: _s.autoCrop,
              onChanged: (v) => setState(() => _s = _s.copyWith(autoCrop: v))),
          SwitchListTile(title: const Text('Remove shadows'), value: _s.removeShadows,
              onChanged: (v) => setState(() => _s = _s.copyWith(removeShadows: v))),
          SwitchListTile(title: const Text('Whiten background'), value: _s.whitenBackground,
              onChanged: (v) => setState(() => _s = _s.copyWith(whitenBackground: v))),
          SwitchListTile(title: const Text('Recognise text (OCR)'), value: _s.runOcr,
              onChanged: (v) => setState(() => _s = _s.copyWith(runOcr: v))),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: TextField(
              obscureText: true,
              decoration: const InputDecoration(
                  labelText: 'PDF password (optional, AES-256)'),
              onChanged: (v) => _s = v.isEmpty ? _s.copyWith(clearPassword: true) : _s.copyWith(password: v),
            ),
          ),
          TextButton.icon(
            icon: const Icon(Icons.bookmark_add_outlined),
            label: const Text('Save settings as preset'),
            onPressed: _savePreset,
          ),
        ],
      );

  Future<void> _savePreset() async {
    final c = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Preset name'),
        content: TextField(controller: c, autofocus: true),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, c.text), child: const Text('Save')),
        ],
      ),
    );
    if (name != null && name.trim().isNotEmpty) {
      await widget.store.savePreset(ScanPreset(name.trim(), _s));
      setState(() {});
    }
  }
}
