import 'package:material_ui/material_ui.dart';

import '../protocol/annotation.dart';
import 'theme.dart';

/// Renders answer text: a small Markdown subset (headings, bullets,
/// numbered lists, **bold**, *italic*, `code`, fenced code blocks) plus
/// `[[id]]` references, which become tappable chips linked to drawings.
class AnswerText extends StatelessWidget {
  const AnswerText({
    super.key,
    required this.text,
    required this.lookup,
    required this.onChipTap,
    this.selectedId,
    this.streaming = false,
  });

  final String text;
  final Annotation? Function(String id) lookup;
  final void Function(String id) onChipTap;
  final String? selectedId;
  final bool streaming;

  static final _inline = RegExp(r'\[\[([^\]\s]+)\]\]|\*\*(.+?)\*\*|`([^`]+)`|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])');

  @override
  Widget build(BuildContext context) {
    var source = text;
    if (streaming) {
      // Hide a chip reference that is still arriving ("... [[a").
      final open = source.lastIndexOf('[[');
      if (open >= 0 && !source.substring(open).contains(']]')) {
        source = source.substring(0, open);
      }
    }
    final theme = Theme.of(context);
    final base = theme.textTheme.bodyLarge!.copyWith(height: 1.45);
    final blocks = <Widget>[];
    final lines = source.split('\n');
    var i = 0;
    while (i < lines.length) {
      final line = lines[i];
      final trimmed = line.trimLeft();
      if (trimmed.startsWith('```')) {
        final code = <String>[];
        i++;
        while (i < lines.length && !lines[i].trimLeft().startsWith('```')) {
          code.add(lines[i]);
          i++;
        }
        i++; // closing fence
        blocks.add(Container(
          width: double.infinity,
          margin: const EdgeInsets.symmetric(vertical: 6),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: theme.colorScheme.surfaceContainerHighest,
            borderRadius: BorderRadius.circular(8),
          ),
          child: SelectableText(code.join('\n'),
              style: base.copyWith(fontFamily: 'monospace', fontSize: 13.5, height: 1.35)),
        ));
        continue;
      }
      i++;
      if (trimmed.isEmpty) {
        blocks.add(const SizedBox(height: 6));
        continue;
      }
      final heading = RegExp(r'^(#{1,6})\s+(.*)$').firstMatch(trimmed);
      final bullet = RegExp(r'^[-*•]\s+(.*)$').firstMatch(trimmed);
      final numbered = RegExp(r'^(\d+)[.)]\s+(.*)$').firstMatch(trimmed);
      if (heading != null) {
        blocks.add(Padding(
          padding: const EdgeInsets.only(top: 6, bottom: 2),
          child: _rich(context, heading.group(2)!, theme.textTheme.titleMedium!),
        ));
      } else if (bullet != null || numbered != null) {
        final marker = bullet != null ? '•' : '${numbered!.group(1)}.';
        final body = bullet != null ? bullet.group(1)! : numbered!.group(2)!;
        blocks.add(Padding(
          padding: const EdgeInsets.only(left: 4, top: 1, bottom: 1),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            SizedBox(width: 22, child: Text(marker, style: base)),
            Expanded(child: _rich(context, body, base)),
          ]),
        ));
      } else {
        blocks.add(_rich(context, line, base));
      }
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: blocks);
  }

  Widget _rich(BuildContext context, String s, TextStyle style) {
    final spans = <InlineSpan>[];
    var last = 0;
    for (final m in _inline.allMatches(s)) {
      if (m.start > last) spans.add(TextSpan(text: s.substring(last, m.start)));
      if (m.group(1) != null) {
        spans.add(WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: _RefChip(
            id: m.group(1)!,
            annotation: lookup(m.group(1)!),
            selected: m.group(1) == selectedId,
            onTap: () => onChipTap(m.group(1)!),
          ),
        ));
      } else if (m.group(2) != null) {
        spans.add(TextSpan(text: m.group(2), style: const TextStyle(fontWeight: FontWeight.w700)));
      } else if (m.group(3) != null) {
        spans.add(TextSpan(
          text: m.group(3),
          style: TextStyle(
            fontFamily: 'monospace',
            backgroundColor: Theme.of(context).colorScheme.surfaceContainerHighest,
          ),
        ));
      } else if (m.group(4) != null) {
        spans.add(TextSpan(text: m.group(4), style: const TextStyle(fontStyle: FontStyle.italic)));
      }
      last = m.end;
    }
    if (last < s.length) spans.add(TextSpan(text: s.substring(last)));
    return Text.rich(TextSpan(style: style, children: spans));
  }
}

class _RefChip extends StatelessWidget {
  const _RefChip({
    required this.id,
    required this.annotation,
    required this.selected,
    required this.onTap,
  });

  final String id;
  final Annotation? annotation;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final a = annotation;
    final color = a == null ? Theme.of(context).colorScheme.outline : annColor(a.color);
    final label = switch (a) {
      null => id,
      Annotation(kind: AnnKind.step, :final number) => '$number',
      Annotation(:final label?) => label,
      _ => switch (a.kind) {
          AnnKind.box => 'box',
          AnnKind.circle => 'circle',
          AnnKind.highlight => 'highlight',
          AnnKind.arrow => 'arrow',
          _ => id,
        },
    };
    final icon = switch (a?.kind) {
      AnnKind.box => Icons.crop_square_rounded,
      AnnKind.circle => Icons.circle_outlined,
      AnnKind.highlight => Icons.format_color_fill_rounded,
      AnnKind.arrow => Icons.north_east_rounded,
      AnnKind.label => Icons.label_outline_rounded,
      AnnKind.step => Icons.pin_outlined,
      null => Icons.link_rounded,
    };
    final fg = selected ? onColor(color) : color;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 2),
      child: Material(
        color: selected ? color : color.withValues(alpha: 0.16),
        shape: StadiumBorder(side: BorderSide(color: color.withValues(alpha: 0.7))),
        child: InkWell(
          customBorder: const StadiumBorder(),
          onTap: a == null ? null : onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(icon, size: 13, color: fg),
              const SizedBox(width: 3),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 140),
                child: Text(label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: fg)),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}
