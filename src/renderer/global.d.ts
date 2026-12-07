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
    action(action: 'copy' | 'save', rect: SnipRect, withInk?: boolean): void;
    ai: {
      state(): Promise<{ hasKey: boolean; model: string; choices: { id: string; label: string }[] }>;
      setModel(model: string): Promise<string>;
      onModel(cb: (m: { requestId: number; model: string; fallback: boolean }) => void): void;
      setKey(key: string): Promise<{ ok: boolean; error?: string }>;
      openKeyPage(): void;
      ask(question: string, rect: SnipRect): void;
      stop(): void;
      reset(): void;
      onEvent(cb: (m: { requestId: number; ev: AiEvent }) => void): void;
      onDone(cb: (m: AiDone) => void): void;
    };
    cancel(): void;
  };
}

// Reply events, mirroring src/main/protocol.ts.
type AiColor = 'red' | 'yellow' | 'green' | 'blue' | 'purple';
type AiBox = [number, number, number, number];
type AiPt = [number, number];
type AiEvent =
  | { t: 'text'; v: string }
  | { t: 'box' | 'circle'; id: string; b: AiBox; label?: string; color?: AiColor }
  | { t: 'highlight'; id: string; b: AiBox; color?: AiColor }
  | { t: 'arrow'; id: string; from: AiPt; to: AiPt; label?: string; color?: AiColor }
  | { t: 'label'; id: string; at: AiPt; v: string; color?: AiColor }
  | { t: 'step'; id: string; at: AiPt; n: number }
  | { t: 'clear' };
type AiDrawing = Exclude<AiEvent, { t: 'text' } | { t: 'clear' }>;

interface AiDone {
  requestId: number;
  error?: string;
  needsKey?: boolean;
  stopped?: boolean;
  ms?: number;
  finishReason?: string;
}
