// The AI's drawing layer: boxes, circles, highlights, arrows, labels and
// numbered steps, animated in over the snip. Coordinates arrive normalised
// (0–1000, [y, x]) and are mapped onto the current snip rect.

const SVG = 'http://www.w3.org/2000/svg';

export const PALETTE: Record<string, string> = {
  red: '#ff5a5f',
  yellow: '#ffc83d',
  green: '#3ddc84',
  blue: '#4aa3ff',
  purple: '#b57bff',
  accent: '#8c96ff',
};
const DARK_TEXT = new Set(['yellow', 'green']);

interface Item {
  ev: AiDrawing;
  g: SVGGElement;
  label?: HTMLDivElement;
  index: number;
}

export class Ink {
  private items = new Map<string, Item>();
  private frame: SnipRect = { x: 0, y: 0, width: 0, height: 0 };
  private count = 0;
  private visible = true;

  constructor(private svg: SVGSVGElement, private labels: HTMLDivElement) {}

  get size(): number {
    return this.items.size;
  }

  get isVisible(): boolean {
    return this.visible;
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.svg.style.display = v ? '' : 'none';
    this.labels.style.display = v ? '' : 'none';
  }

  /** The snip rect (window CSS px) that coordinates map onto. */
  setFrame(r: SnipRect): void {
    this.frame = { ...r };
  }

  clear(): void {
    this.items.clear();
    this.count = 0;
    this.svg.replaceChildren();
    this.labels.replaceChildren();
  }

  /** Chip info for an [[id]] reference in the answer text. */
  ref(id: string): { text: string; color: string } | null {
    const it = this.items.get(id);
    if (!it) return null;
    const text = it.ev.t === 'step' ? String(it.ev.n) : String(it.index);
    return { text, color: colorOf(it.ev) };
  }

  /** Emphasise one drawing (dimming the rest), or none. */
  focus(id: string | null): void {
    this.svg.classList.toggle('focusing', id !== null && this.items.has(id));
    this.labels.classList.toggle('focusing', id !== null && this.items.has(id));
    for (const [key, it] of this.items) {
      const on = key === id;
      it.g.classList.toggle('focus', on);
      it.label?.classList.toggle('focus', on);
    }
  }

  add(ev: AiDrawing): void {
    // Same id again: the model is correcting itself, so replace the old drawing.
    const old = this.items.get(ev.id);
    if (old) {
      old.g.remove();
      old.label?.remove();
    }
    const index = old?.index ?? ++this.count;
    const g = document.createElementNS(SVG, 'g');
    g.classList.add('ink-item', `ink-${ev.t}`);
    g.dataset.id = ev.id;
    g.style.setProperty('--c', colorOf(ev));
    this.svg.appendChild(g);
    const item: Item = { ev, g, index };
    this.items.set(ev.id, item);

    switch (ev.t) {
      case 'box': this.drawBox(item, ev.b, false); break;
      case 'circle': this.drawBox(item, ev.b, true); break;
      case 'highlight': this.drawHighlight(item, ev.b); break;
      case 'arrow': this.drawArrow(item, ev); break;
      case 'label': this.drawLabel(item, ev); break;
      case 'step': this.drawStep(item, ev); break;
    }
  }

  // ---------- mapping ----------

  private px(p: AiPt): { x: number; y: number } {
    return {
      x: this.frame.x + (p[1] / 1000) * this.frame.width,
      y: this.frame.y + (p[0] / 1000) * this.frame.height,
    };
  }

  private rect(b: AiBox): SnipRect {
    const a = this.px([b[0], b[1]]);
    const z = this.px([b[2], b[3]]);
    return { x: a.x, y: a.y, width: Math.max(2, z.x - a.x), height: Math.max(2, z.y - a.y) };
  }

  // ---------- shapes ----------

  private el<K extends keyof SVGElementTagNameMap>(parent: Element, tag: K, attrs: Record<string, string | number>) {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    parent.appendChild(e);
    return e;
  }

  /** A shape drawn twice: a soft dark halo for contrast, then the colour stroke. */
  private stroked<K extends 'rect' | 'ellipse' | 'path'>(g: SVGGElement, tag: K, attrs: Record<string, string | number>) {
    this.el(g, tag, { ...attrs, class: 'halo draw', pathLength: 1 });
    return this.el(g, tag, { ...attrs, class: 'stroke draw', pathLength: 1 });
  }

