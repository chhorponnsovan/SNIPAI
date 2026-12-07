import { app, clipboard, screen } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OverlayManager } from './overlay';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Developer self-test, run with SNIPAI_SELFTEST=<output folder>.
 * Drives the overlay on the primary display with synthetic input, checks the
 * results, writes selftest.json plus screenshots, then quits.
 */
export async function runSelfTest(overlays: OverlayManager, outDir: string): Promise<void> {
  const report: Record<string, unknown> = { checks: {} as Record<string, boolean> };
  const checks = report.checks as Record<string, boolean>;
  const finish = (error?: string) => {
    if (error) report.error = error;
    report.ok = !error && Object.values(checks).every(Boolean);
    writeFileSync(join(outDir, 'selftest.json'), JSON.stringify(report, null, 2));
    app.quit();
  };
  setTimeout(() => finish('timed out'), 30000);

  try {
    const primary = screen.getPrimaryDisplay();
    const sf = primary.scaleFactor;
    report.displays = screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor }));

    // --- open timing ---
    clipboard.clear();
    let t = Date.now();
    await overlays.open();
    report.openMs = Date.now() - t;
    report.timings = overlays.timings;

    const win = overlays.windowFor(primary.id)!;
    checks.overlayVisible = !!win?.isVisible();
    const wc = win.webContents;
    const js = <T>(code: string) => wc.executeJavaScript(code) as Promise<T>;
    const rectOf = (sel: string) =>
      js<{ x: number; y: number; width: number; height: number } | null>(
        `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el || el.hidden) return null;
          const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
      );
    const dragFrom = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      wc.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 8; i++) {
        wc.sendInputEvent({
          type: 'mouseMove',
          x: Math.round(from.x + ((to.x - from.x) * i) / 8),
          y: Math.round(from.y + ((to.y - from.y) * i) / 8),
          button: 'left',
          modifiers: ['leftbuttondown'],
        });
        await sleep(16);
      }
      wc.sendInputEvent({ type: 'mouseUp', x: to.x, y: to.y, button: 'left', clickCount: 1 });
      await sleep(120);
    };
    const click = async (p: { x: number; y: number }) => {
      wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y });
      wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await sleep(150);
    };
    const centre = (r: { x: number; y: number; width: number; height: number }) => ({
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2),
    });
    const snapshot = async (name: string) => {
      const img = await wc.capturePage();
      writeFileSync(join(outDir, name), img.toPNG());
    };
    await sleep(300);
    await snapshot('1-idle.png');

    // --- rectangle selection shows the toolbar ---
    await dragFrom({ x: 100, y: 100 }, { x: 500, y: 350 });
    const tb = await rectOf('#toolbar');
    checks.toolbarShown = !!tb;
    checks.toolbarBelowSelection = !!tb && tb.y >= 350;
    await snapshot('2-selected.png');

    // --- move the selection by dragging inside it ---
    await dragFrom({ x: 300, y: 200 }, { x: 350, y: 230 });
    const moved = await rectOf('#selection');
    report.movedSelection = moved;
    checks.selectionMoved = !!moved && Math.round(moved.x) === 150 && Math.round(moved.y) === 130;

    // --- resize with the south-east handle ---
    await dragFrom({ x: 550, y: 380 }, { x: 600, y: 400 });
    const resizedSel = await rectOf('#selection');
    report.resizedSelection = resizedSel;
    checks.selectionResized = !!resizedSel && Math.round(resizedSel.width) === 450 && Math.round(resizedSel.height) === 270;

    // --- AI button opens the panel ---
    const aiBtn = await rectOf('#toolbar [data-cmd="ai"]');
    if (aiBtn) await click(centre(aiBtn));
    checks.aiPanelOpens = !!(await rectOf('#ai-panel'));
    await snapshot('3-ai-panel.png');

    // --- copy button: crop goes to clipboard, overlay closes ---
    const copyBtn = await rectOf('#toolbar [data-cmd="copy"]');
    if (copyBtn) await click(centre(copyBtn));
    await sleep(300);
    let img = clipboard.readImage();
    report.copySize = img.getSize();
    checks.copySize =
      Math.abs(img.getSize().width - Math.round(450 * sf)) <= 2 && Math.abs(img.getSize().height - Math.round(270 * sf)) <= 2;
    checks.closedAfterCopy = !win.isVisible();
    if (!img.isEmpty()) writeFileSync(join(outDir, 'copy.png'), img.toPNG());

    // --- window mode + Ctrl+C ---
    clipboard.clear();
    t = Date.now();
    await overlays.open();
    report.secondOpenMs = Date.now() - t;
    await sleep(200);
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'W' });
    wc.sendInputEvent({ type: 'char', keyCode: 'w' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'W' });
    await sleep(100);
    const mid = { x: Math.round(primary.bounds.width / 2), y: Math.round(primary.bounds.height / 2) };
    wc.sendInputEvent({ type: 'mouseMove', x: mid.x, y: mid.y });
    await sleep(100);
    await snapshot('4-window-hover.png');
    await click(mid);
    const winSel = await rectOf('#selection');
    report.windowSelection = winSel;
    checks.windowModeSelects = !!winSel && winSel.width > 40;
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'C', modifiers: ['control'] });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'C', modifiers: ['control'] });
    await sleep(300);
    img = clipboard.readImage();
    report.windowCopySize = img.getSize();
    checks.ctrlCCopies = !img.isEmpty();
    checks.closedAfterCtrlC = !win.isVisible();
    if (!img.isEmpty()) writeFileSync(join(outDir, 'window-copy.png'), img.toPNG());

    // --- Esc cancels ---
    await overlays.open();
    await sleep(200);
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await sleep(150);
    checks.escCancels = !win.isVisible();

    finish();
  } catch (err) {
    finish(String((err as Error)?.stack ?? err));
  }
}

