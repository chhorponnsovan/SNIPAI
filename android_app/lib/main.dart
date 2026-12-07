import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:receive_sharing_intent/receive_sharing_intent.dart';

import 'screens/home_screen.dart';
import 'screens/snip_screen.dart';
import 'settings/settings_store.dart';
import 'ui/theme.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(SnipAiApp(store: SettingsStore()));
}

class SnipAiApp extends StatefulWidget {
  const SnipAiApp({super.key, required this.store});

  final SettingsStore store;

  @override
  State<SnipAiApp> createState() => _SnipAiAppState();
}

class _SnipAiAppState extends State<SnipAiApp> {
  final _navigator = GlobalKey<NavigatorState>();
  StreamSubscription<List<SharedMediaFile>>? _shareSub;

  @override
  void initState() {
    super.initState();
    if (Platform.isAndroid) _listenForShares();
  }

  /// Images shared to SnipAI (ACTION_SEND image/*): both the one that
  /// launched the app (cold start) and ones arriving while it runs.
  Future<void> _listenForShares() async {
    final sharing = ReceiveSharingIntent.instance;
    _shareSub = sharing.getMediaStream().listen(_onShared, onError: (_) {});
    try {
      final initial = await sharing.getInitialMedia();
      if (initial.isNotEmpty) {
        if (_navigator.currentState != null) {
          await _onShared(initial);
        } else {
          // Wait for the first frame so the navigator exists.
          WidgetsBinding.instance
            ..addPostFrameCallback((_) => _onShared(initial))
            ..scheduleFrame();
        }
      }
    } catch (_) {}
    unawaited(sharing.reset());
  }

  Future<void> _onShared(List<SharedMediaFile> files) async {
    final image = files.where((f) => f.type == SharedMediaType.image).firstOrNull ??
        files.where((f) => (f.mimeType ?? '').startsWith('image/')).firstOrNull;
    if (image == null) return;
    try {
      final bytes = await File(image.path).readAsBytes();
      _openSnip(bytes);
    } catch (e) {
      final ctx = _navigator.currentContext;
      if (ctx != null && ctx.mounted) {
        ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text("Couldn't read the shared image: $e")));
      }
    } finally {
      unawaited(ReceiveSharingIntent.instance.reset());
    }
  }

  /// Opens a snip on top of the home screen, replacing any open snip.
  void _openSnip(Uint8List bytes) {
    final nav = _navigator.currentState;
    if (nav == null) return;
    nav.popUntil((r) => r.isFirst);
    nav.push(MaterialPageRoute(
      builder: (_) => SnipScreen(bytes: bytes, store: widget.store),
    ));
  }

  @override
  void dispose() {
    _shareSub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'SnipAI',
      navigatorKey: _navigator,
      debugShowCheckedModeBanner: false,
      theme: buildTheme(Brightness.light),
      darkTheme: buildTheme(Brightness.dark),
      themeMode: ThemeMode.dark,
      home: HomeScreen(store: widget.store, onImage: _openSnip),
    );
  }
}
