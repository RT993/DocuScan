import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:path/path.dart' as p;
import 'package:uuid/uuid.dart';

import '../models/scan_doc.dart';
import '../models/scan_settings.dart';
import 'image_processor.dart';
import 'library_store.dart';
import 'ocr_service.dart';
import 'pdf_service.dart';

/// Raw captured pages (file paths) -> processed, OCR'd, exported ScanDoc.
class ScanPipeline {
  ScanPipeline(this.store);
  final LibraryStore store;
  final _ocr = OcrService();

  Future<ScanDoc> run({
    required List<String> pagePaths,
    required String title,
    required String folder,
    required ScanSettings settings,
    Set<String> noCropPaths = const {},
    void Function(int done, int total)? onProgress,
  }) async {
    final id = const Uuid().v4();
    final outDir = Directory(p.join(store.docsDir.path, id))..createSync();
    final processed = <Uint8List>[];
    final ocrPages = <OcrPage?>[];
    final dims = <(int, int)>[];
    final ext = (settings.colorMode == ColorMode.blackWhite ||
            settings.format == ExportFormat.png)
        ? 'png'
        : 'jpg';

    for (var i = 0; i < pagePaths.length; i++) {
      final raw = await File(pagePaths[i]).readAsBytes();
      final bytes = await ImageProcessor.process(
          raw,
          noCropPaths.contains(pagePaths[i])
              ? settings.copyWith(autoCrop: false)
              : settings);
      final tmp = File(p.join(outDir.path, 'page_${i + 1}.$ext'))
        ..writeAsBytesSync(bytes);
      processed.add(bytes);
      dims.add(await _size(tmp.path));
      ocrPages.add(settings.runOcr ? await _ocr.recognise(tmp.path) : null);
      onProgress?.call(i + 1, pagePaths.length);
    }

    final text = ocrPages.whereType<OcrPage>().map((o) => o.text).join('\n\n');
    final files = <String>[];

    switch (settings.format) {
      case ExportFormat.searchablePdf:
      case ExportFormat.pdf:
        final searchable = settings.format == ExportFormat.searchablePdf;
        var pdf = await PdfService.build([
          for (var i = 0; i < processed.length; i++)
            PdfPageInput(processed[i], dims[i].$1, dims[i].$2,
                ocr: searchable ? ocrPages[i] : null),
        ], settings.dpi);
        if (settings.password != null && settings.password!.isNotEmpty) {
          pdf = PdfService.protect(pdf, settings.password!);
        }
        final f = File(p.join(outDir.path, '${_safe(title)}.pdf'))
          ..writeAsBytesSync(pdf);
        files.add(f.path);
        // page images are only intermediates for PDF output
        for (final e in outDir.listSync().whereType<File>()) {
          if (!e.path.endsWith('.pdf')) e.deleteSync();
        }
      case ExportFormat.jpeg:
      case ExportFormat.png:
        files.addAll(outDir
            .listSync()
            .whereType<File>()
            .map((f) => f.path)
            .toList()
          ..sort());
    }

    final doc = ScanDoc(
      id: id,
      title: title,
      folder: folder,
      createdAt: DateTime.now(),
      files: files,
      pageCount: pagePaths.length,
      ocrText: text,
    );
    await store.addDoc(doc);
    return doc;
  }

  Future<(int, int)> _size(String path) async {
    final codec = await ui.instantiateImageCodec(await File(path).readAsBytes());
    final frame = await codec.getNextFrame();
    final size = (frame.image.width, frame.image.height);
    frame.image.dispose();
    codec.dispose();
    return size;
  }

  static String _safe(String s) =>
      s.replaceAll(RegExp(r'[^\w\- ]'), '_').trim().isEmpty
          ? 'scan'
          : s.replaceAll(RegExp(r'[^\w\- ]'), '_').trim();

  Future<void> dispose() => _ocr.dispose();
}
