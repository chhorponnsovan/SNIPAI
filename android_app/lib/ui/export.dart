import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:material_ui/material_ui.dart';
import 'package:gal/gal.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../session/snip_session.dart';
import 'annotation_painter.dart';

/// Renders the screenshot with the shown drawings, fully animated in, at the
/// image's full resolution.
///
/// [displayWidth] is the width the image had on screen; strokes and labels
/// are scaled up by `imageWidth / displayWidth` so the export looks like the
/// screen.
Future<Uint8List> renderAnnotatedPng(SnipSession session, {double? displayWidth}) async {
  final image = session.image;
  final size = Size(image.width.toDouble(), image.height.toDouble());
  final unit = (displayWidth == null || displayWidth <= 0)
      ? image.width / 400
      : image.width / displayWidth;
  final painter = AnnotationPainter(
    image: image,
    items: session.shownDrawings,
    clockMs: ValueNotifier(double.maxFinite),
    zoom: ValueNotifier(1),
    unit: unit,
  );
  final recorder = ui.PictureRecorder();
  painter.paint(Canvas(recorder), size);
  final out = await recorder.endRecording().toImage(image.width, image.height);
  final data = await out.toByteData(format: ui.ImageByteFormat.png);
  out.dispose();
  return data!.buffer.asUint8List();
}

String _fileName() {
  final t = DateTime.now();
  String two(int v) => v.toString().padLeft(2, '0');
  return 'SnipAI_${t.year}${two(t.month)}${two(t.day)}_${two(t.hour)}${two(t.minute)}${two(t.second)}';
}

Future<void> shareAnnotated(SnipSession session, {double? displayWidth}) async {
  final bytes = await renderAnnotatedPng(session, displayWidth: displayWidth);
  final dir = await getTemporaryDirectory();
  final file = File('${dir.path}/${_fileName()}.png');
  await file.writeAsBytes(bytes, flush: true);
  await SharePlus.instance.share(ShareParams(
    files: [XFile(file.path, mimeType: 'image/png')],
  ));
}

/// Saves to the gallery (Pictures/SnipAI). Throws on failure.
Future<void> saveAnnotated(SnipSession session, {double? displayWidth}) async {
  final bytes = await renderAnnotatedPng(session, displayWidth: displayWidth);
  if (!await Gal.hasPermission(toAlbum: true)) {
    if (!await Gal.requestPermission(toAlbum: true)) {
      throw Exception('No permission to save to the gallery.');
    }
  }
  await Gal.putImageBytes(bytes, album: 'SnipAI', name: _fileName());
}
