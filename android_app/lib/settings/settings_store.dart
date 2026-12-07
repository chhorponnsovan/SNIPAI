import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class AppSettings {
  const AppSettings({required this.apiKey, required this.model});
  final String apiKey;
  final String model;

  bool get hasKey => apiKey.trim().isNotEmpty;
}

/// Stores the Gemini API key and model in Android's encrypted storage
/// (Keystore-backed). Nothing is ever hardcoded or bundled.
class SettingsStore {
  SettingsStore({FlutterSecureStorage? storage})
      : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;

  /// Default model: the current fast Flash vision model in the Gemini API.
  static const String defaultModel = 'gemini-3.8-flash';

  /// Shown as suggestions in Settings; any model id can be typed.
  static const List<String> suggestedModels = [
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
  ];

  static const _keyApiKey = 'gemini_api_key';
  static const _keyModel = 'gemini_model';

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
