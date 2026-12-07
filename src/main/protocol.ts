// Streaming parser for the SnipAI reply format (docs/ai-protocol.md).
// Pure TypeScript, no Electron imports, so it can be unit-tested with plain Node.

export type Color = 'red' | 'yellow' | 'green' | 'blue' | 'purple';
export type Box = [number, number, number, number]; // [ymin, xmin, ymax, xmax], 0–1000
export type Pt = [number, number]; // [y, x], 0–1000

export type AiEvent =
  | { t: 'text'; v: string }
  | { t: 'box' | 'circle'; id: string; b: Box; label?: string; color?: Color }
  | { t: 'highlight'; id: string; b: Box; color?: Color }
  | { t: 'arrow'; id: string; from: Pt; to: Pt; label?: string; color?: Color }
  | { t: 'label'; id: string; at: Pt; v: string; color?: Color }
  | { t: 'step'; id: string; at: Pt; n: number }
  | { t: 'clear' };

const COLORS = new Set(['red', 'yellow', 'green', 'blue', 'purple']);

const coord = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1000, Math.round(v))) : null;

function point(v: unknown): Pt | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const y = coord(v[0]), x = coord(v[1]);
  return y === null || x === null ? null : [y, x];
}

function box(v: unknown): Box | null {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const n = v.map(coord);
  if (n.some((c) => c === null)) return null;
  const [y1, x1, y2, x2] = n as number[];
  // Models occasionally swap corners; normalise instead of dropping the box.
  return [Math.min(y1, y2), Math.min(x1, x2), Math.max(y1, y2), Math.max(x1, x2)];
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
const color = (v: unknown): Color | undefined =>
  typeof v === 'string' && COLORS.has(v.toLowerCase()) ? (v.toLowerCase() as Color) : undefined;

let autoId = 0;
const idOf = (v: unknown): string => str(v) ?? `auto${++autoId}`;

/** Validates one parsed JSON object; returns null if it isn't a usable event. */
export function toEvent(o: unknown): AiEvent | null {
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  switch (r.t) {
    case 'text':
      return typeof r.v === 'string' ? { t: 'text', v: r.v } : null;
    case 'box':
    case 'circle': {
      const b = box(r.b);
      return b ? { t: r.t, id: idOf(r.id), b, label: str(r.label), color: color(r.color) } : null;
    }
    case 'highlight': {
      const b = box(r.b);
      return b ? { t: 'highlight', id: idOf(r.id), b, color: color(r.color) } : null;
    }
    case 'arrow': {
      const from = point(r.from), to = point(r.to);
      return from && to ? { t: 'arrow', id: idOf(r.id), from, to, label: str(r.label), color: color(r.color) } : null;
    }
    case 'label': {
      const at = point(r.at), v = str(r.v);
      return at && v ? { t: 'label', id: idOf(r.id), at, v, color: color(r.color) } : null;
    }
    case 'step': {
      const at = point(r.at);
      const n = typeof r.n === 'number' && Number.isFinite(r.n) ? Math.round(r.n) : null;
      return at && n !== null ? { t: 'step', id: idOf(r.id), at, n } : null;
    }
    case 'clear':
      return { t: 'clear' };
    default:
      return null;
  }
}

/**
 * Incremental NDJSON parser. Feed it text as it streams in; it returns the
 * events for every line completed so far. Bad lines are skipped. If the whole
 * reply had no valid line at all, end() returns the raw text as one text event.
 */
export class ReplyParser {
  private buf = '';
  private raw = '';
  private valid = 0;

  push(chunk: string): AiEvent[] {
    this.buf += chunk;
    this.raw += chunk;
    const out: AiEvent[] = [];
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const ev = this.line(this.buf.slice(0, nl));
      this.buf = this.buf.slice(nl + 1);
      if (ev) out.push(ev);
    }
    return out;
  }

  end(): AiEvent[] {
    const out: AiEvent[] = [];
    if (this.buf) {
      const ev = this.line(this.buf);
      this.buf = '';
      if (ev) out.push(ev);
    }
    if (this.valid === 0) {
      const text = this.raw.replace(/^\s*```[a-z]*\s*$/gim, '').trim();
      if (text) out.push({ t: 'text', v: text });
    }
    return out;
  }

  private line(line: string): AiEvent | null {
    const s = line.trim();
    if (!s || s.startsWith('```')) return null; // blank lines and code fences
    if (!s.startsWith('{')) return null;
    try {
      const ev = toEvent(JSON.parse(s));
      if (ev) this.valid++;
      return ev;
    } catch {
      return null;
    }
  }
}
