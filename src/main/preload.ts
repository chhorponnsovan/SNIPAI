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
  /** Rect is in CSS pixels relative to this overlay window. */
  selected(rect: SelectionRect) {
    ipcRenderer.send('overlay:selected', rect);
  },
  cancel() {
    ipcRenderer.send('overlay:cancel');
  },
});
