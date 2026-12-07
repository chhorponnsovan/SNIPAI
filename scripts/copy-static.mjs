// Copies non-TypeScript renderer files (HTML, CSS) into dist/renderer.
import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';

const src = 'src/renderer';
const out = 'dist/renderer';
mkdirSync(out, { recursive: true });
for (const f of readdirSync(src)) {
  if (['.html', '.css'].includes(extname(f))) cpSync(join(src, f), join(out, f));
}

// Renderer output is ES modules; tell Node so (used by the unit tests).
import { writeFileSync } from 'node:fs';
writeFileSync(join(out, 'package.json'), '{ "type": "module" }\n');
