import { BrowserWindow, ipcMain, screen, Display, NativeImage, IpcMainEvent } from 'electron';
import { join } from 'node:path';
import { captureAllDisplays, cropCapture, DisplayCapture } from './capture';

export interface SnipResult {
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
    ipcMain.on('overlay:selected', (e, rect) => this.handleSelected(e, rect));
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
    }
  }

  private broadcastExcept(senderId: number, channel: string): void {
    for (const { win } of this.overlays.values()) {
      if (win.webContents.id !== senderId) win.webContents.send(channel);
    }
  }

  private handleSelected(e: IpcMainEvent, rect: { x: number; y: number; width: number; height: number }): void {
    const entry = [...this.overlays.values()].find((o) => o.win.webContents.id === e.sender.id);
    const cap = entry?.capture;
    if (!entry || !cap) return this.close();

    // Map CSS pixels in the window to physical pixels in the screenshot.
    const img = { width: cap.width, height: cap.height };
    const sx = img.width / entry.display.bounds.width;
    const sy = img.height / entry.display.bounds.height;
    const px = {
      x: Math.max(0, Math.round(rect.x * sx)),
      y: Math.max(0, Math.round(rect.y * sy)),
      width: Math.round(rect.width * sx),
      height: Math.round(rect.height * sy),
    };
    px.width = Math.max(1, Math.min(px.width, img.width - px.x));
    px.height = Math.max(1, Math.min(px.height, img.height - px.y));

    const cropped = cropCapture(cap, px);
    const display = entry.display;
    this.close();
    this.onSnip({ image: cropped, display, rect: px });
  }

  destroy(): void {
    for (const { win } of this.overlays.values()) win.destroy();
    this.overlays.clear();
  }
}
