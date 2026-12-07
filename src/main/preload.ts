// Bridge between the overlay page and the main process.
// No top-level import/export so tsc emits a plain script: sandboxed preloads
// get `require` but should not depend on a CommonJS `exports` object.
// The matching types for the page live in src/renderer/global.d.ts.

const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

interface ShowPayload {
  /** Raw RGBA pixels of this display's screenshot. */
  rgba: Uint8Array;
  width: number;
  height: number;
  displayId: number;
  /** Window rects on this display (CSS px, topmost first) for Window mode. */
  windows: SelectionRect[];
  /** True on the display under the mouse, which shows the mode bar. */
  hasCursor: boolean;
}

interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

contextBridge.exposeInMainWorld('snip', {
  onShow(cb: (p: ShowPayload) => void) {
    ipcRenderer.on('overlay:show', (_e, p: ShowPayload) => cb(p));
  },
  onClearSelection(cb: () => void) {
    ipcRenderer.on('overlay:clear-selection', () => cb());
  },
  onReset(cb: () => void) {
    ipcRenderer.on('overlay:reset', () => cb());
  },
  ready() {
    ipcRenderer.send('overlay:ready');
  },
  selectionStarted() {
    ipcRenderer.send('overlay:selection-start');
  },
  /**
   * Copy or save the selection. Rect is in CSS pixels relative to this overlay window.
   * withInk: capture the window itself so the AI drawings are included.
   */
  action(action: 'copy' | 'save', rect: SelectionRect, withInk = false) {
    ipcRenderer.send('overlay:action', { action, rect, withInk });
  },
  ai: {
    state: (): Promise<{ hasKey: boolean; model: string; choices: { id: string; label: string }[] }> =>
      ipcRenderer.invoke('ai:state'),
    setModel: (model: string): Promise<string> => ipcRenderer.invoke('ai:set-model', model),
    onModel(cb: (m: { requestId: number; model: string; fallback: boolean }) => void) {
      ipcRenderer.on('ai:model', (_e, m) => cb(m));
    },
    setKey: (key: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('ai:set-key', key),
    openKeyPage: () => ipcRenderer.send('ai:open-key-page'),
    ask: (question: string, rect: SelectionRect) => ipcRenderer.send('ai:ask', { question, rect }),
    stop: () => ipcRenderer.send('ai:stop'),
    reset: () => ipcRenderer.send('ai:reset'),
    onEvent(cb: (m: { requestId: number; ev: unknown }) => void) {
      ipcRenderer.on('ai:event', (_e, m) => cb(m));
    },
    onDone(cb: (m: unknown) => void) {
      ipcRenderer.on('ai:done', (_e, m) => cb(m));
    },
  },
  cancel() {
    ipcRenderer.send('overlay:cancel');
  },
});
