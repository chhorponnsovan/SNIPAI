// The Ask AI panel: API key setup, quick prompts, the question box, and the
// streamed conversation. Drawings go to the Ink layer as they arrive.

import { Ink } from './ink.js';
import { renderMarkdown } from './markdown.js';

const QUICK: Record<string, string> = {
  explain: 'Explain what this shows.',
  wrong: "What's wrong here? Point out any errors or problems.",
  translate: 'Translate the text in this snip into English.',
  solve: 'Solve this. Show the key steps.',
  summarize: 'Summarize this briefly.',
};

interface Turn {
  requestId: number;
  text: string;
  body: HTMLDivElement;
  status: HTMLDivElement;
  done: boolean;
  /** Set when a fallback model answered instead of the chosen one. */
  fellBackTo?: string;
}

export interface PanelHost {
  /** The current selection (window CSS px), or null. */
  selection(): SnipRect | null;
  /** Called when a conversation starts (lock the selection) or is reset. */
  onConversation(active: boolean): void;
  /** Re-run layout (the panel changed size). */
  relayout(): void;
}

const $ = <T extends HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;

export class AiPanel {
  readonly el = $<HTMLDivElement>('#ai-panel');
  private thread = $<HTMLDivElement>('#ai-thread');
  private setup = $<HTMLElement>('#ai-setup');
  private keyInput = $<HTMLInputElement>('#ai-key');
  private keyError = $<HTMLParagraphElement>('#ai-key-error');
  private chips = $<HTMLDivElement>('#ai-chips');
  private form = $<HTMLFormElement>('#ai-form');
  private input = $<HTMLTextAreaElement>('#ai-q');
  private sendBtn = $<HTMLButtonElement>('#ai-send');
  private modelEl = $<HTMLSelectElement>('#ai-model');
  private labels = new Map<string, string>();
  private inkToggle = $<HTMLButtonElement>('#ai-ink-toggle');

  private turns: Turn[] = [];
  private requestId = 0;
  private hasKey = false;
  private started = false;

  constructor(private ink: Ink, private host: PanelHost) {
    window.snip.ai.onEvent(({ requestId, ev }) => this.onEvent(requestId, ev));
    window.snip.ai.onDone((m) => this.onDone(m));
    window.snip.ai.onModel((m) => this.onModel(m));
    this.modelEl.addEventListener('change', async () => {
      this.modelEl.value = await window.snip.ai.setModel(this.modelEl.value);
      this.input.focus({ preventScroll: true });
    });

    $('#ai-close').addEventListener('click', () => this.close());
    $('#ai-get-key').addEventListener('click', () => window.snip.ai.openKeyPage());
    this.inkToggle.addEventListener('click', () => this.toggleInk());
    $<HTMLFormElement>('#ai-key-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveKey();
    });

