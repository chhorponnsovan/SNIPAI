import 'package:material_ui/material_ui.dart';

import '../gemini/gemini_client.dart';
import '../settings/settings_store.dart';

/// Gemini API key (kept in encrypted storage), model, and a key test.
/// Pops `true` when settings were saved.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key, required this.store, this.missingKey = false});

  final SettingsStore store;
  final bool missingKey;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  final _key = TextEditingController();
  final _model = TextEditingController();
  bool _loaded = false;
  bool _obscure = true;
  bool _testing = false;
  String? _testResult;
  bool _testOk = false;

  @override
  void initState() {
    super.initState();
    widget.store.load().then((s) {
      if (!mounted) return;
      setState(() {
        _key.text = s.apiKey;
        _model.text = s.model;
        _loaded = true;
      });
    });
  }

  @override
  void dispose() {
    _key.dispose();
    _model.dispose();
    super.dispose();
  }

  AppSettings get _current => AppSettings(apiKey: _key.text.trim(), model: _model.text.trim());

  Future<void> _test() async {
    final s = _current;
    if (!s.hasKey) {
      setState(() {
        _testOk = false;
        _testResult = 'Enter an API key first.';
      });
      return;
    }
    setState(() {
      _testing = true;
      _testResult = null;
    });
    final model = s.model.isEmpty ? SettingsStore.defaultModel : s.model;
    final error = await GeminiClient(apiKey: s.apiKey, model: model).testKey();
    if (!mounted) return;
    setState(() {
      _testing = false;
      _testOk = error == null;
      _testResult = error ?? 'Key works, and "$model" is available.';
    });
  }

  Future<void> _save() async {
    await widget.store.save(_current);
    if (mounted) Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final text = Theme.of(context).textTheme;
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: !_loaded
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (widget.missingKey)
                  Card(
                    color: cs.primaryContainer,
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Text('Add your Gemini API key to start asking questions.',
                          style: TextStyle(color: cs.onPrimaryContainer)),
                    ),
                  ),
                const SizedBox(height: 8),
                Text('Gemini API key', style: text.titleMedium),
                const SizedBox(height: 8),
                TextField(
                  controller: _key,
                  obscureText: _obscure,
                  autocorrect: false,
                  enableSuggestions: false,
                  decoration: InputDecoration(
                    border: const OutlineInputBorder(),
                    hintText: 'AIza…',
                    suffixIcon: IconButton(
                      tooltip: _obscure ? 'Show key' : 'Hide key',
                      icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                      onPressed: () => setState(() => _obscure = !_obscure),
                    ),
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  'Get a free key at aistudio.google.com/apikey. It is stored encrypted on '
                  'this phone and only sent to Google.',
                  style: text.bodySmall!.copyWith(color: cs.onSurfaceVariant),
                ),
                const SizedBox(height: 24),
                Text('Model', style: text.titleMedium),
                const SizedBox(height: 8),
                TextField(
                  controller: _model,
                  autocorrect: false,
                  decoration: const InputDecoration(
                    border: OutlineInputBorder(),
                    hintText: SettingsStore.defaultModel,
                  ),
                ),
                const SizedBox(height: 8),
                Wrap(spacing: 8, runSpacing: 4, children: [
                  for (final m in SettingsStore.modelChoices)
                    ChoiceChip(
                      label: Text(m.label),
                      selected: _model.text.trim() == m.id,
                      onSelected: (_) => setState(() => _model.text = m.id),
                    ),
                ]),
                const SizedBox(height: 6),
                Text(
                  'If the chosen model is busy or unavailable before it starts answering, '
                  'SnipAI retries with ${SettingsStore.fallbackModels.join(', ')}.',
                  style: text.bodySmall!.copyWith(color: cs.onSurfaceVariant),
                ),
                const SizedBox(height: 24),
                Row(children: [
                  OutlinedButton.icon(
                    onPressed: _testing ? null : _test,
                    icon: _testing
                        ? const SizedBox(
                            width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.network_check_rounded),
                    label: const Text('Test key'),
                  ),
                  const Spacer(),
                  FilledButton(onPressed: _save, child: const Text('Save')),
                ]),
                if (_testResult != null) ...[
                  const SizedBox(height: 12),
                  Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Icon(_testOk ? Icons.check_circle_rounded : Icons.error_outline_rounded,
                        color: _testOk ? Colors.green : cs.error, size: 20),
                    const SizedBox(width: 8),
                    Expanded(child: Text(_testResult!)),
                  ]),
                ],
              ],
            ),
    );
  }
}
