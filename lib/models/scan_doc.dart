class ScanDoc {
  ScanDoc({
    required this.id,
    required this.title,
    required this.folder,
    required this.createdAt,
    required this.files,
    required this.pageCount,
    this.ocrText = '',
  });

  final String id;
  String title;
  String folder;
  final DateTime createdAt;
  final List<String> files; // exported file paths (one PDF, or one image per page)
  final int pageCount;
  final String ocrText;

  Map<String, dynamic> toJson() => {
        'id': id,
        'title': title,
        'folder': folder,
        'createdAt': createdAt.toIso8601String(),
        'files': files,
        'pageCount': pageCount,
        'ocrText': ocrText,
      };

  factory ScanDoc.fromJson(Map<String, dynamic> j) => ScanDoc(
        id: j['id'] as String,
        title: j['title'] as String,
        folder: j['folder'] as String,
        createdAt: DateTime.parse(j['createdAt'] as String),
        files: List<String>.from(j['files'] as List),
        pageCount: j['pageCount'] as int,
        ocrText: j['ocrText'] as String? ?? '',
      );
}
