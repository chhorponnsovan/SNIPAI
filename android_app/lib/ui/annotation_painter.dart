import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import '../geometry/coord_mapper.dart';
import '../protocol/annotation.dart';
import 'theme.dart';

/// An annotation plus the moment (ms on the session clock) it arrived, which
/// drives its entry animation.
class PlacedAnnotation {
  PlacedAnnotation(this.annotation, this.arrivedMs);
  final Annotation annotation;
  final double arrivedMs;
}

/// How long each drawing takes to animate in.
const double kDrawMs = 550;

/// Paints the screenshot and its drawings into the painter's size.
///
/// Because the image and the drawings are painted by the same painter in the
/// same coordinate space, they stay aligned under any zoom/pan transform.
class AnnotationPainter extends CustomPainter {
  AnnotationPainter({
    required this.image,
    required this.items,
    required this.clockMs,
    required this.zoom,
    this.selectedId,
    this.unit = 1,
  }) : super(repaint: Listenable.merge([clockMs, zoom]));

  final ui.Image image;
  final List<PlacedAnnotation> items;
  final ValueListenable<double> clockMs;

  /// Current zoom factor; strokes and labels are divided by it so they stay
  /// a constant on-screen size while the image is magnified.
  final ValueListenable<double> zoom;
  final String? selectedId;

  /// Scale for stroke widths and text (1 on screen; larger when exporting at
  /// full resolution).
  final double unit;

  @override
  void paint(Canvas canvas, Size size) {
    final dst = Offset.zero & size;
    canvas.drawImageRect(
      image,
      Rect.fromLTWH(0, 0, image.width.toDouble(), image.height.toDouble()),
      dst,
      Paint()..filterQuality = FilterQuality.medium,
    );
    canvas.save();
    canvas.clipRect(dst);
    final mapper = CoordMapper(size);
    final s = unit / zoom.value.clamp(1.0, 20.0);
    final now = clockMs.value;
    for (final item in items) {
      final t = ((now - item.arrivedMs) / kDrawMs).clamp(0.0, 1.0);
      final a = item.annotation;
      final selected = a.id == selectedId;
      final dimmed = selectedId != null && !selected;
      _paintOne(canvas, mapper, a, t, s, selected: selected, dimmed: dimmed);
    }
    canvas.restore();
  }

  void _paintOne(Canvas canvas, CoordMapper m, Annotation a, double t, double s,
      {required bool selected, required bool dimmed}) {
    if (t <= 0) return;
    final base = annColor(a.color);
    final color = dimmed ? base.withValues(alpha: 0.35) : base;
    final stroke = (selected ? 4.0 : 3.0) * s;
    final trace = Curves.easeOutCubic.transform(t);
    final labelT = ((t - 0.55) / 0.45).clamp(0.0, 1.0);

    switch (a.kind) {
      case AnnKind.box:
      case AnnKind.circle:
        final r = m.rect(a.box!);
        final path = Path();
        if (a.kind == AnnKind.box) {
          path.addRRect(RRect.fromRectAndRadius(r, Radius.circular(4 * s)));
        } else {
          // Ellipse inscribed in b, padded a little so it doesn't cut the content.
          path.addOval(r.inflate(3 * s));
        }
        final partial = _trace(path, trace);
        if (selected) _glow(canvas, partial, base, stroke);
        _halo(canvas, partial, stroke, dimmed);
        canvas.drawPath(partial, _stroke(color, stroke));
        if (a.label != null && labelT > 0) {
          final pillAnchor = r.top - 6 * s > 18 * s
              ? Offset(r.left, r.top - 4 * s) // above the box
              : Offset(r.left, r.bottom + 4 * s); // no room above: below it
          _pill(canvas, a.label!, base, pillAnchor, s, labelT, dimmed,
              align: r.top - 6 * s > 18 * s ? _PillAlign.bottomLeft : _PillAlign.topLeft);
        }
      case AnnKind.highlight:
        final r = m.rect(a.box!);
        final grown = Rect.fromLTWH(r.left, r.top, r.width * trace, r.height);
        final fill = Paint()..color = base.withValues(alpha: dimmed ? 0.12 : (selected ? 0.45 : 0.32));
        canvas.drawRRect(RRect.fromRectAndRadius(grown, Radius.circular(3 * s)), fill);
        if (selected) {
          canvas.drawRRect(RRect.fromRectAndRadius(r, Radius.circular(3 * s)),
              _stroke(base, 2 * s));
        }
      case AnnKind.arrow:
        final from = m.point(a.from!);
        final to = m.point(a.to!);
        final tip = Offset.lerp(from, to, trace)!;
        final path = Path()
          ..moveTo(from.dx, from.dy)
          ..lineTo(tip.dx, tip.dy);
        final headLen = 14 * s;
        final dir = to - from;
        if (dir.distance > 1 && trace > 0.15) {
          final ang = math.atan2(dir.dy, dir.dx);
          final h = headLen * math.min(1, trace * 1.4);
          path
            ..moveTo(tip.dx - h * math.cos(ang - 0.45), tip.dy - h * math.sin(ang - 0.45))
            ..lineTo(tip.dx, tip.dy)
            ..lineTo(tip.dx - h * math.cos(ang + 0.45), tip.dy - h * math.sin(ang + 0.45));
        }
        if (selected) _glow(canvas, path, base, stroke);
        _halo(canvas, path, stroke, dimmed);
        canvas.drawPath(path, _stroke(color, stroke));
        if (a.label != null && labelT > 0) {
          // Label sits at the tail, on the side away from the target.
          final align = dir.dy >= 0 ? _PillAlign.bottomCenter : _PillAlign.topCenter;
          _pill(canvas, a.label!, base, from, s, labelT, dimmed, align: align);
        }
      case AnnKind.label:
        _pill(canvas, a.label!, base, m.point(a.at!), s, trace, dimmed,
            align: _PillAlign.center, emphasized: selected);
      case AnnKind.step:
        final c = m.point(a.at!);
        final pop = Curves.easeOutBack.transform(t);
        final radius = 12 * s * pop;
        if (radius <= 0) return;
        if (selected) {
          canvas.drawCircle(c, radius + 6 * s,
              Paint()
                ..color = base.withValues(alpha: 0.5)
                ..maskFilter = MaskFilter.blur(BlurStyle.normal, 6 * s));
        }
        canvas.drawCircle(c, radius + 2 * s,
            Paint()..color = Colors.black.withValues(alpha: dimmed ? 0.15 : 0.4));
        canvas.drawCircle(c, radius, Paint()..color = color);
        canvas.drawCircle(c, radius, _stroke(Colors.white.withValues(alpha: dimmed ? 0.4 : 1), 1.6 * s));
        final tp = TextPainter(
          text: TextSpan(
            text: '${a.number}',
            style: TextStyle(
              color: onColor(base).withValues(alpha: dimmed ? 0.5 : 1),
              fontSize: 13 * s * pop,
              fontWeight: FontWeight.w800,
            ),
          ),
          textDirection: TextDirection.ltr,
        )..layout();
        tp.paint(canvas, c - Offset(tp.width / 2, tp.height / 2));
    }
  }

