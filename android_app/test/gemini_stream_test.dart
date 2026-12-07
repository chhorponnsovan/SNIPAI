import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:snipai/gemini/gemini_client.dart';
import 'package:snipai/gemini/sse_decoder.dart';
import 'package:snipai/protocol/ndjson_parser.dart';
import 'package:snipai/protocol/system_prompt.dart';

String sseEvent(String text) => 'data: ${jsonEncode({
      'candidates': [
        {
          'content': {
            'role': 'model',
            'parts': [
              {'text': text},
            ],
          },
        },
      ],
    })}\r\n\r\n';

void main() {
  group('SseDecoder', () {
    test('splits events on blank lines, any chunking, CRLF', () {
      const stream = 'data: {"a":1}\r\n\r\ndata: {"b":2}\n\n: comment\n\ndata: x\ndata: y\n\n';
      for (var i = 0; i <= stream.length; i++) {
        final d = SseDecoder();
        final out = [...d.add(stream.substring(0, i)), ...d.add(stream.substring(i)), ...d.close()];
        expect(out, ['{"a":1}', '{"b":2}', 'x\ny'], reason: 'split at $i');
      }
    });

    test('close flushes an unterminated event', () {
      final d = SseDecoder();
      expect(d.add('data: tail'), isEmpty);
      expect(d.close(), ['tail']);
    });
  });

  group('GeminiChunk', () {
    test('joins text parts and skips thoughts', () {
      final c = GeminiChunk.fromPayload(jsonEncode({
        'candidates': [
          {
            'content': {
              'parts': [
                {'text': 'thinking…', 'thought': true},
                {'text': 'a'},
                {'text': 'b'},
              ],
            },
            'finishReason': 'STOP',
          },
        ],
      }));
      expect(c.text, 'ab');
      expect(c.finishReason, 'STOP');
    });

    test('reports API errors and blocked prompts', () {
      expect(GeminiChunk.fromPayload('{"error":{"message":"boom"}}').error, 'boom');
      expect(
          GeminiChunk.fromPayload('{"promptFeedback":{"blockReason":"SAFETY"}}').blockReason,
          'SAFETY');
      expect(GeminiChunk.fromPayload('not json').text, '');
    });
  });

  group('GeminiClient', () {
    final image = Uint8List.fromList([0x89, 0x50, 0x4E, 0x47, 1, 2, 3]);

    test('request: system prompt, image first, history replayed, question last', () {
      final body = GeminiClient.buildRequestBody(
        image: image,
        mimeType: 'image/png',
        history: const [HistoryTurn(question: 'q1', reply: '{"t":"text","v":"r1"}')],
        question: 'q2',
      );
      expect(body['system_instruction']['parts'][0]['text'], snipAiSystemPrompt);
      final contents = body['contents'] as List;
      expect(contents.map((c) => c['role']), ['user', 'model', 'user']);
      final first = contents[0]['parts'] as List;
      expect(first[0]['inline_data']['mime_type'], 'image/png');
      expect(first[0]['inline_data']['data'], base64Encode(image));
      expect(first[1]['text'], 'q1');
      expect(contents[1]['parts'][0]['text'], '{"t":"text","v":"r1"}');
      expect(contents[2]['parts'], [
        {'text': 'q2'},
      ], reason: 'image is only in the first user turn');
    });

    test('streams SSE → text chunks that feed the NDJSON parser', () async {
      // An NDJSON line deliberately split across SSE events and TCP chunks.
      final sse = sseEvent('{"t":"text","v":"Hi "}\n{"t":"box","id":"a1",') +
          sseEvent('"b":[1,2,3,4]}\n{"t":"text","v":"there"}');
      final bytes = utf8.encode(sse);
      late http.BaseRequest seen;
      final mock = MockClient.streaming((req, body) async {
        seen = req;
        return http.StreamedResponse(
          Stream.fromIterable([bytes.sublist(0, 37), bytes.sublist(37, 120), bytes.sublist(120)]),
          200,
        );
      });
      final client = GeminiClient(apiKey: 'test-key', model: 'm-1', clientFactory: () => mock);
      final parser = NdjsonReplyParser();
      final events = [];
      await for (final chunk in client.streamReply(
          image: image, mimeType: 'image/png', history: const [], question: 'q')) {
        events.addAll(parser.add(chunk));
      }
      events.addAll(parser.close());
      expect(seen.url.toString(),
          'https://generativelanguage.googleapis.com/v1beta/models/m-1:streamGenerateContent?alt=sse');
      expect(seen.headers['x-goog-api-key'], 'test-key');
      expect(seen.url.queryParameters.containsKey('key'), isFalse, reason: 'key goes in a header');
      expect(events, hasLength(3));
    });

    test('HTTP errors surface the API message', () async {
      final mock = MockClient((_) async => http.Response(
          jsonEncode({
            'error': {'code': 404, 'message': 'models/x is not found'},
          }),
          404));
      final client = GeminiClient(apiKey: 'k', model: 'x', clientFactory: () => mock);
      expect(
        client.streamReply(image: image, mimeType: 'image/png', history: const [], question: 'q').toList(),
        throwsA(isA<GeminiException>()
            .having((e) => e.message, 'message', contains('Model not found'))
            .having((e) => e.message, 'message', contains('models/x is not found'))),
      );
    });
  });

  test('sniffImageMime', () {
    expect(sniffImageMime(Uint8List.fromList([0x89, 0x50, 0x4E, 0x47, 0])), 'image/png');
    expect(sniffImageMime(Uint8List.fromList([0xFF, 0xD8, 0xFF, 0xE0])), 'image/jpeg');
    expect(
        sniffImageMime(Uint8List.fromList(
            [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
        'image/webp');
  });

  test('system prompt matches docs/ai-protocol.md exactly', () {
    final spec = File('../docs/ai-protocol.md');
    if (!spec.existsSync()) {
      markTestSkipped('spec not found (run from android_app/)');
      return;
    }
    final md = spec.readAsStringSync().replaceAll('\r\n', '\n');
    final section = md.substring(md.indexOf('## System prompt'));
    final start = section.indexOf('```\n') + 4;
    final end = section.indexOf('\n```', start);
    expect(snipAiSystemPrompt, section.substring(start, end));
  });
}
