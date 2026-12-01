import 'dart:typed_data';

import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:syncfusion_flutter_pdf/pdf.dart' as sf;

import 'ocr_service.dart';

class PdfPageInput {
  const PdfPageInput(this.imageBytes, this.pixelWidth, this.pixelHeight, {this.ocr});
  final Uint8List imageBytes;
  final int pixelWidth;
  final int pixelHeight;
  final OcrPage? ocr; // when present -> searchable (invisible text layer)
}

class PdfService {
  /// Builds a PDF whose page size matches the scan at [dpi]. If a page has OCR
  /// data an invisible text layer is drawn over the image, so the PDF is
  /// searchable/selectable while looking identical to the scan.
  static Future<Uint8List> build(List<PdfPageInput> pages, int dpi) async {
    final doc = pw.Document();
    final pt = 72.0 / dpi;
    for (final p in pages) {
      final w = p.pixelWidth * pt, h = p.pixelHeight * pt;
      final image = pw.MemoryImage(p.imageBytes);
      doc.addPage(pw.Page(
        pageFormat: PdfPageFormat(w, h),
        margin: pw.EdgeInsets.zero,
        build: (ctx) => pw.Stack(children: [
          pw.Positioned.fill(child: pw.Image(image, fit: pw.BoxFit.fill)),
          if (p.ocr != null) pw.Positioned.fill(child: _textLayer(p.ocr!, pt, h)),
        ]),
      ));
    }
    return doc.save();
  }

  static pw.Widget _textLayer(OcrPage ocr, double pt, double pageH) {
    return pw.Builder(builder: (ctx) {
      final font = pw.Font.helvetica().getFont(ctx); // Latin only
      return pw.CustomPaint(painter: (canvas, size) {
        canvas.setTextRenderingMode(PdfTextRenderingMode.invisible);
        for (final l in ocr.lines) {
          final text = _latin1(l.text);
          if (text.trim().isEmpty) continue;
          final size = l.box.height * pt * 0.85;
          final y = pageH - l.box.bottom * pt + l.box.height * pt * 0.2;
          canvas.drawString(font, size, text, l.box.left * pt, y);
        }
      });
    });
  }

  // The built-in Helvetica font can only encode Latin-1.
  static String _latin1(String s) =>
      String.fromCharCodes(s.runes.map((r) => r < 256 ? r : 0x3F));

  /// Encrypts an existing PDF with AES-256; [password] is required to open it.
  static Uint8List protect(Uint8List pdfBytes, String password) {
    final d = sf.PdfDocument(inputBytes: pdfBytes);
    d.security.algorithm = sf.PdfEncryptionAlgorithm.aesx256Bit;
    d.security.userPassword = password;
    final out = Uint8List.fromList(d.saveSync());
    d.dispose();
    return out;
  }
}
