import { app, clipboard, globalShortcut, Menu, Notification, shell, Tray } from 'electron';
import { loadConfig, getConfigPath, Config } from './config';
import { createTrayIcon } from './icon';
import { OverlayManager, SnipResult } from './overlay';
import { runSelfTest } from './selftest';

// One SnipAI at a time; a second launch just starts a snip in the first one.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let tray: Tray | null = null;
  let overlays: OverlayManager | null = null;
  let config: Config;

  app.setAppUserModelId('com.snipai.app');

  app.on('second-instance', () => overlays?.open());

  // Living in the tray: closing every window must not quit the app.
  app.on('window-all-closed', () => {});

  app.on('before-quit', () => {
    OverlayManager.quitting = true;
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    overlays?.destroy();
  });

  app.whenReady().then(() => {
    config = loadConfig();
    overlays = new OverlayManager(handleSnip);
    createTray();
    if (process.env.SNIPAI_SELFTEST) {
      // Developer check only; doesn't register the hotkey.
      setTimeout(() => runSelfTest(overlays!, process.env.SNIPAI_SELFTEST!), 1500);
      return;
    }
    registerHotkey();
  });

  function startSnip(): void {
    overlays?.open().catch((err) => {
      console.error('Snip failed:', err);
      overlays?.close();
      notify('Snip failed', String(err?.message ?? err));
    });
  }

  function registerHotkey(): void {
    globalShortcut.unregisterAll();
    const ok = globalShortcut.register(config.hotkey, startSnip);
    if (!ok) {
      notify(
        'SnipAI hotkey unavailable',
        `${config.hotkey} is already used by another app. Use the tray icon, or change "hotkey" in config.json.`,
      );
    }
    updateTray(ok);
  }

  // Phase 1: the snip goes to the clipboard. Phase 2 replaces this with the
  // snip toolbar (copy / save / AI) shown next to the selection.
  function handleSnip(result: SnipResult): void {
    clipboard.writeImage(result.image);
    const { width, height } = result.rect;
    notify('Snip copied', `${width} × ${height} px copied to the clipboard.`);
  }

  function createTray(): void {
    tray = new Tray(createTrayIcon(32));
    tray.on('click', startSnip);
  }

  function updateTray(hotkeyOk: boolean): void {
    if (!tray) return;
    tray.setToolTip(hotkeyOk ? `SnipAI — ${config.hotkey} to snip` : 'SnipAI — click to snip');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: hotkeyOk ? `New snip\t${config.hotkey}` : 'New snip', click: startSnip },
        { type: 'separator' },
        {
          label: 'Open config file',
          click: () => shell.openPath(getConfigPath()),
        },
        {
          label: 'Reload config',
          click: () => {
            config = loadConfig();
            registerHotkey();
          },
        },
        { type: 'separator' },
        { label: 'Quit SnipAI', click: () => app.quit() },
      ]),
    );
  }

  function notify(title: string, body: string): void {
    if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
  }
}
