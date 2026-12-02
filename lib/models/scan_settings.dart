import 'dart:convert';

enum ColorMode { color, grayscale, blackWhite }

enum ExportFormat { searchablePdf, pdf, jpeg, png }

/// Paper sizes in inches; used to turn a DPI choice into an output pixel size.
enum PaperSize {
  a4(8.27, 11.69),
  letter(8.5, 11.0),
  legal(8.5, 14.0);

  const PaperSize(this.widthIn, this.heightIn);
  final double widthIn;
  final double heightIn;
}

/// DPI guidance: 200-300 for text, 600+ for fine print / graphics.
const dpiChoices = [150, 200, 300, 600];

class ScanSettings {
  const ScanSettings({
    this.dpi = 300,
    this.paper = PaperSize.a4,
    this.colorMode = ColorMode.color,
    this.autoCrop = true,
    this.removeShadows = true,
    this.whitenBackground = false,
    this.jpegQuality = 85,
    this.runOcr = true,
    this.format = ExportFormat.searchablePdf,
    this.password,
  });

  final int dpi;
  final PaperSize paper;
  final ColorMode colorMode;
  final bool autoCrop;
  final bool removeShadows;
  final bool whitenBackground;
  final int jpegQuality;
  final bool runOcr;
  final ExportFormat format;
  final String? password;

  /// Output page size in pixels at the chosen DPI.
  (int, int) get pagePixels =>
      ((paper.widthIn * dpi).round(), (paper.heightIn * dpi).round());

  ScanSettings copyWith({
    int? dpi,
    PaperSize? paper,
    ColorMode? colorMode,
    bool? autoCrop,
    bool? removeShadows,
    bool? whitenBackground,
    int? jpegQuality,
    bool? runOcr,
    ExportFormat? format,
    String? password,
    bool clearPassword = false,
  }) =>
      ScanSettings(
        dpi: dpi ?? this.dpi,
        paper: paper ?? this.paper,
        colorMode: colorMode ?? this.colorMode,
        autoCrop: autoCrop ?? this.autoCrop,
        removeShadows: removeShadows ?? this.removeShadows,
        whitenBackground: whitenBackground ?? this.whitenBackground,
        jpegQuality: jpegQuality ?? this.jpegQuality,
        runOcr: runOcr ?? this.runOcr,
        format: format ?? this.format,
        password: clearPassword ? null : (password ?? this.password),
      );

  // Passwords are deliberately NOT persisted in presets.
  Map<String, dynamic> toJson() => {
        'dpi': dpi,
        'paper': paper.name,
        'colorMode': colorMode.name,
        'autoCrop': autoCrop,
        'removeShadows': removeShadows,
        'whitenBackground': whitenBackground,
        'jpegQuality': jpegQuality,
        'runOcr': runOcr,
        'format': format.name,
      };

  factory ScanSettings.fromJson(Map<String, dynamic> j) => ScanSettings(
        dpi: j['dpi'] as int? ?? 300,
        paper: PaperSize.values.byName(j['paper'] as String? ?? 'a4'),
        colorMode: ColorMode.values.byName(j['colorMode'] as String? ?? 'color'),
        autoCrop: j['autoCrop'] as bool? ?? true,
        removeShadows: j['removeShadows'] as bool? ?? true,
        whitenBackground: j['whitenBackground'] as bool? ?? false,
        jpegQuality: j['jpegQuality'] as int? ?? 85,
        runOcr: j['runOcr'] as bool? ?? true,
        format: ExportFormat.values
            .byName(j['format'] as String? ?? 'searchablePdf'),
      );
}

class ScanPreset {
  const ScanPreset(this.name, this.settings);
  final String name;
  final ScanSettings settings;

  Map<String, dynamic> toJson() => {'name': name, 'settings': settings.toJson()};
  factory ScanPreset.fromJson(Map<String, dynamic> j) => ScanPreset(
      j['name'] as String,
      ScanSettings.fromJson(j['settings'] as Map<String, dynamic>));

  static String encodeList(List<ScanPreset> p) =>
      jsonEncode(p.map((e) => e.toJson()).toList());
  static List<ScanPreset> decodeList(String s) => (jsonDecode(s) as List)
      .map((e) => ScanPreset.fromJson(e as Map<String, dynamic>))
      .toList();

  static const defaults = [
    ScanPreset('Text document (300 dpi, B&W)',
        ScanSettings(dpi: 300, colorMode: ColorMode.blackWhite)),
    ScanPreset('Receipt (200 dpi, grayscale)',
        ScanSettings(dpi: 200, colorMode: ColorMode.grayscale, whitenBackground: true)),
    ScanPreset('Fine print / graphics (600 dpi, color)',
        ScanSettings(dpi: 600, removeShadows: false, format: ExportFormat.pdf)),
    ScanPreset('Photo (JPEG, color)',
        ScanSettings(dpi: 300, runOcr: false, removeShadows: false, format: ExportFormat.jpeg)),
  ];
}
