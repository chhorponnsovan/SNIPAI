// Shape of the API exposed by src/main/preload.ts.
interface SnipShowPayload {
  rgba: Uint8Array;
  width: number;
  height: number;
  displayId: number;
  /** Window rects on this display (CSS px, topmost first) for Window mode. */
  windows: SnipRect[];
  hasCursor: boolean;
}

interface SnipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Window {
  snip: {
    onShow(cb: (p: SnipShowPayload) => void): void;
    onClearSelection(cb: () => void): void;
    onReset(cb: () => void): void;
    ready(): void;
    selectionStarted(): void;
    action(action: 'copy' | 'save', rect: SnipRect): void;
    cancel(): void;
  };
}
