import { app, clipboard, screen } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OverlayManager } from './overlay';

/**
 * Developer self-test, run with SNIPAI_SELFTEST=<output folder>.
 * Opens the overlay, drags a selection with synthetic mouse events on the
 * primary display, checks the clipboard result, writes a report and quits.
 */
export async function runSelfTest(overlays: OverlayManager, outDir: string): Promise<void> {
  const report: Record<string, unknown> = {};
  const fail = (msg: string) => {
    report.ok = false;
    report.error = msg;
    finish();
  };
  const finish = () => {
    writeFileSync(join(outDir, 'selftest.json'), JSON.stringify(report, null, 2));
    app.quit();
  };
  setTimeout(() => fail('timed out'), 15000);

  const primary = screen.getPrimaryDisplay();
  report.displays = screen.getAllDisplays().map((d) => ({
    id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor,
  }));

  clipboard.clear();
  const t0 = Date.now();
  await overlays.open();
  report.openMs = Date.now() - t0;
  report.timings = overlays.timings;
  // Second open, to see the warm (typical) time.
  overlays.close();
  await new Promise((r) => setTimeout(r, 300));
  const t1 = Date.now();
  await overlays.open();
  report.secondOpenMs = Date.now() - t1;
  report.secondTimings = { ...overlays.timings };

  const win = overlays.windowFor(primary.id);
  if (!win?.isVisible()) return fail('overlay on primary display is not visible');
  report.overlayBounds = win.getBounds();
  await new Promise((r) => setTimeout(r, 300));

  // Screenshot of the overlay itself, to check the dimming and selection drawing.
  const from = { x: 100, y: 100 };
  const to = { x: 500, y: 350 };
  const wc = win.webContents;
  wc.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 10; i++) {
    wc.sendInputEvent({
      type: 'mouseMove',
      x: from.x + ((to.x - from.x) * i) / 10,
      y: from.y + ((to.y - from.y) * i) / 10,
      button: 'left',
      modifiers: ['leftbuttondown'],
    });
    await new Promise((r) => setTimeout(r, 16));
  }
  await new Promise((r) => setTimeout(r, 150));
  const midDrag = await wc.capturePage();
  writeFileSync(join(outDir, 'overlay-mid-drag.png'), midDrag.resize({ width: Math.min(1600, midDrag.getSize().width) }).toPNG());
  wc.sendInputEvent({ type: 'mouseUp', x: to.x, y: to.y, button: 'left', clickCount: 1 });

  await new Promise((r) => setTimeout(r, 500));
  const img = clipboard.readImage();
  if (img.isEmpty()) return fail('clipboard has no image after selection');
  const size = img.getSize();
  writeFileSync(join(outDir, 'snip.png'), img.toPNG());

  const expected = {
    width: Math.round((to.x - from.x) * primary.scaleFactor),
    height: Math.round((to.y - from.y) * primary.scaleFactor),
  };
  report.snipSize = size;
  report.expectedSize = expected;
  report.overlayHiddenAfter = !win.isVisible();
  report.ok =
    Math.abs(size.width - expected.width) <= 2 &&
    Math.abs(size.height - expected.height) <= 2 &&
    !win.isVisible();
  finish();
}
