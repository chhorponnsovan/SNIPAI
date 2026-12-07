# SnipAI

Snip part of the screen, then ask AI about it, with the answer drawn on top of the snip.

**Status: phase 2.** Tray app, global hotkey, instant freeze-frame capture on every monitor, and a toolbar in the style of the Windows Snipping Tool. The ✦ Ask AI button is in place; Gemini answers with drawings come in phase 3. An Android app (Flutter) is in progress in `android_app/`.

## Run

```powershell
npm install
npm start
```

SnipAI lives in the system tray (blue icon). **Alt+Shift+S** or a left-click on the icon starts a snip.

| While snipping | |
| --- | --- |
| Drag | Rectangle snip |
| **R** / **W** / **F** or the top bar | Rectangle, Window or Full-screen mode |
| Drag inside the selection | Move it (arrow keys nudge it; Shift+arrow moves 10 px) |
| Drag a handle | Resize it |
| **Ctrl+C** or **Enter** | Copy to the clipboard |
| **Ctrl+S** | Save as PNG or JPEG (defaults to Pictures\Screenshots) |
| **A** | Ask AI |
| **Esc** / right-click | Close the AI panel, clear the selection, or cancel |

The default hotkey avoids Ctrl+Shift+S because that is "Save As" in many apps. To change it, open the tray menu, choose **Open config file**, edit `"hotkey"` (an [Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator)), then choose **Reload config**.

## How it works

| File | Role |
| --- | --- |
| `src/main/main.ts` | App entry point: single instance, tray, hotkey |
| `src/main/overlay.ts` | One pre-loaded overlay window per display, shown on demand; maps the selection to physical pixels |
| `src/main/capture.ts` | Screen capture with `node-screenshots` (about 50 ms), falling back to Electron's `desktopCapturer` (about 800 ms). Also lists windows for Window mode. |
| `src/main/preload.ts` | The small IPC bridge the overlay page can use |
| `src/renderer/overlay.*` | Frozen screenshot, the mode bar, selection with move and resize, and the action toolbar |
| `docs/ai-protocol.md` | The Gemini request and drawing-reply format shared with the Android app |

The raw pixels go straight to the overlay canvas with no PNG step, so the screen freezes in about 100–150 ms.

## Self-test

This drives the overlay with simulated input (drag, move, resize, Ask AI, Copy, Window mode with Ctrl+C, Esc), checks the results and timing, and writes `selftest.json` plus screenshots to a folder:

```powershell
npm run build; $env:SNIPAI_SELFTEST = "$env:TEMP\snipai-test"; mkdir $env:SNIPAI_SELFTEST -Force; .\node_modules\electron\dist\electron.exe .
```

It flashes the overlay on screen for about a second and replaces your clipboard contents.
