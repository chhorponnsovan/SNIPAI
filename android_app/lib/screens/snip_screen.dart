import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/scheduler.dart';
import 'package:material_ui/material_ui.dart';

import '../geometry/coord_mapper.dart';
import '../session/snip_session.dart';
import '../settings/settings_store.dart';
import '../ui/annotation_painter.dart';
import '../ui/answer_text.dart';
import '../ui/export.dart';
import 'settings_screen.dart';

/// Quick questions shown above the ask box: (chip label, question sent).
const List<(String, String)> kQuickQuestions = [
  ('Explain', 'Explain this.'),
  ("What's wrong here?", "What's wrong here?"),
  ('Translate', 'Translate the text in this screenshot into English.'),
  ('Solve', 'Solve this, step by step.'),
];

/// The main screen: the snip with its drawings, the answer sheet and the
/// ask bar.
class SnipScreen extends StatefulWidget {
  const SnipScreen({super.key, required this.bytes, required this.store});

  final Uint8List bytes;
  final SettingsStore store;

  @override
  State<SnipScreen> createState() => _SnipScreenState();
}

class _SnipScreenState extends State<SnipScreen> with SingleTickerProviderStateMixin {
  SnipSession? _session;
  Object? _loadError;

  final _clock = ValueNotifier<double>(0);
  final _zoom = ValueNotifier<double>(1);
  final _transform = TransformationController();
  final _sheet = DraggableScrollableController();
  final _input = TextEditingController();
  final _inputFocus = FocusNode();
  late final Ticker _ticker;
  double _displayWidth = 0;
  bool _busyExport = false;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_onTick);
    _transform.addListener(() => _zoom.value = _transform.value.getMaxScaleOnAxis());
    _load();
  }

  Future<void> _load() async {
    try {
      final s = await SnipSession.fromBytes(widget.bytes);
      if (!mounted) {
        s.dispose();
        return;
      }
      s.addListener(_onSession);
      setState(() => _session = s);
    } catch (e) {
      if (mounted) setState(() => _loadError = e);
    }
  }

  /// Runs the animation clock only while a drawing is animating in.
  void _onTick(Duration _) {
    final s = _session;
    if (s == null) return;
    _clock.value = s.clockMs;
    if (s.clockMs > s.animationsEndMs + 50 && !s.isStreaming) _ticker.stop();
  }

  void _onSession() {
    final s = _session!;
    if (!_ticker.isActive && s.clockMs < s.animationsEndMs + 50) _ticker.start();
    _clock.value = s.clockMs;
    setState(() {});
  }

  @override
  void dispose() {
    _ticker.dispose();
    _session?.removeListener(_onSession);
    _session?.dispose();
    _clock.dispose();
    _zoom.dispose();
    _transform.dispose();
    _sheet.dispose();
    _input.dispose();
    _inputFocus.dispose();
    super.dispose();
  }

  Future<void> _ask(String question) async {
    final s = _session;
    if (s == null || question.trim().isEmpty || s.isStreaming) return;
    final settings = await widget.store.load();
    if (!mounted) return;
    if (!settings.hasKey) {
      final saved = await _openSettings(missingKey: true);
      if (!saved || !mounted) return;
      return _ask(question);
    }
    _input.clear();
    _inputFocus.unfocus();
    s.ask(question, settings);
    // Bring the answer sheet up to a readable height.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_sheet.isAttached && _sheet.size < 0.35) {
        _sheet.animateTo(0.4, duration: const Duration(milliseconds: 300), curve: Curves.easeOutCubic);
      }
    });
  }

  Future<bool> _openSettings({bool missingKey = false}) async {
    final saved = await Navigator.of(context).push<bool>(MaterialPageRoute(
      builder: (_) => SettingsScreen(store: widget.store, missingKey: missingKey),
    ));
    return saved ?? false;
  }

  Future<void> _export({required bool save}) async {
    final s = _session;
    if (s == null || _busyExport) return;
    setState(() => _busyExport = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      if (save) {
        await saveAnnotated(s, displayWidth: _displayWidth);
        messenger.showSnackBar(const SnackBar(content: Text('Saved to Pictures/SnipAI')));
      } else {
        await shareAnnotated(s, displayWidth: _displayWidth);
      }
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text('Export failed: $e')));
    } finally {
      if (mounted) setState(() => _busyExport = false);
    }
  }

  void _onImageTap(TapUpDetails d, Size paintSize) {
    final s = _session!;
    final turn = s.shownTurn;
    if (turn == null) return;
    final mapper = CoordMapper(paintSize);
    final slop = 18 / _zoom.value;
    // Topmost (latest) drawing wins.
    for (final p in s.shownDrawings.reversed) {
      if (hitTestAnnotation(p.annotation, d.localPosition, mapper, slop: slop)) {
        s.select(turn, p.annotation.id);
        return;
      }
    }
    if (s.selectedId != null) s.select(turn, s.selectedId); // deselect
  }

  @override
  Widget build(BuildContext context) {
    final s = _session;
    final hasDrawings = s != null && s.shownDrawings.isNotEmpty;
    return Scaffold(
      appBar: AppBar(
        title: const Text('SnipAI'),
        actions: [
          IconButton(
            tooltip: 'Reset zoom',
            icon: const Icon(Icons.zoom_out_map_rounded),
            onPressed: () => _transform.value = Matrix4.identity(),
          ),
          IconButton(
            tooltip: 'Share image',
            icon: const Icon(Icons.share_rounded),
            onPressed: s == null || _busyExport ? null : () => _export(save: false),
          ),
          PopupMenuButton<String>(
            onSelected: (v) {
              if (v == 'save') _export(save: true);
              if (v == 'settings') _openSettings();
            },
            itemBuilder: (_) => [
              PopupMenuItem(
                value: 'save',
                enabled: s != null,
                child: ListTile(
                  leading: const Icon(Icons.download_rounded),
                  title: Text(hasDrawings ? 'Save with drawings' : 'Save image'),
                  contentPadding: EdgeInsets.zero,
                ),
              ),
              const PopupMenuItem(
                value: 'settings',
                child: ListTile(
                  leading: Icon(Icons.settings_outlined),
                  title: Text('Settings'),
                  contentPadding: EdgeInsets.zero,
                ),
              ),
            ],
          ),
        ],
      ),
      body: Column(children: [
        Expanded(child: _buildStage(context)),
        _AskBar(
          controller: _input,
          focusNode: _inputFocus,
          streaming: s?.isStreaming ?? false,
          enabled: s != null,
          onAsk: _ask,
          onStop: () => s?.cancel(),
        ),
      ]),
    );
  }

  Widget _buildStage(BuildContext context) {
    if (_loadError != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text("Couldn't open this image.\n$_loadError", textAlign: TextAlign.center),
        ),
      );
    }
    final s = _session;
    if (s == null) return const Center(child: CircularProgressIndicator());

    return Stack(children: [
      Positioned.fill(
        child: LayoutBuilder(builder: (context, box) {
          final viewport = box.biggest;
          final imgSize = Size(s.image.width.toDouble(), s.image.height.toDouble());
          final rect = containRect(
              imgSize, Size(math.max(0, viewport.width - 16), math.max(0, viewport.height - 16)));
          final placed = rect.shift(const Offset(8, 8));
          _displayWidth = placed.width;
          return InteractiveViewer(
            transformationController: _transform,
            minScale: 1,
            maxScale: 10,
            child: SizedBox(
              width: viewport.width,
              height: viewport.height,
              child: Stack(children: [
                Positioned.fromRect(
                  rect: placed,
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTapUp: (d) => _onImageTap(d, placed.size),
                    child: DecoratedBox(
                      decoration: BoxDecoration(boxShadow: [
                        BoxShadow(color: Colors.black.withValues(alpha: 0.35), blurRadius: 12),
                      ]),
                      child: CustomPaint(
                        size: placed.size,
                        isComplex: true,
                        painter: AnnotationPainter(
                          image: s.image,
                          items: s.shownDrawings,
                          clockMs: _clock,
                          zoom: _zoom,
                          selectedId: s.selectedId,
                        ),
                      ),
                    ),
                  ),
                ),
              ]),
            ),
          );
        }),
      ),
      if (s.turns.isEmpty) const _Hint(),
      if (s.turns.isNotEmpty) _AnswerSheet(session: s, controller: _sheet),
    ]);
  }
}

