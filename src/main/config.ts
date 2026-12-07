import { app } from 'electron';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

export interface Config {
  /** Electron accelerator string for the global snip hotkey. */
  hotkey: string;
  /** Gemini model id, e.g. gemini-3.6-flash or gemini-flash-latest. */
  model: string;
  /** Tried in order when the chosen model is overloaded, rate-limited or unavailable. */
  fallbackModels: string[];
  /** Gemini thinking level: MINIMAL, LOW, MEDIUM or HIGH (empty = model default). */
  thinkingLevel: string;
}

// Ctrl+Shift+S is "Save As" in many apps, and a global shortcut would steal it,
// so the default is Alt+Shift+S instead.
const DEFAULTS: Config = {
  hotkey: 'Alt+Shift+S',
  // 3.8 Flash is newest but often overloaded; 3.6 Flash is stable and quick.
  model: 'gemini-3.6-flash',
  fallbackModels: ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'],
  // Low thinking keeps answers quick; raise it for harder questions.
  thinkingLevel: 'LOW',
};

/** Models offered in the Ask AI panel's model picker. */
export const MODEL_CHOICES: { id: string; label: string }[] = [
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (newest)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (fastest)' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite' },
  { id: 'gemini-flash-latest', label: 'Gemini Flash (latest alias)' },
];

function configPath(): string {
  return join(app.getPath('userData'), 'config.json');
}

export function loadConfig(): Config {
  try {
    const raw = JSON.parse(readFileSync(configPath(), 'utf8'));
    return { ...DEFAULTS, ...raw };
  } catch {
    saveConfig(DEFAULTS);
    return { ...DEFAULTS };
  }
}

export function saveConfig(cfg: Config): void {
  const p = configPath();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(cfg, null, 2));
}

export function getConfigPath(): string {
  return configPath();
}
