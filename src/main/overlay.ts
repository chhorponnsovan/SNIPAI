import { BrowserWindow, ipcMain, screen, Display, NativeImage, IpcMainEvent, WebContents } from 'electron';
import { join } from 'node:path';
import { captureAllDisplays, cropCapture, DisplayCapture, listWindows, WindowRect } from './capture';

export type SnipAction = 'copy' | 'save';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnipResult {
  action: SnipAction;
  image: NativeImage;
  display: Display;
  /** Selection in physical pixels of that display. */
  rect: { x: number; y: number; width: number; height: number };
}

interface OverlayEntry {
  win: BrowserWindow;
  display: Display;
  /** Resolves once the overlay page has loaded and can receive messages. */
  loaded: Promise<void>;
  capture?: DisplayCapture;
}

/**
 * Keeps one hidden, pre-loaded overlay window per display so a snip opens
 * instantly, and rebuilds them when monitors are added, removed or rescaled.
 */
export class OverlayManager {
  /** Set by the app right before quitting so overlay windows may really close. */
  static quitting = false;
  private overlays = new Map<number, OverlayEntry>(); // key: display id
  private active = false;
  /** How long the last open() took, for the self-test. */
  timings: Record<string, number> = {};
  private onSnip: (r: SnipResult) => void;
  /** Called with each overlay's webContents id when the snip closes. */
  onClose: (webContentsId: number) => void = () => {};

