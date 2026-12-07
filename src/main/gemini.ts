// Minimal streaming client for the Gemini REST API (no SDK dependency).
// Pure Node: uses the global fetch, so it can be tested outside Electron.

// SNIPAI_GEMINI_BASE lets the self-test point at a local fake server.
const base = () => process.env.SNIPAI_GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta';

export interface GeminiPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
  thought?: boolean;
  thoughtSignature?: string;
}

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

export interface StreamOptions {
  apiKey: string;
  model: string;
  system: string;
  contents: GeminiContent[];
  /** MINIMAL | LOW | MEDIUM | HIGH; omitted when empty. */
  thinkingLevel?: string;
  signal?: AbortSignal;
  /** Called with each piece of answer text (thought parts are skipped). */
  onText: (text: string) => void;
}

export interface StreamResult {
  /** The model's reply parts to keep in the conversation history. */
  modelParts: GeminiPart[];
  finishReason?: string;
}

export class GeminiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

function body(opts: StreamOptions, withThinking: boolean) {
  return {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: opts.contents,
    generationConfig: {
      temperature: 0.4,
      mediaResolution: 'MEDIA_RESOLUTION_HIGH', // screenshots are full of small text
      ...(withThinking && opts.thinkingLevel ? { thinkingConfig: { thinkingLevel: opts.thinkingLevel } } : {}),
    },
  };
}

async function errorFrom(res: Response): Promise<GeminiError> {
  let msg = `${res.status} ${res.statusText}`;
  try {
    const j = await res.json();
    msg = j?.error?.message ?? msg;
  } catch {
    /* keep status text */
  }
  if (res.status === 400 && /api key/i.test(msg)) msg = 'The Gemini API key is not valid.';
  if (res.status === 403) msg = `Gemini refused the request: ${msg}`;
  if (res.status === 429) msg = 'Gemini rate limit or quota reached. Wait a moment and try again.';
  return new GeminiError(msg, res.status);
}

export async function streamGenerate(opts: StreamOptions): Promise<StreamResult> {
  const url = `${base()}/models/${encodeURIComponent(opts.model)}:streamGenerateContent?alt=sse`;
  const post = (withThinking: boolean) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': opts.apiKey },
      body: JSON.stringify(body(opts, withThinking)),
      signal: opts.signal,
    });

  let res = await post(true);
  if (!res.ok && res.status === 400 && opts.thinkingLevel) {
    // Not every model accepts every thinking level; retry with the model's default.
    const err = await errorFrom(res);
    if (!/think/i.test(err.message)) throw err;
    res = await post(false);
  }
  if (!res.ok) throw await errorFrom(res);
  if (!res.body) throw new GeminiError('Empty response from Gemini');

  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  let buf = '';
  let text = '';
  let signature: string | undefined;
  let finishReason: string | undefined;

  const handleEvent = (data: string) => {
    if (!data || data === '[DONE]') return;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    if (j.error) throw new GeminiError(j.error.message ?? 'Gemini error');
    if (j.promptFeedback?.blockReason) {
      throw new GeminiError(`Gemini blocked this request (${j.promptFeedback.blockReason}).`);
    }
    const cand = j.candidates?.[0];
    for (const part of (cand?.content?.parts ?? []) as GeminiPart[]) {
      if (part.thoughtSignature) signature = part.thoughtSignature;
      if (part.thought || typeof part.text !== 'string') continue;
      text += part.text;
      opts.onText(part.text);
    }
    if (cand?.finishReason) finishReason = cand.finishReason;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let sep: number;
    while ((sep = buf.indexOf('\n\n')) >= 0) {
      const event = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const data = event
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      handleEvent(data);
    }
  }
  if (buf.trim().startsWith('data:')) handleEvent(buf.trim().slice(5).trimStart());

  if (finishReason === 'SAFETY' && !text) throw new GeminiError('Gemini declined to answer this one (safety filter).');

  const part: GeminiPart = { text };
  if (signature) part.thoughtSignature = signature;
  return { modelParts: [part], finishReason };
}

/** History parts safe to send to any model (thought signatures are model-specific). */
export function portableParts(parts: GeminiPart[]): GeminiPart[] {
  return parts.map(({ thoughtSignature: _sig, ...rest }) => rest);
}

/** Cheap key check: lists one model. Returns an error message, or null if the key works. */
export async function checkKey(apiKey: string): Promise<string | null> {
  try {
    const res = await fetch(`${base()}/models?pageSize=1`, { headers: { 'x-goog-api-key': apiKey } });
    if (res.ok) return null;
    return (await errorFrom(res)).message;
  } catch (err) {
    return `Could not reach Gemini: ${(err as Error).message}`;
  }
}
