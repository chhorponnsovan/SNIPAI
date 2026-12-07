import 'dart:typed_data';

import 'package:image_picker/image_picker.dart';
import 'package:material_ui/material_ui.dart';

import '../settings/settings_store.dart';
import 'settings_screen.dart';

/// Shown when the app is opened from the launcher, without a shared image.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.store, required this.onImage});

  final SettingsStore store;
  final void Function(Uint8List bytes) onImage;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  bool? _hasKey;

  @override
  void initState() {
    super.initState();
    _refreshKey();
  }

  Future<void> _refreshKey() async {
    final s = await widget.store.load();
    if (mounted) setState(() => _hasKey = s.hasKey);
  }

  Future<void> _pick() async {
    final file = await ImagePicker().pickImage(source: ImageSource.gallery);
    if (file == null) return;
    widget.onImage(await file.readAsBytes());
  }

  Future<void> _settings() async {
    await Navigator.of(context).push(MaterialPageRoute<bool>(
      builder: (_) => SettingsScreen(store: widget.store),
    ));
    _refreshKey();
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final text = Theme.of(context).textTheme;
    return Scaffold(
      appBar: AppBar(
        title: const Text('SnipAI'),
        actions: [
          IconButton(
            tooltip: 'Settings',
            icon: const Icon(Icons.settings_outlined),
            onPressed: _settings,
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                Container(
                  width: 88,
                  height: 88,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    gradient: LinearGradient(
                      colors: [cs.primary, cs.tertiary],
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                    ),
                  ),
                  child: Icon(Icons.auto_awesome, size: 40, color: cs.onPrimary),
                ),
                const SizedBox(height: 24),
                Text('Ask AI about any screenshot',
                    style: text.headlineSmall, textAlign: TextAlign.center),
                const SizedBox(height: 12),
                Text(
                  'Take a screenshot, tap Share and choose SnipAI. '
                  'Gemini answers and draws right on the image.',
                  style: text.bodyLarge!.copyWith(color: cs.onSurfaceVariant),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 32),
                FilledButton.icon(
                  onPressed: _pick,
                  icon: const Icon(Icons.photo_library_outlined),
                  label: const Text('Pick from gallery'),
                  style: FilledButton.styleFrom(minimumSize: const Size(220, 52)),
                ),
                if (_hasKey == false) ...[
                  const SizedBox(height: 24),
                  Card(
                    color: cs.secondaryContainer,
                    child: ListTile(
                      leading: Icon(Icons.key_rounded, color: cs.onSecondaryContainer),
                      title: Text('Add your Gemini API key',
                          style: TextStyle(color: cs.onSecondaryContainer)),
                      subtitle: Text('Needed before you can ask questions.',
                          style: TextStyle(color: cs.onSecondaryContainer)),
                      onTap: _settings,
                    ),
                  ),
                ],
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
