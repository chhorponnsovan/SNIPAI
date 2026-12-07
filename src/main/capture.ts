import { desktopCapturer, screen, Display, nativeImage, NativeImage } from 'electron';

export interface DisplayCapture {
  display: Display;
  /** Physical pixel size of the screenshot. */
  width: number;
  height: number;
  /** Raw pixels, 4 bytes per pixel, RGBA order, rows top to bottom. */
  rgba: Buffer;
}

interface NativeMonitor {
  x(): number;
  y(): number;
  width(): number;
  height(): number;
  captureImageSync(): { width: number; height: number; toRawSync(): Buffer };
}

// node-screenshots captures through the Windows graphics APIs in ~40 ms, versus
// 600–1000 ms for Electron's desktopCapturer. Fall back if it fails to load.
let nativeLib: { Monitor: { all(): NativeMonitor[] } } | null = null;
try {
  nativeLib = require('node-screenshots');
} catch (err) {
  console.warn('node-screenshots unavailable, using desktopCapturer:', err);
}

/**
 * Captures every connected display at its native (physical pixel) resolution.
 * Must be called while no SnipAI overlay is visible, or the overlay is captured too.
 */
export async function captureAllDisplays(): Promise<DisplayCapture[]> {
  if (nativeLib) {
    try {
      return captureNative(nativeLib.Monitor.all());
    } catch (err) {
      console.warn('Native capture failed, using desktopCapturer:', err);
    }
  }
  return captureWithElectron();
}

function captureNative(monitors: NativeMonitor[]): DisplayCapture[] {
  return screen.getAllDisplays().map((display) => {
    // Electron works in DIPs; native monitors report physical pixels.
    const phys = screen.dipToScreenRect(null, display.bounds);
    const monitor =
      monitors.find((m) => Math.abs(m.x() - phys.x) <= 2 && Math.abs(m.y() - phys.y) <= 2) ??
      monitors.find((m) => m.width() === phys.width && m.height() === phys.height);
    if (!monitor) throw new Error(`No native monitor matches display ${display.id}`);
    const img = monitor.captureImageSync();
    return { display, width: img.width, height: img.height, rgba: img.toRawSync() };
  });
}

async function captureWithElectron(): Promise<DisplayCapture[]> {
  const displays = screen.getAllDisplays();

  // desktopCapturer takes a single thumbnail size for every source, and fits each
  // screen inside it, so ask for the largest physical size of any display.
  let maxW = 0, maxH = 0;
  for (const d of displays) {
    maxW = Math.max(maxW, Math.round(d.size.width * d.scaleFactor));
    maxH = Math.max(maxH, Math.round(d.size.height * d.scaleFactor));
  }
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: maxW, height: maxH },
  });

  return displays.map((display, index) => {
    const source =
      sources.find((s) => s.display_id === String(display.id)) ?? sources[index] ?? sources[0];
    let image = source.thumbnail;
    const pw = Math.round(display.size.width * display.scaleFactor);
    const ph = Math.round(display.size.height * display.scaleFactor);
    const sz = image.getSize();
    if (sz.width !== pw || sz.height !== ph) image = image.resize({ width: pw, height: ph, quality: 'best' });
    const bgra = image.toBitmap();
    swapRedBlue(bgra);
    return { display, width: pw, height: ph, rgba: bgra };
  });
}

/** Swaps bytes 0 and 2 of every pixel in place (RGBA <-> BGRA). */
function swapRedBlue(buf: Buffer): void {
  for (let i = 0; i < buf.length; i += 4) {
    const t = buf[i];
    buf[i] = buf[i + 2];
    buf[i + 2] = t;
  }
}

/** Cuts a rectangle out of a capture and returns it as a NativeImage. */
export function cropCapture(
  cap: DisplayCapture,
  rect: { x: number; y: number; width: number; height: number },
): NativeImage {
  const out = Buffer.alloc(rect.width * rect.height * 4);
  const rowBytes = rect.width * 4;
  for (let row = 0; row < rect.height; row++) {
    const src = ((rect.y + row) * cap.width + rect.x) * 4;
    cap.rgba.copy(out, row * rowBytes, src, src + rowBytes);
  }
  swapRedBlue(out); // NativeImage bitmaps are BGRA on Windows
  return nativeImage.createFromBitmap(out, { width: rect.width, height: rect.height });
}

export interface WindowRect {
  title: string;
  app: string;
  /** Window bounds in DIPs, in Electron's screen coordinate space. */
  bounds: { x: number; y: number; width: number; height: number };
}

interface NativeWindow {
  title(): string;
  appName(): string;
  pid(): number;
  x(): number;
  y(): number;
  width(): number;
  height(): number;
  z(): number;
  isMinimized(): boolean;
}

/**
 * Visible top-level windows, topmost first, for the "Window" snip mode.
 * Returns an empty list if the native library isn't available.
 */
export function listWindows(): WindowRect[] {
  const lib = nativeLib as unknown as { Window?: { all(): NativeWindow[] } } | null;
  if (!lib?.Window) return [];
  try {
    return lib.Window.all()
      .filter((w) => !w.isMinimized() && w.width() > 40 && w.height() > 20 && w.pid() !== process.pid)
      .sort((a, b) => b.z() - a.z())
      .map((w) => ({
        title: w.title(),
        app: w.appName(),
        bounds: screen.screenToDipRect(null, { x: w.x(), y: w.y(), width: w.width(), height: w.height() }),
      }));
  } catch (err) {
    console.warn('Window listing failed:', err);
    return [];
  }
}