  constructor(onSnip: (r: SnipResult) => void) {
    this.onSnip = onSnip;
    this.rebuild();
    // Metrics change often (e.g. taskbar auto-hide), so rebuild at most once per burst.
    let timer: NodeJS.Timeout | undefined;
    const scheduleRebuild = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.rebuild(), 500);
    };
    screen.on('display-added', scheduleRebuild);
    screen.on('display-removed', scheduleRebuild);
    screen.on('display-metrics-changed', scheduleRebuild);

    ipcMain.on('overlay:selection-start', (e) => this.broadcastExcept(e.sender.id, 'overlay:clear-selection'));
    ipcMain.on('overlay:cancel', () => this.close());
    ipcMain.on('overlay:action', (e, msg: { action: SnipAction; rect: Rect; withInk?: boolean }) =>
      this.handleAction(e, msg).catch((err) => console.error('Snip action failed:', err)),
    );
  }

  get isActive(): boolean {
    return this.active;
  }

  windowFor(displayId: number): BrowserWindow | undefined {
    return this.overlays.get(displayId)?.win;
  }

  private rebuild(): void {
    if (this.active) this.close();
    for (const { win } of this.overlays.values()) win.destroy();
    this.overlays.clear();
    for (const display of screen.getAllDisplays()) {
      const win = this.createWindow(display);
      const loaded = new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve()));
      this.overlays.set(display.id, { win, display, loaded });
    }
  }

  private createWindow(display: Display): BrowserWindow {
    const win = new BrowserWindow({
      ...display.bounds,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      enableLargerThanScreen: true,
      backgroundColor: '#000000',
      webPreferences: {
        preload: join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true);
    win.loadFile(join(__dirname, '..', 'renderer', 'overlay.html'));
    // Never let a hidden overlay window keep the app from quitting, or close for real.
    win.on('close', (e) => {
      if (!OverlayManager.quitting) {
        e.preventDefault();
        this.close();
      }
    });
    return win;
  }

  /** Freeze the screen and show the selection overlay on every display. */
  async open(): Promise<void> {
    if (this.active) return;
    this.active = true;

    const t0 = Date.now();
    // List windows in the same instant as the capture so they match the frozen image.
    const windows = listWindows();
    const captures = await captureAllDisplays();
    this.timings = { captureMs: Date.now() - t0 };
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

    const shown = captures.map(async (cap) => {
      const { display } = cap;
      const entry = this.overlays.get(display.id);
      if (!entry) return;
      await entry.loaded;
      entry.capture = cap;
      entry.display = display;
      const { win } = entry;

      return new Promise<void>((resolve) => {
        const onReady = (e: IpcMainEvent) => {
          if (e.sender.id !== win.webContents.id) return;
          ipcMain.removeListener('overlay:ready', onReady);
          if (!this.active) return resolve();
          // Setting bounds twice works around Windows resizing a window
          // against the wrong monitor's DPI when monitors have mixed scaling.
          win.setBounds(display.bounds);
          win.showInactive();
          win.setBounds(display.bounds);
          resolve();
        };
        ipcMain.on('overlay:ready', onReady);
        win.webContents.send('overlay:show', {
          rgba: cap.rgba,
          width: cap.width,
          height: cap.height,
          displayId: display.id,
          windows: windowsOnDisplay(windows, display),
          hasCursor: display.id === cursorDisplay.id,
        });
      });
    });

    await Promise.all(shown);
    this.timings.totalMs = Date.now() - t0;
    if (!this.active) return;
    // Give keyboard focus (for Esc) to the overlay under the cursor.
    const focusWin = this.overlays.get(cursorDisplay.id)?.win;
    focusWin?.focus();
    focusWin?.webContents.focus();
  }

  close(): void {
    if (!this.active) return;
    this.active = false;
    for (const entry of this.overlays.values()) {
      entry.win.hide();
      entry.win.webContents.send('overlay:reset');
      entry.capture = undefined;
      this.onClose(entry.win.webContents.id);
    }
  }

  private broadcastExcept(senderId: number, channel: string): void {
    for (const { win } of this.overlays.values()) {
      if (win.webContents.id !== senderId) win.webContents.send(channel);
    }
  }

  /** The snip image for a CSS-pixel rect in the given overlay, or null if it's gone. */
  crop(sender: WebContents, rect: Rect): NativeImage | null {
    const entry = [...this.overlays.values()].find((o) => o.win.webContents.id === sender.id);
    if (!entry?.capture) return null;
    return cropCapture(entry.capture, this.toPhysical(entry, rect));
  }

  private toPhysical(entry: OverlayEntry, rect: Rect): Rect {
    const cap = entry.capture!;
    const sx = cap.width / entry.display.bounds.width;
    const sy = cap.height / entry.display.bounds.height;
    const px = {
      x: Math.max(0, Math.round(rect.x * sx)),
      y: Math.max(0, Math.round(rect.y * sy)),
      width: Math.round(rect.width * sx),
      height: Math.round(rect.height * sy),
    };
    px.width = Math.max(1, Math.min(px.width, cap.width - px.x));
    px.height = Math.max(1, Math.min(px.height, cap.height - px.y));
    return px;
  }

  private async handleAction(
    e: IpcMainEvent,
    { action, rect, withInk }: { action: SnipAction; rect: Rect; withInk?: boolean },
  ): Promise<void> {
    const entry = [...this.overlays.values()].find((o) => o.win.webContents.id === e.sender.id);
    const cap = entry?.capture;
    if (!entry || !cap) return this.close();

    if (withInk) {
      // The page has hidden its UI so only the snip and the AI drawings show:
      // capture that part of the window itself, at full device resolution.
      const r = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
      const image = await entry.win.webContents.capturePage(r);
      const display = entry.display;
      this.close();
      this.onSnip({ action, image, display, rect: this.toPhysicalFrom(cap, display, rect) });
      return;
    }

    const px = this.toPhysical(entry, rect);
    const cropped = cropCapture(cap, px);
    const display = entry.display;
    this.close();
    this.onSnip({ action, image: cropped, display, rect: px });
  }

  private toPhysicalFrom(cap: DisplayCapture, display: Display, rect: Rect): Rect {
    const sx = cap.width / display.bounds.width;
    return {
      x: Math.round(rect.x * sx),
      y: Math.round(rect.y * sx),
      width: Math.round(rect.width * sx),
      height: Math.round(rect.height * sx),
    };
  }

  destroy(): void {
    for (const { win } of this.overlays.values()) win.destroy();
    this.overlays.clear();
  }
}

/**
 * Windows that overlap a display, as rects relative to that display's top-left
 * corner and clipped to it, topmost first.
 */
function windowsOnDisplay(windows: WindowRect[], display: Display): Rect[] {
  const d = display.bounds;
  const out: Rect[] = [];
  for (const w of windows) {
    const x1 = Math.max(w.bounds.x, d.x);
    const y1 = Math.max(w.bounds.y, d.y);
    const x2 = Math.min(w.bounds.x + w.bounds.width, d.x + d.width);
    const y2 = Math.min(w.bounds.y + w.bounds.height, d.y + d.height);
    if (x2 - x1 < 8 || y2 - y1 < 8) continue;
    out.push({ x: x1 - d.x, y: y1 - d.y, width: x2 - x1, height: y2 - y1 });
  }
  return out;
}
