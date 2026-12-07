// Snip overlay for one display: frozen screenshot, region/window/full-screen
// selection, move and resize handles, and the action toolbar.

type Mode = 'rect' | 'window' | 'full';
type Phase = 'idle' | 'drawing' | 'editing';
type Handle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
interface Point { x: number; y: number; }

type DragOp =
  | { kind: 'new'; start: Point }
  | { kind: 'move'; start: Point; orig: SnipRect }
  | { kind: 'resize'; handle: Handle; start: Point; orig: SnipRect };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const shot = $<HTMLCanvasElement>('shot');
const shotCtx = shot.getContext('2d')!;
const canvas = $<HTMLCanvasElement>('dim');
const ctx = canvas.getContext('2d')!;
const selEl = $<HTMLDivElement>('selection');
const sizeLabel = $<HTMLDivElement>('size');
const toolbar = $<HTMLDivElement>('toolbar');
const aiPanel = $<HTMLDivElement>('ai-panel');
const hint = $<HTMLDivElement>('hint');
const aiButton = toolbar.querySelector<HTMLButtonElement>('[data-cmd="ai"]')!;

const DIM = 'rgba(0, 0, 0, 0.45)';
const MIN_SIZE = 4; // smaller drags count as a stray click
const GAP = 8; // space between the selection and the toolbar

let mode: Mode = 'rect';
let phase: Phase = 'idle';
let sel: SnipRect | null = null;
let drag: DragOp | null = null;
let windows: SnipRect[] = [];
let hoverWin: SnipRect | null = null;
let scale = 1; // physical pixels per CSS pixel

// ---------- geometry ----------

const W = () => window.innerWidth;
const H = () => window.innerHeight;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));

