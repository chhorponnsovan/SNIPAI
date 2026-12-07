import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../protocol/system_prompt.dart';
import 'sse_decoder.dart';

/// A finished exchange, resent on follow-ups (docs/ai-protocol.md,
/// "Follow-ups: resend the whole conversation").
class HistoryTurn {
  const HistoryTurn({required this.question, required this.reply});
  final String question;

  /// The model's raw NDJSON reply text, exactly as received. Only the text
  /// is kept, never the raw parts, so model-specific fields such as
  /// `thoughtSignature` are never replayed. The conversation can switch
  /// models between turns (fallback), and another model would reject them.
  final String reply;
}

class GeminiException implements Exception {
  GeminiException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}

/// Minimal Gemini REST client: streams `streamGenerateContent?alt=sse`.
class GeminiClient {
  GeminiClient({
    required this.apiKey,
    required this.model,
    http.Client Function()? clientFactory,
    this.baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
  }) : _clientFactory = clientFactory ?? http.Client.new;

  final String apiKey;
  final String model;
  final String baseUrl;
  final http.Client Function() _clientFactory;

  Map<String, String> get _headers => {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      };

  /// Builds the request body: the image goes in the first user turn, followed
  /// by its question; earlier turns are replayed; the new question is last.
  static Map<String, dynamic> buildRequestBody({
    required Uint8List image,
    required String mimeType,
    required List<HistoryTurn> history,
    required String question,
  }) {
    final imagePart = {
      'inline_data': {'mime_type': mimeType, 'data': base64Encode(image)},
    };
    final contents = <Map<String, dynamic>>[];
    final questions = [...history.map((h) => h.question), question];
    for (var i = 0; i < questions.length; i++) {
      contents.add({
        'role': 'user',
        'parts': [
          if (i == 0) imagePart,
          {'text': questions[i]},
        ],
      });
      if (i < history.length) {
        contents.add({
          'role': 'model',
          'parts': [
            {'text': history[i].reply},
          ],
        });
      }
    }
    return {
      'system_instruction': {
        'parts': [
          {'text': snipAiSystemPrompt},
        ],
      },
      'contents': contents,
    };
  }

  /// Streams the visible answer text as it arrives. Cancelling the
  /// subscription aborts the HTTP request.
  Stream<String> streamReply({
    required Uint8List image,
    required String mimeType,
    required List<HistoryTurn> history,
    required String question,
  }) async* {
    final client = _clientFactory();
    try {
      final uri = Uri.parse(
          '$baseUrl/models/${Uri.encodeComponent(model)}:streamGenerateContent?alt=sse');
      final request = http.Request('POST', uri)
        ..headers.addAll(_headers)
        ..body = jsonEncode(buildRequestBody(
            image: image, mimeType: mimeType, history: history, question: question));

      final http.StreamedResponse response;
      try {
        response = await client.send(request);
      } catch (e) {
        throw GeminiException('Network error: $e');
      }
      if (response.statusCode != 200) {
        final body = await response.stream.bytesToString();
        throw GeminiException(_errorMessage(response.statusCode, body),
            statusCode: response.statusCode);
      }

      final sse = SseDecoder();
      var gotText = false;
      String? lastFinish;
      Iterable<String> handle(Iterable<String> payloads) sync* {
        for (final payload in payloads) {
          final chunk = GeminiChunk.fromPayload(payload);
          if (chunk.error != null) throw GeminiException(chunk.error!);
          if (chunk.blockReason != null) {
            throw GeminiException('Gemini blocked this request (${chunk.blockReason}).');
          }
          if (chunk.finishReason != null) lastFinish = chunk.finishReason;
          if (chunk.text.isNotEmpty) {
            gotText = true;
            yield chunk.text;
          }
        }
      }

      await for (final text in response.stream.transform(utf8.decoder)) {
        yield* Stream.fromIterable(handle(sse.add(text)));
      }
      yield* Stream.fromIterable(handle(sse.close()));

      if (!gotText && lastFinish != null && lastFinish != 'STOP') {
        throw GeminiException('Gemini stopped without an answer ($lastFinish).');
      }
    } finally {
      client.close();
    }
  }

