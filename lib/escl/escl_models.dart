/// Pure-Dart eSCL (AirScan / Mopria) models — no Flutter imports so they can
/// be unit-tested on the plain Dart VM.
enum EsclSource { platen, adfSimplex, adfDuplex }

enum EsclColor {
  rgb('RGB24'),
  gray('Grayscale8'),
  bw('BlackAndWhite1');

  const EsclColor(this.wire);
  final String wire;
}

class EsclCapabilities {
  const EsclCapabilities({
    required this.make,
    required this.platen,
    required this.adf,
    required this.adfDuplex,
    required this.resolutions,
    required this.formats,
    required this.colors,
  });

  final String make;
  final bool platen;
  final bool adf;
  final bool adfDuplex;
  final List<int> resolutions; // dpi, ascending
  final List<String> formats; // MIME types
  final List<String> colors; // wire names

  List<EsclSource> get sources => [
        if (platen) EsclSource.platen,
        if (adf) EsclSource.adfSimplex,
        if (adfDuplex) EsclSource.adfDuplex,
      ];

  /// Closest resolution the scanner actually supports.
  int nearestResolution(int wanted) {
    if (resolutions.isEmpty) return wanted;
    return resolutions.reduce(
        (a, b) => (a - wanted).abs() <= (b - wanted).abs() ? a : b);
  }
}

class EsclDevice {
  const EsclDevice({
    required this.name,
    required this.host,
    required this.port,
    required this.secure,
    this.rootPath = 'eSCL',
  });

  final String name;
  final String host;
  final int port;
  final bool secure;
  final String rootPath;

  Uri get base => Uri(
      scheme: secure ? 'https' : 'http',
      host: host,
      port: port,
      path: '/${rootPath.replaceAll(RegExp(r'^/+|/+$'), '')}');

  @override
  String toString() => '$name ($host:$port)';
}

class EsclException implements Exception {
  EsclException(this.message);
  final String message;
  @override
  String toString() => 'eSCL: $message';
}
