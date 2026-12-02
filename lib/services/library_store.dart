import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/scan_doc.dart';
import '../models/scan_settings.dart';

/// Local library: documents + folders (JSON index) and reusable presets.
class LibraryStore {
  LibraryStore._(this._index, this._dir, this._prefs);
  final File _index;
  final Directory _dir;
  final SharedPreferences _prefs;

  final docs = <ScanDoc>[];
  final folders = <String>['Inbox'];
  final presets = <ScanPreset>[];

  Directory get docsDir => _dir;

  static Future<LibraryStore> open() async {
    final base = await getApplicationDocumentsDirectory();
    final dir = Directory('${base.path}/scans')..createSync(recursive: true);
    final s = LibraryStore._(
        File('${dir.path}/index.json'), dir, await SharedPreferences.getInstance());
    if (s._index.existsSync()) {
      final j = jsonDecode(s._index.readAsStringSync()) as Map<String, dynamic>;
      s.docs.addAll((j['docs'] as List)
          .map((e) => ScanDoc.fromJson(e as Map<String, dynamic>)));
      s.folders
        ..clear()
        ..addAll(List<String>.from(j['folders'] as List));
    }
    final p = s._prefs.getString('presets');
    s.presets.addAll(p == null ? ScanPreset.defaults : ScanPreset.decodeList(p));
    return s;
  }

  Future<void> _save() => _index.writeAsString(jsonEncode({
        'docs': docs.map((d) => d.toJson()).toList(),
        'folders': folders,
      }));

  Future<void> addDoc(ScanDoc d) async {
    docs.insert(0, d);
    await _save();
  }

  Future<void> deleteDoc(ScanDoc d) async {
    for (final f in d.files) {
      final file = File(f);
      if (file.existsSync()) file.deleteSync();
    }
    docs.remove(d);
    await _save();
  }

  Future<void> moveDoc(ScanDoc d, String folder) async {
    d.folder = folder;
    await _save();
  }

  Future<void> addFolder(String name) async {
    if (name.trim().isEmpty || folders.contains(name)) return;
    folders.add(name.trim());
    await _save();
  }

  /// Full-text search over title and OCR text.
  List<ScanDoc> search(String q, {String? folder}) {
    final needle = q.toLowerCase();
    return docs
        .where((d) => folder == null || d.folder == folder)
        .where((d) =>
            needle.isEmpty ||
            d.title.toLowerCase().contains(needle) ||
            d.ocrText.toLowerCase().contains(needle))
        .toList();
  }

  Future<void> savePreset(ScanPreset p) async {
    presets.removeWhere((e) => e.name == p.name);
    presets.add(p);
    await _prefs.setString('presets', ScanPreset.encodeList(presets));
  }
}