class _Hint extends StatelessWidget {
  const _Hint();

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Positioned(
      left: 16,
      right: 16,
      bottom: 12,
      child: IgnorePointer(
        child: Center(
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: cs.surfaceContainerHigh.withValues(alpha: 0.92),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.auto_awesome, size: 16, color: cs.primary),
                const SizedBox(width: 8),
                const Text('Ask anything about this screenshot'),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

class _AnswerSheet extends StatelessWidget {
  const _AnswerSheet({required this.session, required this.controller});

  final SnipSession session;
  final DraggableScrollableController controller;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final s = session;
    return DraggableScrollableSheet(
      controller: controller,
      initialChildSize: 0.4,
      minChildSize: 0.1,
      maxChildSize: 0.92,
      snap: true,
      snapSizes: const [0.1, 0.4],
      builder: (context, scroll) => Material(
        color: cs.surfaceContainerLow,
        elevation: 6,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
        ),
        clipBehavior: Clip.antiAlias,
        child: ListView(
          controller: scroll,
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
          children: [
            Center(
              child: Container(
                margin: const EdgeInsets.symmetric(vertical: 10),
                width: 36,
                height: 4,
                decoration: BoxDecoration(
                  color: cs.onSurfaceVariant.withValues(alpha: 0.4),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            for (var i = 0; i < s.turns.length; i++) _TurnView(session: s, index: i),
          ],
        ),
      ),
    );
  }
}

class _TurnView extends StatelessWidget {
  const _TurnView({required this.session, required this.index});

  final SnipSession session;
  final int index;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final turn = session.turns[index];
    final shown = session.shownTurn == index;
    final drawingsCount = turn.drawings.length;
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: drawingsCount == 0 ? null : () => session.showTurn(index),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Row(children: [
              Icon(Icons.person_outline_rounded, size: 18, color: cs.onSurfaceVariant),
              const SizedBox(width: 8),
              Expanded(
                child: Text(turn.question,
                    style: Theme.of(context).textTheme.titleSmall!.copyWith(color: cs.onSurfaceVariant)),
              ),
              if (drawingsCount > 0)
                Tooltip(
                  message: shown ? 'Drawings shown' : 'Show these drawings',
                  child: Icon(
                    shown ? Icons.visibility_rounded : Icons.visibility_off_outlined,
                    size: 18,
                    color: shown ? cs.primary : cs.onSurfaceVariant,
                  ),
                ),
            ]),
          ),
        ),
        const SizedBox(height: 4),
        if (turn.answer.isNotEmpty)
          AnswerText(
            text: turn.answer,
            streaming: turn.streaming,
            lookup: turn.drawing,
            selectedId: shown ? session.selectedId : null,
            onChipTap: (id) => session.select(index, id),
          ),
        if (turn.streaming)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(children: [
              SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(strokeWidth: 2, color: cs.primary),
              ),
              const SizedBox(width: 10),
              Flexible(
                child: Text(
                    turn.answer.isEmpty && turn.fellBack && turn.model != null
                        ? 'Busy model, trying ${SettingsStore.labelFor(turn.model!)}…'
                        : turn.answer.isEmpty
                            ? 'Looking at your screenshot…'
                            : 'Writing…',
                    style: TextStyle(color: cs.onSurfaceVariant)),
              ),
            ]),
          ),
        if (!turn.streaming && turn.error == null && turn.fellBack && turn.model != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(children: [
              Icon(Icons.swap_horiz_rounded, size: 15, color: cs.onSurfaceVariant),
              const SizedBox(width: 6),
              Flexible(
                child: Text(
                  'Answered by ${SettingsStore.labelFor(turn.model!)} (your chosen model was busy)',
                  style: Theme.of(context).textTheme.bodySmall!.copyWith(color: cs.onSurfaceVariant),
                ),
              ),
            ]),
          ),
        if (turn.error != null)
          Container(
            margin: const EdgeInsets.only(top: 8),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: cs.errorContainer,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Text(turn.error!, style: TextStyle(color: cs.onErrorContainer)),
          ),
      ]),
    );
  }
}