  /// Checks that the key works and the model exists. Returns null on
  /// success, or a human-readable error.
  Future<String?> testKey() async {
    final client = _clientFactory();
    try {
      final uri = Uri.parse('$baseUrl/models/${Uri.encodeComponent(model)}');
      final res = await client.get(uri, headers: _headers).timeout(const Duration(seconds: 20));
      if (res.statusCode == 200) return null;
      return _errorMessage(res.statusCode, res.body);
    } on TimeoutException {
      return 'Timed out reaching Gemini.';
    } catch (e) {
      return 'Network error: $e';
    } finally {
      client.close();
    }
  }

  static String _errorMessage(int status, String body) {
    String? apiMessage;
    try {
      final json = jsonDecode(body);
      if (json is Map && json['error'] is Map) {
        apiMessage = (json['error'] as Map)['message'] as String?;
      } else if (json is List && json.isNotEmpty && json.first is Map) {
        final e = (json.first as Map)['error'];
        if (e is Map) apiMessage = e['message'] as String?;
      }
    } catch (_) {}
    final hint = switch (status) {
      400 when (apiMessage ?? '').contains('API key') => 'The API key is not valid.',
      401 || 403 => 'The API key was rejected.',
      404 => 'Model not found. Check the model name in Settings.',
      429 => 'Rate limit or quota reached. Try again in a moment.',
      _ => 'Gemini error $status.',
    };
    return apiMessage == null ? hint : '$hint\n$apiMessage';
  }
}

/// What [streamWithFallback] emits: which model is answering, then text.
sealed class ReplyStreamEvent {
  const ReplyStreamEvent();
}

/// A model is about to be asked. [fallback] is true for every model after
/// the user's chosen one.
class ModelAttempt extends ReplyStreamEvent {
  const ModelAttempt(this.model, {required this.fallback});
  final String model;
  final bool fallback;

  @override
  String toString() => 'ModelAttempt($model, fallback: $fallback)';
}

class ReplyText extends ReplyStreamEvent {
  const ReplyText(this.text);
  final String text;

  @override
  String toString() => 'ReplyText($text)';
}

/// The chosen model followed by the fallbacks, without duplicates.
List<String> modelChain(String chosen, List<String> fallbacks) => [
      chosen,
      ...fallbacks.where((m) => m.isNotEmpty && m != chosen),
    ];

final _busyPattern = RegExp(r'high demand|overloaded|unavailable', caseSensitive: false);

/// Whether a failed request should be retried on the next model: overloaded
/// (503), rate-limited (429), server error (500) or unknown model (404), or
/// an error message saying the model is busy. Same rule as the desktop app.
bool shouldFallBack(Object error) {
  if (error is! GeminiException) return false;
  return const [404, 429, 500, 503].contains(error.statusCode) ||
      _busyPattern.hasMatch(error.message);
}

/// Streams a reply from the first model in [models] that answers.
///
/// If a model fails with a [shouldFallBack] error before any answer text has
/// streamed, the next model is tried. Once text has streamed, errors are
/// rethrown (switching models mid-answer would mix two replies).
Stream<ReplyStreamEvent> streamWithFallback({
  required List<String> models,
  required GeminiClient Function(String model) clientFor,
  required Uint8List image,
  required String mimeType,
  required List<HistoryTurn> history,
  required String question,
}) async* {
  if (models.isEmpty) throw ArgumentError('no models');
  for (var i = 0; i < models.length; i++) {
    final model = models[i];
    yield ModelAttempt(model, fallback: i > 0);
    var streamed = false;
    try {
      await for (final text in clientFor(model).streamReply(
          image: image, mimeType: mimeType, history: history, question: question)) {
        streamed = true;
        yield ReplyText(text);
      }
      return;
    } catch (e) {
      if (streamed || i == models.length - 1 || !shouldFallBack(e)) rethrow;
    }
  }
}

/// Guesses the image MIME type from its first bytes.
String sniffImageMime(Uint8List bytes) {
  bool starts(List<int> sig, [int offset = 0]) {
    if (bytes.length < offset + sig.length) return false;
    for (var i = 0; i < sig.length; i++) {
      if (bytes[offset + i] != sig[i]) return false;
    }
    return true;
  }

  if (starts([0x89, 0x50, 0x4E, 0x47])) return 'image/png';
  if (starts([0xFF, 0xD8, 0xFF])) return 'image/jpeg';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  if (starts([0x66, 0x74, 0x79, 0x70], 4)) return 'image/heic';
  return 'image/png';
}
