import 'dart:async';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:material_ui/material_ui.dart';

import '../gemini/gemini_client.dart';
import '../protocol/annotation.dart';
import '../protocol/ndjson_parser.dart';
import '../settings/settings_store.dart';
import '../ui/annotation_painter.dart';

/// One question and its streamed answer. Each turn keeps its own drawings,
/// so ids like "a1" from different answers never collide.
class ChatTurn {
  ChatTurn(this.question);

  final String question;
  final StringBuffer _answer = StringBuffer();
  List<PlacedAnnotation> drawings = const [];
  String rawReply = '';
  bool streaming = true;
  String? error;

  /// The model the user chose for this turn.
  String chosenModel = '';

  /// The model currently answering (or that answered).
  String? model;

  /// True when [model] is a fallback because the chosen one was busy.
  bool fellBack = false;

  String get answer => _answer.toString();

  Annotation? drawing(String id) {
    for (final d in drawings) {
      if (d.annotation.id == id) return d.annotation;
    }
    return null;
  }
}

/// State for one snip: the image, the conversation about it, which turn's
/// drawings are on screen and which drawing is selected.
class SnipSession extends ChangeNotifier {
  SnipSession._(this.image, this.uploadBytes, this.uploadMime);

  final ui.Image image;
  final Uint8List uploadBytes;
  final String uploadMime;

  final List<ChatTurn> turns = [];
  final Stopwatch _clock = Stopwatch()..start();
  StreamSubscription<ReplyStreamEvent>? _sub;

  int? _shownTurn;
  String? _selectedId;

  /// Longest side sent to Gemini. Coordinates are normalized, so
  /// downscaling doesn't affect where drawings land.
  static const int maxUploadSide = 2048;

  /// Decodes [bytes] and prepares the copy that will be uploaded.
  static Future<SnipSession> fromBytes(Uint8List bytes) async {
    final codec = await ui.instantiateImageCodec(bytes);
    final frame = await codec.getNextFrame();
    codec.dispose();
    final image = frame.image;

    var mime = sniffImageMime(bytes);
    var upload = bytes;
    final longest = image.width > image.height ? image.width : image.height;
    final supported = mime == 'image/png' || mime == 'image/jpeg' || mime == 'image/webp';
    if (!supported || longest > maxUploadSide || bytes.length > 7 * 1024 * 1024) {
      final scale = longest > maxUploadSide ? maxUploadSide / longest : 1.0;
      final w = (image.width * scale).round(), h = (image.height * scale).round();
      final rec = ui.PictureRecorder();
      Canvas(rec).drawImageRect(
        image,
        Rect.fromLTWH(0, 0, image.width.toDouble(), image.height.toDouble()),
        Rect.fromLTWH(0, 0, w.toDouble(), h.toDouble()),
        Paint()..filterQuality = FilterQuality.high,
      );
      final scaled = await rec.endRecording().toImage(w, h);
      final png = await scaled.toByteData(format: ui.ImageByteFormat.png);
      scaled.dispose();
      if (png != null) {
        upload = png.buffer.asUint8List();
        mime = 'image/png';
      }
    }
    return SnipSession._(image, upload, mime);
  }

  double get clockMs => _clock.elapsedMicroseconds / 1000.0;
  bool get isStreaming => _sub != null;

  /// Index of the turn whose drawings are on the image (latest by default).
  int? get shownTurn => _shownTurn ?? (turns.isEmpty ? null : turns.length - 1);
  String? get selectedId => _selectedId;

  List<PlacedAnnotation> get shownDrawings {
    final i = shownTurn;
    return i == null ? const [] : turns[i].drawings;
  }

  /// When the newest drawing finishes animating, on [clockMs]'s timeline.
  double get animationsEndMs {
    var end = 0.0;
    for (final d in shownDrawings) {
      if (d.arrivedMs + kDrawMs > end) end = d.arrivedMs + kDrawMs;
    }
    return end;
  }

  void showTurn(int index) {
    if (index == shownTurn) return;
    _shownTurn = index;
    _selectedId = null;
    // Replay the drawings' entry animation for the turn being shown.
    final now = clockMs;
    final t = turns[index];
    t.drawings = [
      for (var i = 0; i < t.drawings.length; i++)
        PlacedAnnotation(t.drawings[i].annotation, now + i * 90),
    ];
    notifyListeners();
  }

  /// Selects a drawing (from a text chip or a tap on the image). Selecting
  /// the selected one again clears the selection.
  void select(int turnIndex, String? id) {
    if (turnIndex != shownTurn) showTurn(turnIndex);
    _selectedId = (id == _selectedId) ? null : id;
    notifyListeners();
  }

  /// Asks a question about the image; previous finished turns are sent as
  /// conversation history.
  void ask(String question, AppSettings settings) {
    final q = question.trim();
    if (q.isEmpty || isStreaming) return;

    final history = [
      for (final t in turns)
        if (t.error == null && t.rawReply.isNotEmpty)
          HistoryTurn(question: t.question, reply: t.rawReply),
    ];
    final turn = ChatTurn(q)..chosenModel = settings.model;
    turns.add(turn);
    _shownTurn = null;
    _selectedId = null;
    notifyListeners();

    final parser = NdjsonReplyParser();

    void apply(List<ProtocolEvent> events) {
      if (events.isEmpty) return;
      for (final e in events) {
        switch (e) {
          case TextEvent(:final text):
            turn._answer.write(text);
          case AnnotationEvent(:final annotation):
            // A repeated id replaces the earlier drawing.
            turn.drawings = [
              for (final d in turn.drawings)
                if (d.annotation.id != annotation.id) d,
              PlacedAnnotation(annotation, clockMs),
            ];
          case ClearEvent():
            turn.drawings = const [];
            if (_selectedId != null) _selectedId = null;
        }
      }
      notifyListeners();
    }

    void finish({String? error}) {
      _sub = null;
      if (error == null) apply(parser.close());
      turn.rawReply = parser.rawText;
      turn.streaming = false;
      turn.error = error;
      if (error == null && turn.answer.trim().isEmpty && turn.drawings.isEmpty) {
        turn.error = 'Gemini returned an empty answer.';
      }
      notifyListeners();
    }

    _sub = streamWithFallback(
      models: modelChain(settings.model, SettingsStore.fallbackModels),
      clientFor: (model) => GeminiClient(apiKey: settings.apiKey, model: model),
      image: uploadBytes,
      mimeType: uploadMime,
      history: history,
      question: q,
    ).listen(
          (event) {
            switch (event) {
              case ModelAttempt(:final model, :final fallback):
                turn.model = model;
                turn.fellBack = fallback;
                notifyListeners();
              case ReplyText(:final text):
                apply(parser.add(text));
            }
          },
          onError: (Object e) {
            _sub?.cancel();
            finish(error: e.toString());
          },
          onDone: finish,
          cancelOnError: true,
        );
  }

  /// Stops the current answer, keeping what has arrived so far.
  void cancel() {
    final sub = _sub;
    if (sub == null) return;
    _sub = null;
    unawaited(sub.cancel());
    final turn = turns.last;
    turn.streaming = false;
    if (turn.answer.isEmpty && turn.drawings.isEmpty) turn.error = 'Stopped.';
    notifyListeners();
  }

  @override
  void dispose() {
    _sub?.cancel();
    image.dispose();
    super.dispose();
  }
}
