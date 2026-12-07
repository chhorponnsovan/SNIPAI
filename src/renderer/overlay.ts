// Region selection over a frozen screenshot of one display.

const shot = document.getElementById('shot') as HTMLCanvasElement;
const shotCtx = shot.getContext('2d')!;
const canvas = document.getElementById('dim') as HTMLCanvasElement;
const sizeLabel = document.getElementById('size') as HTMLDivElement;
const ctx = canvas.getContext('2d')!;

const DIM = 'rgba(0, 0, 0, 0.45)';
const BORDER = '#ffffff';
const MIN_SIZE = 4; // smaller drags count as a stray click

let scale = 1; // physical pixels per CSS pixel of this display's screenshot
let dragStart: { x: number; y: number } | null = null;
let sel: SnipRect | null = null;

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}

function draw(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = DIM;
  ctx.fillRect(0, 0, w, h);
  if (!sel || sel.width === 0 || sel.height === 0) return;

  ctx.clearRect(sel.x, sel.y, sel.width, sel.height);
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 1;
  ctx.strokeRect(sel.x + 0.5, sel.y + 0.5, sel.width - 1, sel.height - 1);
}

function updateSizeLabel(): void {
  if (!sel) {
    sizeLabel.hidden = true;
    return;
  }
  sizeLabel.hidden = false;
  sizeLabel.textContent = `${Math.round(sel.width * scale)} × ${Math.round(sel.height * scale)}`;
  // Sit just above the selection, or inside it when there's no room above.
  const labelH = 22;
  const top = sel.y - labelH - 6 >= 0 ? sel.y - labelH - 6 : sel.y + 6;
  sizeLabel.style.left = `${Math.min(sel.x, window.innerWidth - sizeLabel.offsetWidth - 4)}px`;
  sizeLabel.style.top = `${top}px`;
}

function clearSelection(): void {
  dragStart = null;
  sel = null;
  document.body.classList.remove('selecting');
  updateSizeLabel();
  draw();
}

function rectFrom(a: { x: number; y: number }, b: { x: number; y: number }): SnipRect {
  const clampX = (v: number) => Math.max(0, Math.min(v, window.innerWidth));
  const clampY = (v: number) => Math.max(0, Math.min(v, window.innerHeight));
  const x1 = clampX(a.x), y1 = clampY(a.y), x2 = clampX(b.x), y2 = clampY(b.y);
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

window.addEventListener('pointerdown', (e) => {
  if (e.button === 2) {
    // Right-click: drop the current drag, or cancel if there isn't one.
    if (dragStart) clearSelection();
    else window.snip.cancel();
    return;
  }
  if (e.button !== 0) return;
  (e.target as Element).setPointerCapture?.(e.pointerId);
  dragStart = { x: e.clientX, y: e.clientY };
  sel = { x: e.clientX, y: e.clientY, width: 0, height: 0 };
  document.body.classList.add('selecting');
  window.snip.selectionStarted();
  draw();
});

window.addEventListener('pointermove', (e) => {
  if (!dragStart) return;
  sel = rectFrom(dragStart, { x: e.clientX, y: e.clientY });
  draw();
  updateSizeLabel();
});

window.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !dragStart) return;
  const rect = rectFrom(dragStart, { x: e.clientX, y: e.clientY });
  dragStart = null;
  if (rect.width < MIN_SIZE || rect.height < MIN_SIZE) {
    clearSelection();
    return;
  }
  window.snip.selected(rect);
});

window.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.snip.cancel();
});

window.addEventListener('resize', resizeCanvas);

window.snip.onShow(({ rgba, width, height }) => {
  clearSelection();
  document.body.classList.remove('ready');
  // The screenshot canvas holds physical pixels; CSS stretches it to the window.
  shot.width = width;
  shot.height = height;
  const pixels = new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength);
  shotCtx.putImageData(new ImageData(pixels, width, height), 0, 0);
  scale = width / window.innerWidth || window.devicePixelRatio || 1;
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
});

resizeCanvas();

export {};
