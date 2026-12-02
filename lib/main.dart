import 'package:flutter/material.dart';

import 'screens/home_screen.dart';
import 'services/library_store.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final store = await LibraryStore.open();
  runApp(DocuScanApp(store: store));
}

class DocuScanApp extends StatelessWidget {
  const DocuScanApp({super.key, required this.store});
  final LibraryStore store;

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'DocuScan',
        theme: ThemeData(colorSchemeSeed: Colors.indigo, useMaterial3: true),
        darkTheme: ThemeData(
            colorSchemeSeed: Colors.indigo,
            brightness: Brightness.dark,
            useMaterial3: true),
        home: HomeScreen(store: store),
      );
}
