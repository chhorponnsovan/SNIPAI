# SnipAI

Snip part of the screen, then ask AI about it, with the answer drawn on top of the snip.

**Status: phase 3.** Tray app, global hotkey, instant freeze-frame capture on every monitor, a toolbar in the style of the Windows Snipping Tool, and **✦ Ask AI**. Gemini answers about the snip and draws on it live: boxes, arrows, highlights, labels and numbered steps. The Android app (Flutter) is in [`android_app/`](android_app/README.md): share a screenshot to it and it answers and draws the same way.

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
| **A** | Ask AI (then type, or pick Explain / What's wrong? / Solve / Translate / Summarize) |
| **D** | Show or hide the AI's drawings |
| **Esc** | Stop the answer, then hide the AI panel, then cancel |
| Right-click | Clear the selection, or cancel |

The default hotkey avoids Ctrl+Shift+S because that is "Save As" in many apps. To change it, open the tray menu, choose **Open config file**, edit `"hotkey"` (an [Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator)), then choose **Reload config**.

## Ask AI

The first time you click **✦ Ask AI**, SnipAI asks for a Gemini API key. You can get one for free from [Google AI Studio](https://aistudio.google.com/apikey). SnipAI checks the key, then stores it encrypted with Windows' own protection (`safeStorage`) in `%APPDATA%\snipai\gemini-key.bin`. To remove it, use **Forget Gemini API key** in the tray menu.

- The answer streams into the panel next to the snip, and the drawings animate onto the snip as they arrive. Numbered chips in the text match the drawings; hover a chip to highlight its drawing.
- Follow-up questions keep the conversation. The selection is locked while it lasts, and starting a new selection starts a new conversation.
- **Copy** and **Save** include the drawings while they're visible. Hide them with **D** to copy the plain snip.
- **Model:** pick it from the dropdown in the panel header. The default is Gemini 3.6 Flash. If the chosen model is busy (Google's "high demand" error), rate-limited or unavailable before it starts answering, SnipAI tries `fallbackModels` in order (3.1 Flash-Lite, 3.8 Flash, then the Flash alias) and notes which model answered.
- `config.json` (tray → **Open config file**) holds `model`, `fallbackModels` and `thinkingLevel` (default `LOW`; raise it to `MEDIUM` or `HIGH` for harder questions, at some cost in speed). Snips are sent to Google's Gemini API only when you ask a question.

## How it works

| File | Role |
| --- | --- |
| `src/main/main.ts` | App entry point: single instance, tray, hotkey |
| `src/main/overlay.ts` | One pre-loaded overlay window per display, shown on demand; maps the selection to physical pixels |
| `src/main/capture.ts` | Screen capture with `node-screenshots` (about 50 ms), falling back to Electron's `desktopCapturer` (about 800 ms). Also lists windows for Window mode. |
| `src/main/ai.ts` | Ask AI: key storage, one conversation per snip, streaming events to the overlay |
| `src/main/gemini.ts` | Minimal Gemini REST client (`streamGenerateContent` over SSE; skips thought parts) |
| `src/main/protocol.ts`, `prompt.ts` | NDJSON reply parser and the system prompt (see `docs/ai-protocol.md`) |
| `src/main/preload.ts` | The small IPC bridge the overlay page can use |
| `src/renderer/overlay.*` | Frozen screenshot, the mode bar, selection with move and resize, and the action toolbar |
| `src/renderer/aipanel.ts`, `ink.ts`, `markdown.ts` | The chat panel, the animated drawing layer, and a small safe Markdown renderer |
| `docs/ai-protocol.md` | The Gemini request and drawing-reply format shared with the Android app |

The raw pixels go straight to the overlay canvas with no PNG step, so the screen freezes in about 100–150 ms.

## Tests

```powershell
npm test
```

Unit tests cover the reply parser (split chunks, code fences, bad lines, coordinate clamping), the Gemini SSE client against a local fake server, and the Markdown renderer.

### End-to-end self-test

This drives the real overlay with simulated input: drag, move, resize, key setup, Ask AI against a fake Gemini server (streamed drawings, reference chips, a follow-up with history), copy with drawings, Window mode with Ctrl+C, and Esc. It checks the results and timing, and writes `selftest.json` plus screenshots to a folder:

```powershell
npm run build; $env:SNIPAI_SELFTEST = "$env:TEMP\snipai-test"; mkdir $env:SNIPAI_SELFTEST -Force; .\node_modules\electron\dist\electron.exe .
```

It flashes the overlay on screen for about a second and replaces your clipboard contents.