    for (const b of this.chips.querySelectorAll<HTMLButtonElement>('[data-q]')) {
      b.addEventListener('click', () => this.ask(QUICK[b.dataset.q!] ?? b.textContent ?? ''));
    }

    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (this.busy) window.snip.ai.stop();
      else this.ask(this.input.value);
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.form.requestSubmit();
      }
    });
    this.input.addEventListener('input', () => this.autosize());

    // Hovering a [[ref]] chip highlights its drawing.
    this.thread.addEventListener('mouseover', (e) => {
      const ref = (e.target as Element).closest<HTMLElement>('.ref');
      this.ink.focus(ref?.dataset.ref ?? null);
    });
    this.thread.addEventListener('mouseleave', () => this.ink.focus(null));
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  get busy(): boolean {
    const last = this.turns[this.turns.length - 1];
    return !!last && !last.done;
  }

  get hasConversation(): boolean {
    return this.started;
  }

  async open(): Promise<void> {
    this.el.hidden = false;
    const state = await window.snip.ai.state();
    this.hasKey = state.hasKey;
    this.labels = new Map(state.choices.map((c) => [c.id, c.label]));
    this.modelEl.replaceChildren(
      ...state.choices.map((c) => {
        const o = document.createElement('option');
        o.value = c.id;
        o.textContent = c.label;
        return o;
      }),
    );
    this.modelEl.value = state.model;
    this.setup.hidden = this.hasKey;
    this.updateControls();
    this.host.relayout();
    (this.hasKey ? this.input : this.keyInput).focus({ preventScroll: true });
  }

  close(): void {
    this.el.hidden = true;
    this.host.relayout();
  }

  /** Forget the conversation and drawings (new selection or snip closed). */
  reset(): void {
    if (this.started || this.busy) window.snip.ai.reset();
    this.turns = [];
    this.thread.replaceChildren();
    this.ink.clear();
    this.ink.setVisible(true);
    this.inkToggle.setAttribute('aria-pressed', 'true');
    this.started = false;
    this.input.value = '';
    this.autosize();
    this.el.hidden = true;
    this.updateControls();
    this.host.onConversation(false);
  }

  stop(): void {
    if (this.busy) window.snip.ai.stop();
  }

  toggleInk(): void {
    this.ink.setVisible(!this.ink.isVisible);
    this.inkToggle.setAttribute('aria-pressed', String(this.ink.isVisible));
  }

  // ---------- asking ----------

  private ask(question: string): void {
    question = question.trim();
    const sel = this.host.selection();
    if (!question || !sel || this.busy) return;
    if (!this.hasKey) {
      this.setup.hidden = false;
      this.keyInput.focus();
      return;
    }
    if (!this.started) {
      this.started = true;
      this.ink.setFrame(sel);
      this.host.onConversation(true);
    }

    const user = document.createElement('div');
    user.className = 'turn user';
    user.textContent = question;
    const ai = document.createElement('div');
    ai.className = 'turn ai';
    const body = document.createElement('div');
    body.className = 'md';
    const status = document.createElement('div');
    status.className = 'status thinking';
    status.innerHTML = '<span class="dots"><i></i><i></i><i></i></span> Looking at your snip…';
    ai.append(body, status);
    this.thread.append(user, ai);

    const requestId = ++this.requestId;
    this.turns.push({ requestId, text: '', body, status, done: false });
    this.input.value = '';
    this.autosize();
    this.updateControls();
    this.scrollToEnd();
    this.host.relayout();
    window.snip.ai.ask(question, sel);
  }

  /** Which model is answering; a fallback means the chosen one was busy. */
  private onModel(m: { requestId: number; model: string; fallback: boolean }): void {
    const turn = this.turns.find((t) => t.requestId === m.requestId);
    if (!turn || turn.done || !m.fallback) return;
    const name = this.labels.get(m.model) ?? m.model;
    turn.status.innerHTML = '<span class="dots"><i></i><i></i><i></i></span> ';
    turn.status.append(`Busy model, trying ${name}…`);
    turn.fellBackTo = name;
  }

  private onEvent(requestId: number, ev: AiEvent): void {
    const turn = this.turns.find((t) => t.requestId === requestId);
    if (!turn || turn.done) return;
    if (turn.status.classList.contains('thinking')) {
      turn.status.classList.remove('thinking');
      turn.status.classList.add('streaming');
      turn.status.textContent = '';
    }
    if (ev.t === 'text') {
      turn.text += ev.v;
    } else if (ev.t === 'clear') {
      this.ink.clear();
    } else {
      this.ink.add(ev);
    }
    this.renderTurn(turn);
  }

  private onDone(m: AiDone): void {
    const turn = this.turns.find((t) => t.requestId === m.requestId);
    if (!turn || turn.done) return;
    turn.done = true;
    turn.status.className = 'status';
    if (m.error) {
      turn.status.classList.add('error');
      turn.status.textContent = m.error;
      if (m.needsKey) {
        this.hasKey = false;
        this.setup.hidden = false;
      }
    } else if (m.stopped) {
      turn.status.textContent = 'Stopped.';
    } else if (m.finishReason === 'MAX_TOKENS') {
      turn.status.textContent = 'The answer was cut off (length limit).';
    } else if (turn.fellBackTo) {
      turn.status.textContent = `Answered by ${turn.fellBackTo} (your chosen model was busy).`;
    } else {
      turn.status.remove();
    }
    if (!turn.text && !m.error && !m.stopped) {
      turn.text = this.ink.size ? '_(Answered with drawings only.)_' : '_(No answer.)_';
    }
    this.renderTurn(turn);
    this.updateControls();
    if (this.isOpen && !this.setup.hidden) this.keyInput.focus();
    else if (this.isOpen) this.input.focus({ preventScroll: true });
  }

  private renderTurn(turn: Turn): void {
    const nearBottom = this.thread.scrollHeight - this.thread.scrollTop - this.thread.clientHeight < 40;
    turn.body.innerHTML = renderMarkdown(turn.text, (id) => this.ink.ref(id));
    for (const ref of turn.body.querySelectorAll<HTMLElement>('.ref[data-color]')) {
      ref.style.setProperty('--ref', ref.dataset.color!);
    }
    if (nearBottom) this.scrollToEnd();
    this.host.relayout();
  }

  // ---------- key setup ----------

  private async saveKey(): Promise<void> {
    const btn = $<HTMLButtonElement>('#ai-key-form button');
    btn.disabled = true;
    btn.textContent = 'Checking…';
    this.keyError.hidden = true;
    const res = await window.snip.ai.setKey(this.keyInput.value);
    btn.disabled = false;
    btn.textContent = 'Save';
    if (!res.ok) {
      this.keyError.hidden = false;
      this.keyError.textContent = res.error ?? 'That key did not work.';
      return;
    }
    this.keyInput.value = '';
    this.hasKey = true;
    this.setup.hidden = true;
    this.updateControls();
    this.host.relayout();
    this.input.focus();
  }

  // ---------- ui bits ----------

  private updateControls(): void {
    const busy = this.busy;
    this.sendBtn.classList.toggle('stop', busy);
    this.sendBtn.title = busy ? 'Stop (Esc)' : 'Send (Enter)';
    this.chips.hidden = this.started || !this.hasKey;
    this.form.hidden = !this.hasKey;
    this.input.placeholder = this.started ? 'Ask a follow-up…' : 'Ask about this snip…';
  }

  private autosize(): void {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(this.input.scrollHeight, 120)}px`;
    this.input.style.overflowY = this.input.scrollHeight > 120 ? 'auto' : 'hidden';
  }

  private scrollToEnd(): void {
    this.thread.scrollTop = this.thread.scrollHeight;
  }
}
