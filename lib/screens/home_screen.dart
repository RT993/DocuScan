import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';

import '../models/scan_doc.dart';
import '../services/library_store.dart';
import 'scan_screen.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.store});
  final LibraryStore store;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  String _query = '';
  String? _folder; // null = all

  LibraryStore get s => widget.store;

  Future<void> _newFolder() async {
    final c = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('New folder'),
        content: TextField(controller: c, autofocus: true),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, c.text), child: const Text('Create')),
        ],
      ),
    );
    if (name != null) {
      await s.addFolder(name);
      setState(() {});
    }
  }

  Future<void> _scan() async {
    await Navigator.push(context,
        MaterialPageRoute(builder: (_) => ScanScreen(store: s, folder: _folder ?? 'Inbox')));
    setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final docs = s.search(_query, folder: _folder);
    return Scaffold(
      appBar: AppBar(
        title: const Text('DocuScan'),
        actions: [IconButton(icon: const Icon(Icons.create_new_folder_outlined), onPressed: _newFolder)],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(56),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: SearchBar(
              hintText: 'Search titles and scanned text',
              leading: const Icon(Icons.search),
              onChanged: (v) => setState(() => _query = v),
            ),
          ),
        ),
      ),
      body: Column(children: [
        SizedBox(
          height: 52,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            children: [
              for (final f in [null, ...s.folders])
                Padding(
                  padding: const EdgeInsets.all(4),
                  child: ChoiceChip(
                    label: Text(f ?? 'All'),
                    selected: _folder == f,
                    onSelected: (_) => setState(() => _folder = f),
                  ),
                ),
            ],
          ),
        ),
        Expanded(
          child: docs.isEmpty
              ? const Center(child: Text('No scans yet. Tap Scan to start.'))
              : ListView.builder(
                  itemCount: docs.length,
                  itemBuilder: (_, i) => _tile(docs[i]),
                ),
        ),
      ]),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _scan,
        icon: const Icon(Icons.document_scanner),
        label: const Text('Scan'),
      ),
    );
  }

  Widget _tile(ScanDoc d) => Dismissible(
        key: ValueKey(d.id),
        direction: DismissDirection.endToStart,
        background: Container(
            color: Colors.red,
            alignment: Alignment.centerRight,
            padding: const EdgeInsets.only(right: 16),
            child: const Icon(Icons.delete, color: Colors.white)),
        confirmDismiss: (_) async => await showDialog<bool>(
              context: context,
              builder: (_) => AlertDialog(
                title: Text('Delete "${d.title}"?'),
                actions: [
                  TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
                  FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Delete')),
                ],
              ),
            ),
        onDismissed: (_) async {
          await s.deleteDoc(d);
          setState(() {});
        },
        child: ListTile(
          leading: const Icon(Icons.description_outlined),
          title: Text(d.title),
          subtitle: Text('${d.folder} · ${d.pageCount} page(s) · '
              '${d.createdAt.toLocal().toString().substring(0, 16)}'),
          trailing: PopupMenuButton<String>(
            onSelected: (v) async {
              if (v == 'share') {
                await Share.shareXFiles([for (final f in d.files) XFile(f)], subject: d.title);
              } else {
                await s.moveDoc(d, v);
                setState(() {});
              }
            },
            itemBuilder: (_) => [
              const PopupMenuItem(value: 'share', child: Text('Share / export…')),
              const PopupMenuDivider(),
              for (final f in s.folders)
                PopupMenuItem(value: f, child: Text('Move to $f')),
            ],
          ),
        ),
      );
}
