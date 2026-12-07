import { app, clipboard, screen } from 'electron';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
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

    // --- AI button opens the panel; with no key it asks for one ---
    const aiBtn = await rectOf('#toolbar [data-cmd="ai"]');
    if (aiBtn) await click(centre(aiBtn));
    await sleep(200);
    checks.aiPanelOpens = !!(await rectOf('#ai-panel'));
    // With no saved key the panel asks for one; with a key it goes straight to the question box.
    const hadKey = existsSync(join(app.getPath('userData'), 'gemini-key.bin'));
    checks.asksForKeyFirst = hadKey ? !(await rectOf('#ai-setup')) : !!(await rectOf('#ai-setup'));
    await snapshot('3-ai-key-setup.png');

    // --- ask with a fake Gemini: answer streams in, drawings appear ---
    // The key form really saves; keep the user's own key file safe and restore it afterwards.
    const keyPath = join(app.getPath('userData'), 'gemini-key.bin');
    const savedKey = existsSync(keyPath) ? readFileSync(keyPath) : null;
    const fake = await startFakeGemini();
    process.env.SNIPAI_GEMINI_BASE = fake.base;
    process.env.GEMINI_API_KEY = 'selftest-key';
    if (hadKey) await js(`document.querySelector('#ai-setup').hidden = false`); // exercise the form anyway
    await js(`document.querySelector('#ai-key').value = 'selftest-key';
      document.querySelector('#ai-key-form').requestSubmit();`);
    await sleep(400);
    checks.keyAccepted = !(await rectOf('#ai-setup')) && !!(await rectOf('#ai-chips'));
    await js(`document.querySelector('#ai-chips [data-q="explain"]').click()`);
    await sleep(700); // mid-stream
    await snapshot('4-ai-streaming.png');
    await sleep(1500);
    const ai = await js<{ items: number; labels: number; text: string; refs: string[]; locked: boolean; busy: boolean }>(
      `({ items: document.querySelectorAll('#ink .ink-item').length,
          labels: document.querySelectorAll('#ink-labels .ink-label').length,
          text: document.querySelector('#ai-thread .turn.ai .md')?.textContent ?? '',
          refs: [...document.querySelectorAll('#ai-thread .ref')].map((r) => r.textContent),
          locked: document.body.classList.contains('locked'),
          busy: document.querySelector('#ai-send').classList.contains('stop') })`,
    );
    report.ai = ai;
    checks.aiDrawsAll = ai.items === 5;
    checks.aiLabels = ai.labels === 3;
    checks.aiText = ai.text.includes('The error is on line 12');
    checks.aiRefChips = ai.refs.join(',') === '1,2,3';
    checks.selectionLockedDuringAi = ai.locked;
    // First model was "busy"; the answer must come from a different, fallback model.
    report.modelsTried = fake.models.map((u) => u.split('/models/')[1]?.split(':')[0]);
    const tried = report.modelsTried as string[];
    checks.fallsBackWhenBusy = tried.length >= 2 && tried[0] !== tried[1];
    report.fallbackNote = await js<string>(`document.querySelector('#ai-thread .turn.ai .status')?.textContent ?? ''`);
    checks.saysWhichModelAnswered = /Answered by/.test(report.fallbackNote as string);
    checks.modelPickerFilled = await js<boolean>(`document.querySelector('#ai-model').options.length >= 4`);
    checks.aiFinished = !ai.busy;
    checks.sentImageAndQuestion =
      !!fake.requests[0]?.contents?.[0]?.parts?.[0]?.inline_data?.data &&
      /Explain/.test(fake.requests[0]?.contents?.[0]?.parts?.[1]?.text ?? '');
    await snapshot('5-ai-answer.png');

    // Hovering a ref chip focuses its drawing.
    const chip = await rectOf('#ai-thread .ref');
    if (chip) wc.sendInputEvent({ type: 'mouseMove', x: Math.round(chip.x + 4), y: Math.round(chip.y + 4) });
    await sleep(200);
    checks.refHoverFocuses = await js<boolean>(`document.querySelector('#ink').classList.contains('focusing')`);
    await snapshot('6-ai-ref-hover.png');

    // Follow-up: history is resent, image only in the first turn.
    await js(`const q = document.querySelector('#ai-q'); q.value = 'Why?';
      document.querySelector('#ai-form').requestSubmit();`);
    await sleep(1800);
    const fu = fake.requests[1];
    report.followUpRoles = fu?.contents?.map((c: { role: string }) => c.role);
    checks.followUpHasHistory =
      fu?.contents?.length === 3 && fu.contents[1].role === 'model' && !fu.contents[2].parts.some((p: object) => 'inline_data' in p);

    fake.close();
    if (savedKey) writeFileSync(keyPath, savedKey);
    else rmSync(keyPath, { force: true });
    delete process.env.SNIPAI_GEMINI_BASE;
    delete process.env.GEMINI_API_KEY;

    // --- copy button: snip with the AI drawings goes to the clipboard, overlay closes ---
    const copyBtn = await rectOf('#toolbar [data-cmd="copy"]');
    if (copyBtn) await click(centre(copyBtn));
    await sleep(300);
    let img = clipboard.readImage();
    report.copySize = img.getSize();
    checks.copySize =
      Math.abs(img.getSize().width - Math.round(450 * sf)) <= 2 && Math.abs(img.getSize().height - Math.round(270 * sf)) <= 2;
    checks.closedAfterCopy = !win.isVisible();
    if (!img.isEmpty()) writeFileSync(join(outDir, 'copy-with-drawings.png'), img.toPNG());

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


/**
 * A stand-in for the Gemini API: accepts any key, and streams a canned answer
 * in small SSE chunks (splitting JSON lines mid-way, like the real thing).
 */
async function startFakeGemini(): Promise<{ base: string; requests: any[]; models: string[]; close: () => void }> {
  const requests: any[] = [];
  const models: string[] = [];
  let busyServed = false;
  const answer = [
    '{"t":"text","v":"The error is on line 12: "}',
    '{"t":"box","id":"a1","b":[120,80,300,620],"label":"TypeError here","color":"red"}',
    '{"t":"text","v":"`user` is undefined [[a1]]. It is assigned later [[a2]].\\n\\n1. Move the call\\n2. Add a check [[a3]]"}',
    '{"t":"arrow","id":"a2","from":[820,780],"to":[560,420],"label":"assigned here","color":"yellow"}',
    '{"t":"highlight","id":"a3","b":[600,100,680,900],"color":"green"}',
    '{"t":"step","id":"s1","at":[450,880],"n":1}',
    '{"t":"label","id":"l1","at":[900,120],"v":"see docs"}',
  ].join('\n') + '\n';
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"models":[]}');
        return;
      }
      // The first model asked is "overloaded", like Gemini on a busy day.
      if (!busyServed) {
        busyServed = true;
        models.push(req.url ?? '');
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE',
          message: 'This model is currently experiencing high demand. Please try again later.' } }));
        return;
      }
      models.push(req.url ?? '');
      requests.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const text = requests.length === 1 ? answer : '{"t":"text","v":"Because it runs first."}\n';
      for (let i = 0; i < text.length; i += 37) {
        const part = { text: text.slice(i, i + 37) };
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 25));
      }
      res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] })}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}/v1beta`, requests, models, close: () => server.close() };
}
