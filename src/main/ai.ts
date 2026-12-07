import { app, ipcMain, safeStorage, shell, NativeImage, WebContents } from 'electron';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Config, MODEL_CHOICES } from './config';
import { checkKey, GeminiContent, GeminiError, portableParts, streamGenerate, StreamResult } from './gemini';
import { ReplyParser } from './protocol';
import { SYSTEM_PROMPT } from './prompt';

/** Longest side sent to Gemini; larger snips are scaled down (coordinates are normalised anyway). */
const MAX_IMAGE_SIDE = 2048;
const KEY_URL = 'https://aistudio.google.com/apikey';

interface Rect { x: number; y: number; width: number; height: number; }

interface Conversation {
  image: { mime_type: string; data: string };
  history: GeminiContent[];
  abort?: AbortController;
  requestId: number;
}

// ---------- API key, encrypted with Windows DPAPI via safeStorage ----------

const keyFile = () => join(app.getPath('userData'), 'gemini-key.bin');

function loadKey(): string | null {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY; // developer override
  try {
    if (!existsSync(keyFile())) return null;
    return safeStorage.decryptString(readFileSync(keyFile()));
  } catch {
    return null;
  }
}

function saveKey(key: string): void {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this PC.');
  writeFileSync(keyFile(), safeStorage.encryptString(key));
}

export function forgetKey(): void {
  try {
    unlinkSync(keyFile());
  } catch {
    /* already gone */
  }
}

/**
 * One AI conversation per snip, owned by the overlay window it came from.
 * `crop` turns the overlay's CSS-pixel rect into the snip image.
 */
export class AiService {
  private conversations = new Map<number, Conversation>(); // key: webContents id

  constructor(
    private getConfig: () => Config,
    private setModel: (model: string) => void,
    private crop: (sender: WebContents, rect: Rect) => NativeImage | null,
  ) {
    ipcMain.handle('ai:state', () => {
      const model = this.getConfig().model;
      const choices = MODEL_CHOICES.some((c) => c.id === model)
        ? MODEL_CHOICES
        : [{ id: model, label: model }, ...MODEL_CHOICES]; // a custom model from config.json
      return { hasKey: !!loadKey(), model, choices };
    });

    ipcMain.handle('ai:set-model', (_e, model: string) => {
      if (typeof model === 'string' && /^[\w.-]+$/.test(model)) this.setModel(model);
      return this.getConfig().model;
    });

    ipcMain.handle('ai:set-key', async (_e, key: string) => {
      key = String(key ?? '').trim();
      if (!key) return { ok: false, error: 'Paste a key first.' };
      const error = await checkKey(key);
      if (error) return { ok: false, error };
      try {
        saveKey(key);
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
      return { ok: true };
    });

    ipcMain.on('ai:open-key-page', () => shell.openExternal(KEY_URL));

    ipcMain.on('ai:ask', (e, msg: { question: string; rect: Rect }) => this.ask(e.sender, msg.question, msg.rect));
    ipcMain.on('ai:stop', (e) => this.conversations.get(e.sender.id)?.abort?.abort());
    ipcMain.on('ai:reset', (e) => this.reset(e.sender.id));
  }

  /** Drop a window's conversation (snip closed or a new selection made). */
  reset(senderId: number): void {
    this.conversations.get(senderId)?.abort?.abort();
    this.conversations.delete(senderId);
  }

  resetAll(): void {
    for (const id of [...this.conversations.keys()]) this.reset(id);
  }

  private async ask(sender: WebContents, question: string, rect: Rect): Promise<void> {
    const send = (channel: string, payload: unknown) => {
      if (!sender.isDestroyed()) sender.send(channel, payload);
    };
    const apiKey = loadKey();
    let convo = this.conversations.get(sender.id);
    const requestId = (convo?.requestId ?? 0) + 1;
    if (!apiKey) {
      send('ai:done', { requestId, error: 'Add your Gemini API key first.', needsKey: true });
      return;
    }

    if (!convo) {
      const img = this.crop(sender, rect);
      if (!img) {
        send('ai:done', { requestId, error: 'This snip is no longer available.' });
        return;
      }
      convo = { image: encodeImage(img), history: [], requestId: 0 };
      this.conversations.set(sender.id, convo);
    }
    convo.abort?.abort();
    convo.requestId = requestId;
    const abort = new AbortController();
    convo.abort = abort;

    // The image rides along with the first user turn only.
    const userTurn: GeminiContent = {
      role: 'user',
      parts: convo.history.length === 0 ? [{ inline_data: convo.image }, { text: question }] : [{ text: question }],
    };
    const contents = [...convo.history, userTurn];
    const parser = new ReplyParser();
    const cfg = this.getConfig();
    const started = Date.now();
    const models = [cfg.model, ...cfg.fallbackModels.filter((m) => m && m !== cfg.model)];

    try {
      let result: StreamResult | undefined;
      let streamed = false;
      for (let i = 0; i < models.length; i++) {
        const model = models[i];
        send('ai:model', { requestId, model, fallback: i > 0 });
        try {
          result = await streamGenerate({
            apiKey,
            model,
            thinkingLevel: cfg.thinkingLevel,
            system: SYSTEM_PROMPT,
            contents,
            signal: abort.signal,
            onText: (chunk) => {
              streamed = true;
              for (const ev of parser.push(chunk)) send('ai:event', { requestId, ev });
            },
          });
          break;
        } catch (err) {
          // Busy or unavailable before any answer arrived: try the next model.
          if (streamed || i === models.length - 1 || !shouldFallBack(err)) throw err;
          console.warn(`Gemini model ${model} failed, trying ${models[i + 1]}:`, (err as Error).message);
        }
      }
      if (!result) throw new Error('No model answered.');
      for (const ev of parser.end()) send('ai:event', { requestId, ev });
      if (convo.requestId === requestId) {
        convo.history = [...contents, { role: 'model', parts: portableParts(result.modelParts) }];
      }
      send('ai:done', { requestId, ms: Date.now() - started, finishReason: result.finishReason });
    } catch (err) {
      for (const ev of parser.end()) send('ai:event', { requestId, ev });
      const aborted = (err as Error).name === 'AbortError';
      send('ai:done', {
        requestId,
        stopped: aborted,
        error: aborted ? undefined : (err as Error).message || String(err),
      });
    } finally {
      if (convo.abort === abort) convo.abort = undefined;
    }
  }
}

/** Overloaded (503), rate-limited (429), server error (500) or unknown model (404). */
function shouldFallBack(err: unknown): boolean {
  if (!(err instanceof GeminiError)) return false;
  return [404, 429, 500, 503].includes(err.status ?? 0) || /high demand|overloaded|unavailable/i.test(err.message);
}

function encodeImage(img: NativeImage): { mime_type: string; data: string } {
  const { width, height } = img.getSize();
  const long = Math.max(width, height);
  if (long > MAX_IMAGE_SIDE) {
    const k = MAX_IMAGE_SIDE / long;
    img = img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'best' });
  }
  return { mime_type: 'image/png', data: img.toPNG().toString('base64') };
}
