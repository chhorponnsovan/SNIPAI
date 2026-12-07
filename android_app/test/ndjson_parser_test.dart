import 'package:flutter_test/flutter_test.dart';
import 'package:snipai/protocol/annotation.dart';
import 'package:snipai/protocol/ndjson_parser.dart';

/// Feeds [chunks] into a fresh parser and returns every event, including the
/// ones produced by close().
List<ProtocolEvent> run(List<String> chunks) {
  final p = NdjsonReplyParser();
  return [for (final c in chunks) ...p.add(c), ...p.close()];
}

String texts(List<ProtocolEvent> events) =>
    events.whereType<TextEvent>().map((e) => e.text).join();

List<Annotation> drawings(List<ProtocolEvent> events) =>
    events.whereType<AnnotationEvent>().map((e) => e.annotation).toList();

const specExample = '{"t":"text","v":"The error is on line 12: "}\n'
    '{"t":"box","id":"a1","b":[402,88,431,610],"label":"TypeError","color":"red"}\n'
    '{"t":"text","v":"`user` is undefined here [[a1]]. It\'s set later, inside the callback [[a2]]."}\n'
    '{"t":"arrow","id":"a2","from":[700,500],"to":[612,240],"label":"assigned here","color":"yellow"}\n';

void main() {
  group('spec example', () {
    test('parses every line type in order', () {
      final events = run([specExample]);
      expect(events, hasLength(4));
      expect(events[0], const TextEvent('The error is on line 12: '));
      final box = (events[1] as AnnotationEvent).annotation;
      expect(box.kind, AnnKind.box);
      expect(box.id, 'a1');
      expect(box.box, const NormBox(402, 88, 431, 610));
      expect(box.label, 'TypeError');
      expect(box.color, AnnColor.red);
      final arrow = (events[3] as AnnotationEvent).annotation;
      expect(arrow.kind, AnnKind.arrow);
      expect(arrow.from, const NormPoint(700, 500));
      expect(arrow.to, const NormPoint(612, 240));
      expect(arrow.color, AnnColor.yellow);
    });

    test('all remaining types parse', () {
      final events = run([
        '{"t":"circle","id":"c","b":[1,2,3,4],"label":"here"}\n',
        '{"t":"highlight","id":"h","b":[10,20,30,40],"color":"green"}\n',
        '{"t":"label","id":"l","at":[500,500],"v":"Note","color":"purple"}\n',
        '{"t":"step","id":"s","at":[100,200],"n":2}\n',
        '{"t":"clear"}\n',
      ]);
      expect(events, hasLength(5));
      final d = drawings(events);
      expect(d.map((a) => a.kind), [AnnKind.circle, AnnKind.highlight, AnnKind.label, AnnKind.step]);
      expect(d[0].color, AnnColor.accent, reason: 'missing color → accent');
      expect(d[1].color, AnnColor.green);
      expect(d[2].label, 'Note');
      expect(d[2].at, const NormPoint(500, 500));
      expect(d[3].number, 2);
      expect(events.last, isA<ClearEvent>());
    });
  });

  group('partial lines', () {
    test('a line split across many chunks is emitted once complete', () {
      final p = NdjsonReplyParser();
      expect(p.add('{"t":"te'), isEmpty);
      expect(p.add('xt","v":"Hel'), isEmpty);
      final events = p.add('lo"}\n{"t":"box","id":"a1",');
      expect(events, [const TextEvent('Hello')]);
      expect(p.add('"b":[1,2,3,4]}'), isEmpty, reason: 'no newline yet');
      final last = p.close();
      expect(last, hasLength(1));
      expect((last.single as AnnotationEvent).annotation.id, 'a1');
    });

    test('every possible single split point yields the same events', () {
      final whole = run([specExample]);
      for (var i = 0; i <= specExample.length; i++) {
        final split = run([specExample.substring(0, i), specExample.substring(i)]);
        expect(split.length, whole.length, reason: 'split at $i');
        expect(texts(split), texts(whole), reason: 'split at $i');
      }
    });

    test('char-by-char streaming works', () {
      final events = run(specExample.split(''));
      expect(events, hasLength(4));
    });

    test('final line without trailing newline is parsed on close', () {
      final events = run(['{"t":"text","v":"a"}\n{"t":"text","v":"b"}']);
      expect(texts(events), 'ab');
    });

    test('CRLF line endings are accepted', () {
      final events = run(['{"t":"text","v":"a"}\r\n{"t":"text","v":"b"}\r\n']);
      expect(texts(events), 'ab');
    });

    test('newlines escaped inside JSON strings stay in the text', () {
      final events = run([r'{"t":"text","v":"line 1\nline 2"}' '\n']);
      expect(texts(events), 'line 1\nline 2');
    });
  });

  group('code fences', () {
    test('fence lines are stripped', () {
      final events = run(['```json\n', specExample, '```\n']);
      expect(events, hasLength(4));
    });

    test('fence glued to the first and last object', () {
      final events = run(['```json{"t":"text","v":"a"}\n{"t":"text","v":"b"}```']);
      expect(texts(events), 'ab');
    });

    test('fences split across chunks', () {
      final events = run(['``', '`js', 'on\n{"t":"text","v":"x"}\n`', '``']);
      expect(texts(events), 'x');
    });
  });

  group('bad lines are ignored', () {
    test('malformed JSON, unknown types and missing fields', () {
      final events = run([
        '{"t":"text","v":"ok 1"}\n',
        '{"t":"text","v": broken\n', // invalid JSON
        'Sure! Here is your answer:\n', // prose
        '{"t":"sparkle","id":"x"}\n', // unknown type
        '{"t":"box","id":"a1"}\n', // missing b
        '{"t":"box","b":[1,2,3,4]}\n', // missing id
        '{"t":"box","id":"a2","b":[1,2,3]}\n', // wrong length
        '{"t":"box","id":"a3","b":[1,"2",3,4]}\n', // non-numeric
        '{"t":"arrow","id":"a4","from":[1,2]}\n', // missing to
        '{"t":"label","id":"a5","at":[1,2]}\n', // missing v
        '{"t":"step","id":"a6","at":[1,2]}\n', // missing n
        '{"t":"text"}\n', // missing v
        '{"v":"no type"}\n',
        '[1,2,3]\n', // not an object
        '"just a string"\n',
        '{"t":"text","v":"ok 2"}\n',
      ]);
      expect(texts(events), 'ok 1ok 2');
      expect(drawings(events), isEmpty);
    });

    test('coordinates are clamped to 0–1000 and swapped boxes are normalized', () {
      final d = drawings(run([
        '{"t":"box","id":"a","b":[900,-20,100,1200]}\n',
        '{"t":"step","id":"s","at":[1500,-3],"n":1.6}\n',
      ]));
      expect(d[0].box, const NormBox(100, 0, 900, 1000));
      expect(d[1].at, const NormPoint(1000, 0));
      expect(d[1].number, 2);
    });

    test('unknown color falls back to accent; case is ignored', () {
      final d = drawings(run([
        '{"t":"box","id":"a","b":[1,2,3,4],"color":"magenta"}\n',
        '{"t":"box","id":"b","b":[1,2,3,4],"color":"RED"}\n',
      ]));
      expect(d[0].color, AnnColor.accent);
      expect(d[1].color, AnnColor.red);
    });

    test('blank lines are ignored', () {
      expect(run(['\n\n  \n{"t":"clear"}\n\n']), [isA<ClearEvent>()]);
    });
  });

  group('raw text fallback', () {
    test('no valid lines → the raw text is the answer', () {
      final events = run(['The answer is ', '42.\nThanks!']);
      expect(events, [const TextEvent('The answer is 42.\nThanks!')]);
    });

    test('fallback strips code fences', () {
      final events = run(['```\nplain answer\n```']);
      expect(events, [const TextEvent('plain answer')]);
    });

    test('no fallback once any line was valid', () {
      final events = run(['{"t":"text","v":"a"}\n', 'garbage\n']);
      expect(events, [const TextEvent('a')]);
    });

    test('empty reply produces nothing', () {
      expect(run(['']), isEmpty);
      expect(run(['  \n ']), isEmpty);
    });

    test('rawText keeps the reply verbatim for follow-ups', () {
      final p = NdjsonReplyParser();
      p.add('{"t":"text",');
      p.add('"v":"a"}\nxx');
      p.close();
      expect(p.rawText, '{"t":"text","v":"a"}\nxx');
    });
  });
}
