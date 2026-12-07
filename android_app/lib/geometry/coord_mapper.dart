import 'dart:math' as math;
import 'dart:ui';

import '../protocol/annotation.dart';

/// Maps the protocol's normalized 0–1000 [y, x] space onto a rectangle of
/// pixels (docs/ai-protocol.md, "Coordinates"):
///
///     px = x / 1000 * width,  py = y / 1000 * height
///
/// The drawings are painted in the image's own coordinate space, inside the
/// same transformed widget as the image, so pinch-zoom and pan move both
/// together and they stay aligned at any zoom level.
class CoordMapper {
  const CoordMapper(this.size);

  /// The size the image is painted at (display rect or full resolution).
  final Size size;

  static const double range = 1000;

  static double _c(double v) => v.clamp(0, range).toDouble();

  Offset point(NormPoint p) =>
      Offset(_c(p.x) / range * size.width, _c(p.y) / range * size.height);

  Rect rect(NormBox b) => Rect.fromLTRB(
        _c(b.xmin) / range * size.width,
        _c(b.ymin) / range * size.height,
        _c(b.xmax) / range * size.width,
        _c(b.ymax) / range * size.height,
      );

  /// Inverse of [point]: a pixel position back to normalized space.
  NormPoint toNorm(Offset px) => NormPoint(
        size.height == 0 ? 0 : _c(px.dy / size.height * range),
        size.width == 0 ? 0 : _c(px.dx / size.width * range),
      );
}

/// The rectangle an image of [image] size occupies when fitted inside
/// [viewport] with `BoxFit.contain`, centered.
Rect containRect(Size image, Size viewport) {
  if (image.isEmpty || viewport.isEmpty) return Rect.zero;
  final scale = math.min(viewport.width / image.width, viewport.height / image.height);
  final w = image.width * scale;
  final h = image.height * scale;
  return Rect.fromLTWH((viewport.width - w) / 2, (viewport.height - h) / 2, w, h);
}

/// Distance from [p] to the segment [a]–[b].
double distanceToSegment(Offset p, Offset a, Offset b) {
  final ab = b - a;
  final len2 = ab.dx * ab.dx + ab.dy * ab.dy;
  if (len2 == 0) return (p - a).distance;
  final t = (((p - a).dx * ab.dx + (p - a).dy * ab.dy) / len2).clamp(0.0, 1.0);
  return (p - (a + ab * t)).distance;
}

/// Whether a tap at [p] (in the same pixel space as [mapper]) hits [a].
/// [slop] is the touch tolerance in pixels.
bool hitTestAnnotation(Annotation a, Offset p, CoordMapper mapper, {double slop = 16}) {
  switch (a.kind) {
    case AnnKind.box:
    case AnnKind.circle:
    case AnnKind.highlight:
      return mapper.rect(a.box!).inflate(slop).contains(p);
    case AnnKind.arrow:
      return distanceToSegment(p, mapper.point(a.from!), mapper.point(a.to!)) <= slop;
    case AnnKind.label:
    case AnnKind.step:
      return (mapper.point(a.at!) - p).distance <= slop * 2;
  }
}
