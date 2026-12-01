import 'dart:io';
import 'dart:ui' show Rect;

import 'package:google_mlkit_text_recognition/google_mlkit_text_recognition.dart';

/// One recognised line with its pixel bounding box (top-left origin).
class OcrLine {
  const OcrLine(this.text, this.box);
  final String text;
  final Rect box;
}

class OcrPage {
  const OcrPage(this.lines);
  final List<OcrLine> lines;
  String get text => lines.map((l) => l.text).join('\n');
}

class OcrService {
  // ML Kit's on-device recognizer is Latin-script. Other scripts need
  // TextRecognitionScript.chinese/japanese/korean/devanagari.
  final _recognizer = TextRecognizer(script: TextRecognitionScript.latin);

  Future<OcrPage> recognise(String imagePath) async {
    final result =
        await _recognizer.processImage(InputImage.fromFile(File(imagePath)));
    return OcrPage([
      for (final b in result.blocks)
        for (final l in b.lines) OcrLine(l.text, l.boundingBox),
    ]);
  }

  Future<void> dispose() => _recognizer.close();
}
