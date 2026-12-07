import 'package:material_ui/material_ui.dart';

import '../protocol/annotation.dart';

/// The desktop app's accent color.
const Color snipAccent = Color(0xFF4A5CFF);

/// Drawing colors. They're vivid so they read on both light and dark
/// screenshots; every stroke also gets a dark halo (see the painter).
Color annColor(AnnColor c) => switch (c) {
      AnnColor.red => const Color(0xFFFF4D5E),
      AnnColor.yellow => const Color(0xFFFFC83D),
      AnnColor.green => const Color(0xFF2FD487),
      AnnColor.blue => const Color(0xFF3BB2FF),
      AnnColor.purple => const Color(0xFFB07CFF),
      AnnColor.accent => const Color(0xFF6273FF),
    };

/// Readable text color on top of [background].
Color onColor(Color background) =>
    background.computeLuminance() > 0.45 ? const Color(0xFF111111) : Colors.white;

ThemeData buildTheme(Brightness brightness) {
  final scheme = ColorScheme.fromSeed(
    seedColor: snipAccent,
    brightness: brightness,
    primary: brightness == Brightness.dark ? const Color(0xFF8E9BFF) : snipAccent,
  );
  return ThemeData(
    colorScheme: scheme,
    useMaterial3: true,
    visualDensity: VisualDensity.standard,
    snackBarTheme: const SnackBarThemeData(behavior: SnackBarBehavior.floating),
    chipTheme: ChipThemeData(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
    ),
  );
}