function rectFrom(a: Point, b: Point): SnipRect {
  const x1 = clamp(a.x, 0, W()), y1 = clamp(a.y, 0, H());
  const x2 = clamp(b.x, 0, W()), y2 = clamp(b.y, 0, H());
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

function contains(r: SnipRect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

function windowAt(p: Point): SnipRect | null {
  return windows.find((w) => contains(w, p)) ?? null; // list is topmost first
}

function resized(op: Extract<DragOp, { kind: 'resize' }>, p: Point): SnipRect {
  const { orig, handle } = op;
  let x1 = orig.x, y1 = orig.y, x2 = orig.x + orig.width, y2 = orig.y + orig.height;
  const dx = p.x - op.start.x, dy = p.y - op.start.y;
  if (handle.includes('w')) x1 += dx;
  if (handle.includes('e')) x2 += dx;
  if (handle.includes('n')) y1 += dy;
  if (handle.includes('s')) y2 += dy;
  return rectFrom({ x: x1, y: y1 }, { x: x2, y: y2 });
}

function moved(op: Extract<DragOp, { kind: 'move' }>, p: Point): SnipRect {
  const { orig } = op;
  return {
    ...orig,
    x: clamp(orig.x + p.x - op.start.x, 0, W() - orig.width),
    y: clamp(orig.y + p.y - op.start.y, 0, H() - orig.height),
  };
}

// ---------- rendering ----------

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(W() * dpr);
  canvas.height = Math.round(H() * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  render();
}

function render(): void {
  ctx.clearRect(0, 0, W(), H());
  ctx.fillStyle = DIM;
  ctx.fillRect(0, 0, W(), H());

  const hole = sel ?? (phase === 'idle' && mode === 'window' ? hoverWin : null);
  if (hole && hole.width > 0 && hole.height > 0) {
    ctx.clearRect(hole.x, hole.y, hole.width, hole.height);
    ctx.lineWidth = sel ? 1 : 2;
    ctx.strokeStyle = sel ? '#ffffff' : getComputedStyle(document.documentElement).getPropertyValue('--accent');
    const inset = ctx.lineWidth / 2;
    ctx.strokeRect(hole.x + inset, hole.y + inset, hole.width - ctx.lineWidth, hole.height - ctx.lineWidth);
  }

  // Selection frame (handles) follows the selection.
  if (sel) {
    selEl.hidden = false;
    Object.assign(selEl.style, {
      left: `${sel.x}px`, top: `${sel.y}px`, width: `${sel.width}px`, height: `${sel.height}px`,
    });
  } else {
    selEl.hidden = true;
  }

  updateSizeLabel();
  placeToolbar();
}

function updateSizeLabel(): void {
  if (!sel || sel.width === 0) {
    sizeLabel.hidden = true;
    return;
  }
  sizeLabel.hidden = false;
  sizeLabel.textContent = `${Math.round(sel.width * scale)} × ${Math.round(sel.height * scale)}`;
  const labelH = 22;
  const top = sel.y - labelH - 6 >= 0 ? sel.y - labelH - 6 : sel.y + 6;
  sizeLabel.style.left = `${clamp(sel.x, 4, W() - sizeLabel.offsetWidth - 4)}px`;
  sizeLabel.style.top = `${top}px`;
}

/** Below the selection, else above it, else inside its bottom edge; centred and kept on screen. */
function placeToolbar(): void {
  const show = phase === 'editing' && sel !== null;
  toolbar.hidden = !show;
  if (!show) {
    aiPanel.hidden = true;
    return;
  }
  const r = sel!;
  const tw = toolbar.offsetWidth, th = toolbar.offsetHeight;
  let top = r.y + r.height + GAP;
  if (top + th > H() - 4) top = r.y - th - GAP;
  if (top < 4) top = r.y + r.height - th - GAP;
  top = clamp(top, 4, H() - th - 4);
  const left = clamp(r.x + r.width / 2 - tw / 2, 4, W() - tw - 4);
  toolbar.style.left = `${left}px`;
  toolbar.style.top = `${top}px`;

  if (!aiPanel.hidden) {
    const pw = aiPanel.offsetWidth, ph = aiPanel.offsetHeight;
    const below = top + th + GAP;
    const pTop = below + ph <= H() - 4 ? below : top - ph - GAP;
    aiPanel.style.left = `${clamp(left, 4, W() - pw - 4)}px`;
    aiPanel.style.top = `${clamp(pTop, 4, H() - ph - 4)}px`;
  }
}

function setPhase(p: Phase): void {
  phase = p;
  document.body.classList.toggle('drawing', p === 'drawing');
  document.body.classList.toggle('editing', p === 'editing');
  if (p !== 'editing') setAiOpen(false);
  render();
}

function setMode(m: Mode): void {
  mode = m;
  document.body.classList.toggle('mode-window', m === 'window');
  for (const b of document.querySelectorAll<HTMLButtonElement>('.btn.mode')) {
    b.setAttribute('aria-pressed', String(b.dataset.mode === m));
  }
  if (m === 'full') {
    select({ x: 0, y: 0, width: W(), height: H() });
    return;
  }
  hoverWin = null;
  hint.innerHTML = m === 'window'
    ? 'Click a window to snip · <kbd>Esc</kbd> to cancel'
    : 'Drag to snip · <kbd>Esc</kbd> to cancel';
  if (phase !== 'editing') render();
}

/** Make `r` the finished selection and show the toolbar. */
function select(r: SnipRect): void {
  window.snip.selectionStarted(); // other displays drop their selections
  sel = r;
  setPhase('editing');
  toolbar.querySelector<HTMLButtonElement>('[data-cmd="copy"]')?.focus({ preventScroll: true });
}

function clearSelection(): void {
  drag = null;
  sel = null;
  hoverWin = null;
  setPhase('idle');
}

function setAiOpen(open: boolean): void {
  aiPanel.hidden = !open;
  aiButton.setAttribute('aria-expanded', String(open));
  if (open) placeToolbar();
}

// ---------- commands ----------

function run(cmd: string | undefined): void {
  switch (cmd) {
    case 'cancel': window.snip.cancel(); break;
    case 'copy': if (sel) window.snip.action('copy', sel); break;
    case 'save': if (sel) window.snip.action('save', sel); break;
    case 'ai': if (sel) setAiOpen(aiPanel.hidden); break;
  }
}

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-cmd]')) {
  b.addEventListener('click', () => run(b.dataset.cmd));
}
for (const b of document.querySelectorAll<HTMLButtonElement>('.btn.mode')) {
  b.addEventListener('click', () => setMode(b.dataset.mode as Mode));
}

// ---------- pointer ----------

const isUi = (t: EventTarget | null) => t instanceof Element && !!t.closest('.bar');