  private drawBox(item: Item, b: AiBox, ellipse: boolean): void {
    const pad = 3;
    const r = this.rect(b);
    const x = r.x - pad, y = r.y - pad, w = r.width + pad * 2, h = r.height + pad * 2;
    if (ellipse) {
      // Slightly larger than the box so the ellipse encloses its corners' content.
      this.stroked(item.g, 'ellipse', { cx: x + w / 2, cy: y + h / 2, rx: (w / 2) * 1.08, ry: (h / 2) * 1.12 });
    } else {
      this.stroked(item.g, 'rect', { x, y, width: w, height: h, rx: 5 });
    }
    const text = item.ev.t === 'box' || item.ev.t === 'circle' ? item.ev.label : undefined;
    if (text) {
      // Above the top-left corner, or inside it when there's no room above.
      const above = y - 24 >= this.frame.y;
      this.placeLabel(item, text, { x, y: above ? y - 4 : y + 4 }, above ? 'above' : 'below');
    }
  }

  private drawHighlight(item: Item, b: AiBox): void {
    const r = this.rect(b);
    this.el(item.g, 'rect', { x: r.x - 2, y: r.y - 1, width: r.width + 4, height: r.height + 2, rx: 3, class: 'fill fade' });
  }

  private drawArrow(item: Item, ev: Extract<AiDrawing, { t: 'arrow' }>): void {
    const a = this.px(ev.from);
    const z = this.px(ev.to);
    const dx = z.x - a.x, dy = z.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // Gentle curve: control point pushed sideways from the midpoint.
    const bend = Math.min(40, len * 0.18);
    const c = { x: (a.x + z.x) / 2 - (dy / len) * bend, y: (a.y + z.y) / 2 + (dx / len) * bend };
    // Stop short of the target so the head's tip lands on it.
    const tx = z.x - c.x, ty = z.y - c.y, tl = Math.hypot(tx, ty) || 1;
    const ux = tx / tl, uy = ty / tl;
    const end = { x: z.x - ux * 6, y: z.y - uy * 6 };
    this.stroked(item.g, 'path', { d: `M${a.x},${a.y} Q${c.x},${c.y} ${end.x},${end.y}` });

    const head = 13, wing = 7;
    const bx = z.x - ux * head, by = z.y - uy * head;
    const pts = `${z.x},${z.y} ${bx - uy * wing},${by + ux * wing} ${bx + uy * wing},${by - ux * wing}`;
    this.el(item.g, 'polygon', { points: pts, class: 'head' });

    if (ev.label) this.placeLabel(item, ev.label, a, dy > 0 ? 'above' : 'below', true);
  }

  private drawLabel(item: Item, ev: Extract<AiDrawing, { t: 'label' }>): void {
    const p = this.px(ev.at);
    this.el(item.g, 'circle', { cx: p.x, cy: p.y, r: 4, class: 'dot pop' });
    this.placeLabel(item, ev.v, { x: p.x + 8, y: p.y }, 'middle');
  }

  private drawStep(item: Item, ev: Extract<AiDrawing, { t: 'step' }>): void {
    const p = this.px(ev.at);
    const g = this.el(item.g, 'g', { class: 'pop' });
    g.style.transformOrigin = `${p.x}px ${p.y}px`; // CSSOM, since the CSP blocks style attributes
    this.el(g, 'circle', { cx: p.x, cy: p.y, r: 13, class: 'badge' });
    const t = this.el(g, 'text', { x: p.x, y: p.y + 0.5, class: 'badge-text' });
    t.textContent = String(ev.n);
  }

  private placeLabel(
    item: Item,
    text: string,
    at: { x: number; y: number },
    anchor: 'above' | 'below' | 'middle',
    centred = false,
  ): void {
    const el = document.createElement('div');
    el.className = `ink-label ${anchor}${centred ? ' centred' : ''}`;
    el.textContent = text;
    el.dataset.id = item.ev.id;
    const name = colorName(item.ev);
    el.style.setProperty('--c', PALETTE[name] ?? PALETTE.accent);
    if (DARK_TEXT.has(name)) el.classList.add('dark-text');
    el.style.left = `${at.x}px`;
    el.style.top = `${at.y}px`;
    this.labels.appendChild(el);
    item.label = el;
    // Keep it on screen.
    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      if (r.right > window.innerWidth - 4) el.style.left = `${at.x - (r.right - window.innerWidth + 4)}px`;
      if (r.left < 4) el.style.left = `${at.x + (4 - r.left)}px`;
    });
  }
}

function colorName(ev: AiDrawing): string {
  return ('color' in ev && ev.color) || 'accent';
}

export function colorOf(ev: AiDrawing): string {
  return PALETTE[colorName(ev)] ?? PALETTE.accent;
}
