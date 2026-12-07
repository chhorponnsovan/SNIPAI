/// Data types for the SnipAI reply protocol (see docs/ai-protocol.md).
///
/// Coordinates are kept in the protocol's normalized space: 0–1000, with
/// y and x stored as separate named fields so the [y, x] wire order can't be
/// mixed up once parsed.
library;

/// A point in normalized 0–1000 image space.
class NormPoint {
  const NormPoint(this.y, this.x);

  final double y;
  final double x;

  @override
  bool operator ==(Object other) =>
      other is NormPoint && other.y == y && other.x == x;

  @override
  int get hashCode => Object.hash(y, x);

  @override
  String toString() => 'NormPoint(y: $y, x: $x)';
}

/// A box in normalized 0–1000 image space. Always ordered so that
/// `ymin <= ymax` and `xmin <= xmax`.
class NormBox {
  const NormBox(this.ymin, this.xmin, this.ymax, this.xmax);

  final double ymin;
  final double xmin;
  final double ymax;
  final double xmax;

  @override
  bool operator ==(Object other) =>
      other is NormBox &&
      other.ymin == ymin &&
      other.xmin == xmin &&
      other.ymax == ymax &&
      other.xmax == xmax;

  @override
  int get hashCode => Object.hash(ymin, xmin, ymax, xmax);

  @override
  String toString() => 'NormBox($ymin, $xmin, $ymax, $xmax)';
}

/// The protocol's named colors. [accent] is the default when the model
/// doesn't give one.
enum AnnColor { red, yellow, green, blue, purple, accent }

AnnColor parseAnnColor(Object? value) {
  if (value is! String) return AnnColor.accent;
  switch (value.trim().toLowerCase()) {
    case 'red':
      return AnnColor.red;
    case 'yellow':
      return AnnColor.yellow;
    case 'green':
      return AnnColor.green;
    case 'blue':
      return AnnColor.blue;
    case 'purple':
      return AnnColor.purple;
    default:
      return AnnColor.accent;
  }
}

enum AnnKind { box, circle, highlight, arrow, label, step }

/// One drawing on the image.
class Annotation {
  const Annotation._({
    required this.kind,
    required this.id,
    required this.color,
    this.box,
    this.from,
    this.to,
    this.at,
    this.label,
    this.number,
  });

  const Annotation.box(String id, NormBox b, {String? label, AnnColor color = AnnColor.accent})
      : this._(kind: AnnKind.box, id: id, box: b, label: label, color: color);

  const Annotation.circle(String id, NormBox b, {String? label, AnnColor color = AnnColor.accent})
      : this._(kind: AnnKind.circle, id: id, box: b, label: label, color: color);

  const Annotation.highlight(String id, NormBox b, {AnnColor color = AnnColor.accent})
      : this._(kind: AnnKind.highlight, id: id, box: b, color: color);

  const Annotation.arrow(String id, NormPoint from, NormPoint to,
      {String? label, AnnColor color = AnnColor.accent})
      : this._(kind: AnnKind.arrow, id: id, from: from, to: to, label: label, color: color);

  const Annotation.label(String id, NormPoint at, String text, {AnnColor color = AnnColor.accent})
      : this._(kind: AnnKind.label, id: id, at: at, label: text, color: color);

  const Annotation.step(String id, NormPoint at, int n, {AnnColor color = AnnColor.accent})
      : this._(kind: AnnKind.step, id: id, at: at, number: n, color: color);

  final AnnKind kind;
  final String id;
  final AnnColor color;

  /// Set for box, circle and highlight.
  final NormBox? box;

  /// Set for arrow.
  final NormPoint? from;
  final NormPoint? to;

  /// Set for label and step.
  final NormPoint? at;

  /// The optional label for box/circle/arrow, or the text of a `label`.
  final String? label;

  /// The marker number of a `step`.
  final int? number;

  @override
  String toString() => 'Annotation(${kind.name} $id)';
}

/// One parsed item from the reply stream.
sealed class ProtocolEvent {
  const ProtocolEvent();
}

class TextEvent extends ProtocolEvent {
  const TextEvent(this.text);
  final String text;

  @override
  bool operator ==(Object other) => other is TextEvent && other.text == text;

  @override
  int get hashCode => text.hashCode;

  @override
  String toString() => 'TextEvent(${text.length > 40 ? '${text.substring(0, 40)}…' : text})';
}

class AnnotationEvent extends ProtocolEvent {
  const AnnotationEvent(this.annotation);
  final Annotation annotation;

  @override
  String toString() => 'AnnotationEvent($annotation)';
}

class ClearEvent extends ProtocolEvent {
  const ClearEvent();

  @override
  String toString() => 'ClearEvent';
}
