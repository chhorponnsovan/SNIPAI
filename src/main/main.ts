import { app, clipboard, dialog, globalShortcut, Menu, Notification, shell, Tray } from 'electron';
import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig, saveConfig, getConfigPath, Config } from './config';
import { createTrayIcon } from './icon';
import { OverlayManager, SnipResult } from './overlay';
import { AiService, forgetKey } from './ai';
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
    const ai = new AiService(
      () => config,
      (model) => {
        config = { ...config, model };
        saveConfig(config);
      },
      (sender, rect) => overlays!.crop(sender, rect),
    );
    overlays.onClose = (id) => ai.reset(id);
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

  async function handleSnip(result: SnipResult): Promise<void> {
    if (result.action === 'copy') {
      clipboard.writeImage(result.image);
      return;
    }
    if (result.action === 'save') await saveSnip(result);
  }

  async function saveSnip(result: SnipResult): Promise<void> {
    const dir = join(app.getPath('pictures'), 'Screenshots');
    mkdirSync(dir, { recursive: true });
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Save snip',
      defaultPath: join(dir, `SnipAI ${timestamp()}.png`),
      filters: [
        { name: 'PNG image', extensions: ['png'] },
        { name: 'JPEG image', extensions: ['jpg', 'jpeg'] },
      ],
    });
    if (canceled || !filePath) return;
    const isJpeg = /\.jpe?g$/i.test(filePath);
    try {
      await writeFile(filePath, isJpeg ? result.image.toJPEG(92) : result.image.toPNG());
    } catch (err) {
      notify('Could not save snip', String((err as Error).message ?? err));
    }
  }

  function timestamp(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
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
          label: 'Forget Gemini API key',
          click: () => {
            forgetKey();
            notify('Gemini key removed', 'SnipAI will ask for a key the next time you use Ask AI.');
          },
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
