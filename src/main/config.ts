import { app } from 'electron';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

export interface Config {
  /** Electron accelerator string for the global snip hotkey. */
  hotkey: string;
  /** Gemini model id, e.g. gemini-3.8-flash or gemini-flash-latest. */
  model: string;
  /** Gemini thinking level: MINIMAL, LOW, MEDIUM or HIGH (empty = model default). */
  thinkingLevel: string;
}

// Ctrl+Shift+S is "Save As" in many apps, and a global shortcut would steal it,
// so the default is Alt+Shift+S instead.
const DEFAULTS: Config = {
  hotkey: 'Alt+Shift+S',
  model: 'gemini-3.8-flash',
  // Low thinking keeps answers quick; raise it for harder questions.
  thinkingLevel: 'LOW',
};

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