window.addEventListener('pointerdown', (e) => {
  if (isUi(e.target)) return;
  const p = { x: e.clientX, y: e.clientY };

  if (e.button === 2) {
    // Right-click: drop the drag or selection, or cancel if there's none.
    if (drag || sel) clearSelection();
    else window.snip.cancel();
    return;
  }
  if (e.button !== 0) return;

  const handle = (e.target as Element).closest<HTMLElement>('.handle')?.dataset.h as Handle | undefined;
  if (phase === 'editing' && sel) {
    if (handle) {
      drag = { kind: 'resize', handle, start: p, orig: { ...sel } };
    } else if (contains(sel, p)) {
      drag = { kind: 'move', start: p, orig: { ...sel } };
    }
    if (drag) {
      canvas.setPointerCapture(e.pointerId);
      setAiOpen(false);
      return;
    }
  }

  if (mode === 'window') {
    const w = windowAt(p);
    if (w) select({ ...w });
    return;
  }
  if (mode === 'full') {
    select({ x: 0, y: 0, width: W(), height: H() });
    return;
  }

  // Rectangle mode: start a new selection.
  canvas.setPointerCapture(e.pointerId);
  window.snip.selectionStarted();
  drag = { kind: 'new', start: p };
  sel = { ...p, width: 0, height: 0 };
  setPhase('drawing');
});

window.addEventListener('pointermove', (e) => {
  const p = { x: e.clientX, y: e.clientY };
  if (!drag) {
    if (phase === 'idle' && mode === 'window') {
      const w = windowAt(p);
      if (w !== hoverWin) {
        hoverWin = w;
        render();
      }
    }
    return;
  }
  if (drag.kind === 'new') sel = rectFrom(drag.start, p);
  else if (drag.kind === 'move') sel = moved(drag, p);
  else sel = resized(drag, p);
  render();
});

window.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !drag) return;
  const op = drag;
  drag = null;
  if (op.kind === 'new') {
    if (!sel || sel.width < MIN_SIZE || sel.height < MIN_SIZE) clearSelection();
    else select(sel);
    return;
  }
  // Resizing can collapse the box; keep it at least a few pixels.
  if (sel && (sel.width < MIN_SIZE || sel.height < MIN_SIZE)) {
    sel = { ...sel, width: Math.max(sel.width, MIN_SIZE), height: Math.max(sel.height, MIN_SIZE) };
  }
  render();
});

window.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------- keyboard ----------

window.addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase();
  if (e.key === 'Escape') {
    if (!aiPanel.hidden) setAiOpen(false);
    else window.snip.cancel();
    return;
  }
  if (e.ctrlKey && key === 'c') return run('copy');
  if (e.ctrlKey && key === 's') { e.preventDefault(); return run('save'); }
  if (e.ctrlKey || e.altKey || e.metaKey) return;

  if (phase === 'editing' && sel && e.key.startsWith('Arrow')) {
    // Arrows nudge the selection; Shift moves 10 px.
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const [dx, dy] = deltas[e.key] ?? [0, 0];
    sel = { ...sel, x: clamp(sel.x + dx, 0, W() - sel.width), y: clamp(sel.y + dy, 0, H() - sel.height) };
    render();
    return;
  }
  if (key === 'enter' && phase === 'editing') {
    // Enter on a focused toolbar button activates that button instead.
    if (!(document.activeElement instanceof HTMLButtonElement)) run('copy');
    return;
  }
  if (key === 'a' && phase === 'editing') return run('ai');
  if (key === 'r') setMode('rect');
  if (key === 'w') setMode('window');
  if (key === 'f') setMode('full');
});

window.addEventListener('resize', resizeCanvas);

// ---------- lifecycle ----------

window.snip.onShow(({ rgba, width, height, windows: wins, hasCursor }) => {
  document.body.classList.remove('ready');
  document.body.classList.toggle('has-cursor', hasCursor);
  // The screenshot canvas holds physical pixels; CSS stretches it to the window.
  shot.width = width;
  shot.height = height;
  const pixels = new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength);
  shotCtx.putImageData(new ImageData(pixels, width, height), 0, 0);
  scale = width / W() || window.devicePixelRatio || 1;
  windows = wins;
  clearSelection();
  setMode(mode === 'full' ? 'rect' : mode); // full screen is a one-shot, not a sticky mode
  resizeCanvas();
  document.body.classList.add('ready');

  // Wait for a frame to paint so the window never flashes an old screenshot.
  // Hidden windows may not run animation frames, so a timeout backs it up.
  let sent = false;
  const sendReady = () => {
    if (!sent) {
      sent = true;
      window.snip.ready();
    }
  };
  requestAnimationFrame(() => requestAnimationFrame(sendReady));
  setTimeout(sendReady, 50);
});

window.snip.onClearSelection(clearSelection);

window.snip.onReset(() => {
  clearSelection();
  document.body.classList.remove('ready');
  // Drop the pixels so a stale screenshot is never shown or kept in memory.
  shot.width = 1;
  shot.height = 1;
  windows = [];
});

resizeCanvas();

export {};