class _AskBar extends StatelessWidget {
  const _AskBar({
    required this.controller,
    required this.focusNode,
    required this.streaming,
    required this.enabled,
    required this.onAsk,
    required this.onStop,
  });

  final TextEditingController controller;
  final FocusNode focusNode;
  final bool streaming;
  final bool enabled;
  final void Function(String) onAsk;
  final VoidCallback onStop;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Material(
      color: cs.surfaceContainer,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(0, 8, 0, 8),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            SizedBox(
              height: 40,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                itemCount: kQuickQuestions.length,
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemBuilder: (_, i) => ActionChip(
                  avatar: i == 0 ? Icon(Icons.auto_awesome, size: 16, color: cs.primary) : null,
                  label: Text(kQuickQuestions[i].$1),
                  onPressed: enabled && !streaming ? () => onAsk(kQuickQuestions[i].$2) : null,
                ),
              ),
            ),
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Row(children: [
                Expanded(
                  child: TextField(
                    controller: controller,
                    focusNode: focusNode,
                    enabled: enabled,
                    minLines: 1,
                    maxLines: 4,
                    textInputAction: TextInputAction.send,
                    onSubmitted: onAsk,
                    decoration: InputDecoration(
                      hintText: 'Ask AI about this screenshot',
                      filled: true,
                      fillColor: cs.surfaceContainerHighest,
                      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(24),
                        borderSide: BorderSide.none,
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                streaming
                    ? IconButton.filledTonal(
                        tooltip: 'Stop',
                        onPressed: onStop,
                        icon: const Icon(Icons.stop_rounded),
                      )
                    : IconButton.filled(
                        tooltip: 'Ask',
                        onPressed: enabled ? () => onAsk(controller.text) : null,
                        icon: const Icon(Icons.arrow_upward_rounded),
                      ),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}
