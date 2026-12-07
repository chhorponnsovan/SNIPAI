import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class AppSettings {
  const AppSettings({required this.apiKey, required this.model});
  final String apiKey;
  final String model;

  bool get hasKey => apiKey.trim().isNotEmpty;
}

/// A model offered in Settings.
class ModelChoice {
  const ModelChoice(this.id, this.label);
  final String id;
  final String label;
}

/// Stores the Gemini API key and model in Android's encrypted storage
/// (Keystore-backed). Nothing is ever hardcoded or bundled.
class SettingsStore {
  SettingsStore({FlutterSecureStorage? storage})
      : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;

  /// Default model. 3.8 Flash is newest but often overloaded (503 "high
  /// demand"); 3.6 Flash is stable and quick. Matches the desktop app.
  static const String defaultModel = 'gemini-3.6-flash';

  /// Shown in Settings, in this order; any other model id can be typed.
  static const List<ModelChoice> modelChoices = [
    ModelChoice('gemini-3.6-flash', 'Gemini 3.6 Flash'),
    ModelChoice('gemini-3.8-flash', 'Gemini 3.8 Flash (newest)'),
    ModelChoice('gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite (fastest)'),
    ModelChoice('gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite'),
    ModelChoice('gemini-flash-latest', 'Gemini Flash (latest alias)'),
  ];

  /// Tried in order when the chosen model is busy, rate-limited or
  /// unavailable before any answer text arrived (the chosen model is skipped).
  static const List<String> fallbackModels = [
    'gemini-3.1-flash-lite',
    'gemini-3.8-flash',
    'gemini-flash-latest',
  ];

  /// Display name for a model id; custom ids are shown as-is.
  static String labelFor(String id) {
    for (final c in modelChoices) {
      if (c.id == id) return c.label;
    }
    return id;
  }

  static const _keyApiKey = 'gemini_api_key';
  static const _keyModel = 'gemini_model';

  /// A model the user saved earlier (including 3.8 Flash, the old default)
  /// is kept; only users without a saved model get [defaultModel].
  Future<AppSettings> load() async {
    final values = await _storage.readAll();
    final model = values[_keyModel]?.trim();
    return AppSettings(
      apiKey: values[_keyApiKey] ?? '',
      model: (model == null || model.isEmpty) ? defaultModel : model,
    );
  }

  Future<void> save(AppSettings s) async {
    final key = s.apiKey.trim();
    if (key.isEmpty) {
      await _storage.delete(key: _keyApiKey);
    } else {
      await _storage.write(key: _keyApiKey, value: key);
    }
    final model = s.model.trim();
    await _storage.write(key: _keyModel, value: model.isEmpty ? defaultModel : model);
  }
}
