# SnipAI

Snip part of the screen, then ask AI about it, with the answer drawn on top of the snip.

**Status: phase 1.** Tray app, global hotkey, instant freeze-frame capture on every monitor, and region selection. A finished snip is copied to the clipboard. The snip toolbar and the ✦ AI button come next.

## Run

```powershell
npm install
npm start
```

SnipAI lives in the system tray (blue icon). Then:

- **Alt+Shift+S** or a left-click on the tray icon starts a snip.
- **Drag** to select. The snip is copied to the clipboard.
- **Esc** or **right-click** cancels.

The default hotkey avoids Ctrl+Shift+S because that is "Save As" in many apps. To change it, open the tray menu, choose **Open config file**, edit `"hotkey"` (an [Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator)), then choose **Reload config**.

## How it works

| File | Role |
| --- | --- |
| `src/main/main.ts` | App entry point: single instance, tray, hotkey |
| `src/main/overlay.ts` | One pre-loaded overlay window per display, shown on demand; maps the selection to physical pixels |
| `src/main/capture.ts` | Screen capture with `node-screenshots` (about 50 ms), falling back to Electron's `desktopCapturer` (about 800 ms) |
| `src/main/preload.ts` | The small IPC bridge the overlay page can use |
| `src/renderer/overlay.*` | Frozen screenshot, dimming, the selection rectangle and its size label |

The raw pixels go straight to the overlay canvas with no PNG step, so the screen freezes in about 100–150 ms.

## Self-test

This opens the overlay, simulates a drag, checks the clipboard result and timing, and writes `selftest.json` plus screenshots to a folder:

```powershell
npm run build; $env:SNIPAI_SELFTEST = "$env:TEMP\snipai-test"; mkdir $env:SNIPAI_SELFTEST -Force; .\node_modules\electron\dist\electron.exe .
```

It flashes the overlay on screen for about a second and replaces your clipboard contents.
