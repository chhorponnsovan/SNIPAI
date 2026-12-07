// Unit tests for the reply parser, Gemini SSE client and Markdown renderer.
// Run with: npm test  (builds first)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ReplyParser, toEvent } = require('../dist/main/protocol.js');
const { streamGenerate } = require('../dist/main/gemini.js');
const { renderMarkdown } = await import('../dist/renderer/markdown.js');

const feed = (chunks) => {
  const p = new ReplyParser();
  const out = [];
  for (const c of chunks) out.push(...p.push(c));
  out.push(...p.end());
  return out;
};

test('parses lines split across chunks', () => {
  const evs = feed(['{"t":"text","v":"Hel', 'lo"}\n{"t":"box","id":"a1","b":[10,20', ',30,40],"color":"red"}\n']);
  assert.deepEqual(evs, [
    { t: 'text', v: 'Hello' },
    { t: 'box', id: 'a1', b: [10, 20, 30, 40], label: undefined, color: 'red' },
  ]);
});

test('last line without a trailing newline is parsed at end()', () => {
  assert.deepEqual(feed(['{"t":"text","v":"x"}']), [{ t: 'text', v: 'x' }]);
});

test('skips code fences, blank lines, bad JSON and unknown types', () => {
  const evs = feed(['```json\n', '\n', '{"t":"text","v":"ok"}\n', '{bad json}\n', '{"t":"wobble"}\n', '```\n']);
  assert.deepEqual(evs, [{ t: 'text', v: 'ok' }]);
});

test('falls back to raw text when nothing valid arrived', () => {
  assert.deepEqual(feed(['Sorry, ', 'plain answer.']), [{ t: 'text', v: 'Sorry, plain answer.' }]);
});

test('clamps coordinates and normalises swapped box corners', () => {
  assert.deepEqual(toEvent({ t: 'box', id: 'b', b: [900, 1200, 100, -5] }).b, [100, 0, 900, 1000]);
});

test('rejects drawings with missing or malformed fields', () => {
  assert.equal(toEvent({ t: 'box', id: 'x', b: [1, 2, 3] }), null);
  assert.equal(toEvent({ t: 'arrow', id: 'x', from: [1, 2] }), null);
  assert.equal(toEvent({ t: 'label', id: 'x', at: [1, 2], v: '' }), null);
  assert.equal(toEvent({ t: 'step', id: 'x', at: [1, 2], n: 'one' }), null);
});

test('drops unknown colours and lower-cases known ones', () => {
  assert.equal(toEvent({ t: 'label', id: 'x', at: [1, 2], v: 'hi', color: 'RED' }).color, 'red');
  assert.equal(toEvent({ t: 'label', id: 'x', at: [1, 2], v: 'hi', color: 'pink' }).color, undefined);
});

test('streamGenerate reads SSE, skips thought parts, keeps the signature', async () => {
  const events = [
    { candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }] } }] },
    { candidates: [{ content: { parts: [{ text: '{"t":"text","v":"A"}\n' }] } }] },
    { candidates: [{ content: { parts: [{ text: '{"t":"text","v":"B"}\n', thoughtSignature: 'sig1' }] }, finishReason: 'STOP' }] },
  ];
  let seenBody;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seenBody = { url: req.url, key: req.headers['x-goog-api-key'], json: JSON.parse(body) };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const e of events) res.write(`data: ${JSON.stringify(e)}\r\n\r\n`);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, r));
  process.env.SNIPAI_GEMINI_BASE = `http://127.0.0.1:${server.address().port}/v1beta`;
  try {
    let text = '';
    const result = await streamGenerate({
      apiKey: 'test-key', model: 'm', system: 'sys', thinkingLevel: 'LOW',
      contents: [{ role: 'user', parts: [{ text: 'q' }] }], onText: (t) => (text += t),
    });
    assert.equal(text, '{"t":"text","v":"A"}\n{"t":"text","v":"B"}\n');
    assert.equal(result.finishReason, 'STOP');
    assert.equal(result.modelParts[0].thoughtSignature, 'sig1');
    assert.equal(seenBody.url, '/v1beta/models/m:streamGenerateContent?alt=sse');
    assert.equal(seenBody.key, 'test-key');
    assert.equal(seenBody.json.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
    assert.equal(seenBody.json.systemInstruction.parts[0].text, 'sys');
  } finally {
    server.close();
    delete process.env.SNIPAI_GEMINI_BASE;
  }
});

test('markdown escapes HTML and renders refs, code and lists', () => {
  const html = renderMarkdown('**Bold** <script>x</script> see [[a1]] and [[zz]]\n\n- one\n- `two`\n\n```\n<b>\n```', (id) =>
    id === 'a1' ? { text: '1', color: '#f00' } : null,
  );
  assert.match(html, /<strong>Bold<\/strong>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<span class="ref" data-ref="a1" data-color="#f00">1<\/span>/);
  assert.match(html, /class="ref pending" data-ref="zz"/);
  assert.match(html, /<ul><li>one<\/li><li><code>two<\/code><\/li><\/ul>/);
  assert.match(html, /<pre><code>&lt;b&gt;<\/code><\/pre>/);
});
