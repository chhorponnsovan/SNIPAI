import 'dart:convert';

import 'annotation.dart';

/// Incremental parser for the SnipAI NDJSON reply format
/// (docs/ai-protocol.md, "Reply format").
///
/// Feed it text chunks exactly as they arrive from the model, in any split.
/// Each complete line is parsed as soon as its `\n` arrives, so drawings can
/// be shown while the rest of the answer is still streaming. Call [close]
/// once the stream ends to parse the final unterminated line and apply the
/// "no valid lines → raw text" fallback.
///
/// Robustness rules from the spec:
/// * lines that fail to parse, have an unknown `t`, or are missing fields
///   are ignored;
/// * code fences (```` ``` ```` / ```` ```json ````) are stripped;
/// * if the whole reply has no valid line, the raw text becomes the answer.
class NdjsonReplyParser {
  final StringBuffer _pending = StringBuffer();
  final StringBuffer _raw = StringBuffer();
  int _validLines = 0;
  bool _closed = false;

  /// Number of lines that produced an event so far.
  int get validLines => _validLines;

  /// Everything fed so far, verbatim. This is what goes back to Gemini as
  /// the model turn on follow-ups.
  String get rawText => _raw.toString();

  /// Adds a chunk and returns the events for every line it completed.
  List<ProtocolEvent> add(String chunk) {
    if (_closed) throw StateError('parser is closed');
    if (chunk.isEmpty) return const [];
    _raw.write(chunk);
    _pending.write(chunk);

    final buffered = _pending.toString();
    final lastNewline = buffered.lastIndexOf('\n');
    if (lastNewline < 0) return const [];

    final complete = buffered.substring(0, lastNewline);
    _pending
      ..clear()
      ..write(buffered.substring(lastNewline + 1));

    final events = <ProtocolEvent>[];
    for (final line in complete.split('\n')) {
      final event = parseLine(line);
      if (event != null) {
        _validLines++;
        events.add(event);
      }
    }
    return events;
  }

  /// Ends the stream. Parses whatever is left in the buffer, and if the
  /// reply never contained a valid line, returns the raw text as a single
  /// [TextEvent] (with code fences removed).
  List<ProtocolEvent> close() {
    if (_closed) return const [];
    _closed = true;
    final events = <ProtocolEvent>[];
    final rest = _pending.toString();
    _pending.clear();
    final last = parseLine(rest);
    if (last != null) {
      _validLines++;
      events.add(last);
    }
    if (_validLines == 0) {
      final fallback = stripCodeFences(_raw.toString()).trim();
      if (fallback.isNotEmpty) events.add(TextEvent(fallback));
    }
    return events;
  }

  /// Parses one line. Returns null for blank, fence, malformed or
  /// incomplete lines.
  static ProtocolEvent? parseLine(String rawLine) {
    var line = rawLine.trim();
    if (line.isEmpty) return null;

    // A fence line on its own (``` or ```json), or a fence glued to the
    // start of the first object (```json{"t":...}).
    if (line.startsWith('```')) {
      final brace = line.indexOf('{');
      if (brace < 0) return null;
      line = line.substring(brace);
    }
    // A fence glued to the end of the last object.
    if (line.endsWith('```')) {
      line = line.substring(0, line.length - 3).trimRight();
    }
    // Some models prefix NDJSON lines with list markers or "data:"; we only
    // accept lines that are a JSON object.
    if (!line.startsWith('{') || !line.endsWith('}')) return null;

    final Object? decoded;
    try {
      decoded = jsonDecode(line);
    } on FormatException {
      return null;
    }
    if (decoded is! Map<String, dynamic>) return null;
    return eventFromJson(decoded);
  }

  /// Converts one decoded protocol object into an event, or null when it
  /// has an unknown type or is missing required fields.
  static ProtocolEvent? eventFromJson(Map<String, dynamic> m) {
    final t = m['t'];
    if (t is! String) return null;
    switch (t) {
      case 'text':
        final v = m['v'];
        return v is String ? TextEvent(v) : null;
      case 'clear':
        return const ClearEvent();
    }

    final id = _id(m['id']);
    if (id == null) return null;
    final color = parseAnnColor(m['color']);
    final label = _optString(m['label']);

    Annotation? a;
    switch (t) {
      case 'box':
        final b = _box(m['b']);
        if (b != null) a = Annotation.box(id, b, label: label, color: color);
      case 'circle':
        final b = _box(m['b']);
        if (b != null) a = Annotation.circle(id, b, label: label, color: color);
      case 'highlight':
        final b = _box(m['b']);
        if (b != null) a = Annotation.highlight(id, b, color: color);
      case 'arrow':
        final from = _point(m['from']);
        final to = _point(m['to']);
        if (from != null && to != null) {
          a = Annotation.arrow(id, from, to, label: label, color: color);
        }
      case 'label':
        final at = _point(m['at']);
        final v = _optString(m['v']);
        if (at != null && v != null) a = Annotation.label(id, at, v, color: color);
      case 'step':
        final at = _point(m['at']);
        final n = m['n'];
        if (at != null && n is num && n.isFinite) {
          a = Annotation.step(id, at, n.round(), color: color);
        }
    }
    return a == null ? null : AnnotationEvent(a);
  }

  /// Removes Markdown code fence lines from [text].
  static String stripCodeFences(String text) => text
      .split('\n')
      .where((l) => !l.trim().startsWith('```'))
      .join('\n');

  static String? _id(Object? v) {
    if (v is String && v.trim().isNotEmpty) return v.trim();
    if (v is int) return v.toString();
    return null;
  }

  static String? _optString(Object? v) =>
      v is String && v.trim().isNotEmpty ? v : null;

  static double? _coord(Object? v) {
    if (v is! num || !v.isFinite) return null;
    return v.toDouble().clamp(0.0, 1000.0);
  }

  static NormPoint? _point(Object? v) {
    if (v is! List || v.length != 2) return null;
    final y = _coord(v[0]);
    final x = _coord(v[1]);
    if (y == null || x == null) return null;
    return NormPoint(y, x);
  }

  static NormBox? _box(Object? v) {
    if (v is! List || v.length != 4) return null;
    final c = v.map(_coord).toList();
    if (c.any((e) => e == null)) return null;
    final y0 = c[0]!, x0 = c[1]!, y1 = c[2]!, x1 = c[3]!;
    // Models occasionally swap min/max; normalize instead of dropping.
    return NormBox(
      y0 < y1 ? y0 : y1,
      x0 < x1 ? x0 : x1,
      y0 < y1 ? y1 : y0,
      x0 < x1 ? x1 : x0,
    );
  }
}