  Path _trace(Path path, double t) {
    if (t >= 1) return path;
    final out = Path();
    for (final metric in path.computeMetrics()) {
      out.addPath(metric.extractPath(0, metric.length * t), Offset.zero);
    }
    return out;
  }

  Paint _stroke(Color c, double w) => Paint()
    ..color = c
    ..style = PaintingStyle.stroke
    ..strokeWidth = w
    ..strokeCap = StrokeCap.round
    ..strokeJoin = StrokeJoin.round;

  void _halo(Canvas canvas, Path path, double stroke, bool dimmed) {
    canvas.drawPath(path, _stroke(Colors.black.withValues(alpha: dimmed ? 0.12 : 0.38), stroke + 2.5 * unit));
  }

  void _glow(Canvas canvas, Path path, Color c, double stroke) {
    canvas.drawPath(
      path,
      _stroke(c.withValues(alpha: 0.55), stroke * 3)
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, stroke * 1.5),
    );
  }

  void _pill(Canvas canvas, String text, Color bg, Offset anchor, double s, double t,
      bool dimmed, {required _PillAlign align, bool emphasized = false}) {
    final opacity = (dimmed ? 0.4 : 1.0) * t;
    final tp = TextPainter(
      text: TextSpan(
        text: text,
        style: TextStyle(
          color: onColor(bg).withValues(alpha: opacity),
          fontSize: 12.5 * s,
          fontWeight: FontWeight.w600,
          height: 1.2,
        ),
      ),
      textDirection: TextDirection.ltr,
      maxLines: 2,
      ellipsis: '…',
    )..layout(maxWidth: 220 * s);
    final padH = 7 * s, padV = 3.5 * s;
    final w = tp.width + padH * 2, h = tp.height + padV * 2;
    final topLeft = switch (align) {
      _PillAlign.bottomLeft => Offset(anchor.dx, anchor.dy - h),
      _PillAlign.topLeft => anchor,
      _PillAlign.bottomCenter => Offset(anchor.dx - w / 2, anchor.dy - h - 4 * s),
      _PillAlign.topCenter => Offset(anchor.dx - w / 2, anchor.dy + 4 * s),
      _PillAlign.center => Offset(anchor.dx - w / 2, anchor.dy - h / 2),
    };
    final rise = (1 - t) * 6 * s;
    final r = RRect.fromRectAndRadius(
        (topLeft + Offset(0, rise)) & Size(w, h), Radius.circular(h / 2));
    if (emphasized) {
      canvas.drawRRect(r.inflate(3 * s),
          Paint()
            ..color = bg.withValues(alpha: 0.5 * opacity)
            ..maskFilter = MaskFilter.blur(BlurStyle.normal, 5 * s));
    }
    canvas.drawRRect(r.shift(Offset(0, 1.5 * s)),
        Paint()..color = Colors.black.withValues(alpha: 0.3 * opacity));
    canvas.drawRRect(r, Paint()..color = bg.withValues(alpha: opacity * 0.95));
    tp.paint(canvas, r.outerRect.topLeft + Offset(padH, padV));
  }

  @override
  bool shouldRepaint(AnnotationPainter old) =>
      old.image != image ||
      old.items != items ||
      old.selectedId != selectedId ||
      old.unit != unit ||
      old.clockMs != clockMs ||
      old.zoom != zoom;
}

enum _PillAlign { bottomLeft, topLeft, bottomCenter, topCenter, center }
