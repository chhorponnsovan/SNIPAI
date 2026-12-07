import 'dart:ui';

import 'package:flutter_test/flutter_test.dart';
import 'package:snipai/geometry/coord_mapper.dart';
import 'package:snipai/protocol/annotation.dart';

void main() {
  group('CoordMapper', () {
    const m = CoordMapper(Size(1080, 2400));

    test('points use [y, x] order and px = x/1000*w, py = y/1000*h', () {
      expect(m.point(const NormPoint(0, 0)), Offset.zero);
      expect(m.point(const NormPoint(1000, 1000)), const Offset(1080, 2400));
      // y = 250 → 600 px down, x = 500 → 540 px across.
      expect(m.point(const NormPoint(250, 500)), const Offset(540, 600));
    });

    test('boxes are [ymin, xmin, ymax, xmax]', () {
      final r = m.rect(const NormBox(100, 200, 300, 400));
      expect(r.left, closeTo(216, 1e-9));
      expect(r.top, closeTo(240, 1e-9));
      expect(r.right, closeTo(432, 1e-9));
      expect(r.bottom, closeTo(720, 1e-9));
    });

    test('out-of-range values are clamped to the image', () {
      expect(m.point(const NormPoint(-50, 1200)), const Offset(1080, 0));
    });

    test('toNorm is the inverse of point', () {
      const p = NormPoint(321, 654);
      final back = m.toNorm(m.point(p));
      expect(back.y, closeTo(p.y, 1e-9));
      expect(back.x, closeTo(p.x, 1e-9));
    });

    test('same normalized point maps proportionally at any display size', () {
      // The on-screen rect and the full-resolution export must agree.
      const p = NormPoint(400, 300);
      final screen = const CoordMapper(Size(360, 800)).point(p);
      final full = const CoordMapper(Size(1080, 2400)).point(p);
      expect(full.dx / screen.dx, closeTo(3, 1e-9));
      expect(full.dy / screen.dy, closeTo(3, 1e-9));
    });

    test('zero size maps everything to the origin without NaN', () {
      const z = CoordMapper(Size.zero);
      expect(z.point(const NormPoint(500, 500)), Offset.zero);
      expect(z.toNorm(const Offset(10, 10)), const NormPoint(0, 0));
    });
  });

  group('containRect', () {
    test('tall image in a wide viewport is pillarboxed and centered', () {
      final r = containRect(const Size(1080, 2400), const Size(800, 600));
      expect(r.height, closeTo(600, 1e-9));
      expect(r.width, closeTo(270, 1e-9));
      expect(r.left, closeTo(265, 1e-9));
      expect(r.top, 0);
    });

    test('wide image in a tall viewport is letterboxed', () {
      final r = containRect(const Size(2000, 1000), const Size(400, 800));
      expect(r, const Rect.fromLTWH(0, 300, 400, 200));
    });

    test('keeps the aspect ratio', () {
      final r = containRect(const Size(1170, 2532), const Size(412, 700));
      expect(r.width / r.height, closeTo(1170 / 2532, 1e-9));
    });

    test('empty input gives Rect.zero', () {
      expect(containRect(Size.zero, const Size(100, 100)), Rect.zero);
    });
  });

  group('hitTestAnnotation', () {
    const m = CoordMapper(Size(1000, 1000));

    test('box hits inside and within slop, misses far away', () {
      const a = Annotation.box('a', NormBox(100, 100, 200, 200));
      expect(hitTestAnnotation(a, const Offset(150, 150), m), isTrue);
      expect(hitTestAnnotation(a, const Offset(210, 150), m, slop: 16), isTrue);
      expect(hitTestAnnotation(a, const Offset(400, 400), m), isFalse);
    });

    test('arrow hits near the shaft', () {
      const a = Annotation.arrow('a', NormPoint(0, 0), NormPoint(0, 1000));
      expect(hitTestAnnotation(a, const Offset(500, 10), m), isTrue);
      expect(hitTestAnnotation(a, const Offset(500, 60), m), isFalse);
    });

    test('step hits near its point', () {
      const a = Annotation.step('s', NormPoint(500, 500), 1);
      expect(hitTestAnnotation(a, const Offset(510, 505), m), isTrue);
      expect(hitTestAnnotation(a, const Offset(600, 600), m), isFalse);
    });
  });

  test('distanceToSegment', () {
    expect(distanceToSegment(const Offset(5, 5), Offset.zero, const Offset(10, 0)), 5);
    expect(distanceToSegment(const Offset(-3, 4), Offset.zero, const Offset(10, 0)), 5);
    expect(distanceToSegment(const Offset(3, 4), Offset.zero, Offset.zero), 5);
  });
}
