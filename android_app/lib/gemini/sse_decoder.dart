import 'dart:convert';

/// Incremental decoder for Server-Sent Events as sent by Gemini's
/// `streamGenerateContent?alt=sse`.
///
/// Feed it decoded text chunks in any split; it returns the `data` payload
/// of every event that a chunk completed. Multiple `data:` lines in one event
/// are joined with `\n`, per the SSE spec. `\r\n` and `\r` line endings are
/// accepted.
class SseDecoder {
  final StringBuffer _line = StringBuffer();
  final List<String> _data = [];
  bool _lastWasCr = false;

  List<String> add(String chunk) {
    final out = <String>[];
    for (var i = 0; i < chunk.length; i++) {
      final c = chunk[i];
      if (c == '\n' && _lastWasCr) {
        // Second half of a \r\n pair; the \r already ended the line.
        _lastWasCr = false;
        continue;
      }
      _lastWasCr = c == '\r';
      if (c == '\n' || c == '\r') {
        _endLine(out);
      } else {
        _line.write(c);
      }
    }
    return out;
  }

  /// Flushes a final event that wasn't followed by a blank line.
  List<String> close() {
    final out = <String>[];
    if (_line.isNotEmpty) _endLine(out);
    if (_data.isNotEmpty) {
      out.add(_data.join('\n'));
      _data.clear();
    }
    return out;
  }

  void _endLine(List<String> out) {
    final line = _line.toString();
    _line.clear();
    if (line.isEmpty) {
      if (_data.isNotEmpty) {
        out.add(_data.join('\n'));
        _data.clear();
      }
      return;
    }
    if (line.startsWith(':')) return; // comment
    final colon = line.indexOf(':');
    final field = colon < 0 ? line : line.substring(0, colon);
    var value = colon < 0 ? '' : line.substring(colon + 1);
    if (value.startsWith(' ')) value = value.substring(1);
    if (field == 'data') _data.add(value);
  }
}

/// What one Gemini stream chunk carried.
class GeminiChunk {
  const GeminiChunk({this.text = '', this.finishReason, this.blockReason, this.error});

  /// Visible answer text in this chunk (thought parts are skipped).
  final String text;
  final String? finishReason;

  /// Set when the prompt was blocked by safety filters.
  final String? blockReason;

  /// Set when the payload was an API error object.
  final String? error;

  /// Parses one SSE `data` payload (a GenerateContentResponse JSON).
  factory GeminiChunk.fromPayload(String payload) {
    final Object? json;
    try {
      json = jsonDecode(payload);
    } on FormatException {
      return const GeminiChunk();
    }
    if (json is! Map<String, dynamic>) return const GeminiChunk();

    final err = json['error'];
    if (err is Map) {
      return GeminiChunk(error: '${err['message'] ?? err['status'] ?? 'Unknown error'}');
    }

    String? blockReason;
    final feedback = json['promptFeedback'];
    if (feedback is Map && feedback['blockReason'] is String) {
      blockReason = feedback['blockReason'] as String;
    }

    final buf = StringBuffer();
    String? finish;
    final candidates = json['candidates'];
    if (candidates is List && candidates.isNotEmpty && candidates.first is Map) {
      final cand = candidates.first as Map;
      if (cand['finishReason'] is String) finish = cand['finishReason'] as String;
      final content = cand['content'];
      final parts = content is Map ? content['parts'] : null;
      if (parts is List) {
        for (final p in parts) {
          if (p is Map && p['text'] is String && p['thought'] != true) {
            buf.write(p['text']);
          }
        }
      }
    }
    return GeminiChunk(text: buf.toString(), finishReason: finish, blockReason: blockReason);
  }
}
