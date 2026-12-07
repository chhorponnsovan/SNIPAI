import { nativeImage, NativeImage } from 'electron';

/**
 * Draws the tray icon procedurally (no image asset needed): a rounded square
 * with a selection-corner frame and a four-pointed AI sparkle in the middle.
 */
export function createTrayIcon(size = 32): NativeImage {
  const buf = Buffer.alloc(size * size * 4); // BGRA
  const s = size / 32;

  const put = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    const i = (y * size + x) * 4;
    // Alpha-blend over what's already there.
    const srcA = a / 255;
    const dstA = buf[i + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA === 0) return;
    buf[i + 0] = Math.round((b * srcA + buf[i + 0] * dstA * (1 - srcA)) / outA);
    buf[i + 1] = Math.round((g * srcA + buf[i + 1] * dstA * (1 - srcA)) / outA);
    buf[i + 2] = Math.round((r * srcA + buf[i + 2] * dstA * (1 - srcA)) / outA);
    buf[i + 3] = Math.round(outA * 255);
  };

  // Sample each pixel 4x4 for anti-aliasing.
  const shade = (inside: (x: number, y: number) => boolean, rgb: [number, number, number]) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let hits = 0;
        for (let sy = 0; sy < 4; sy++)
          for (let sx = 0; sx < 4; sx++)
            if (inside((x + (sx + 0.5) / 4) / s, (y + (sy + 0.5) / 4) / s)) hits++;
        if (hits) put(x, y, rgb[0], rgb[1], rgb[2], Math.round((hits / 16) * 255));
      }
    }
  };

  // Background: rounded square, coordinates in a 32-unit space.
  const roundRect = (x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number) => {
    const cx = Math.min(Math.max(x, x0 + r), x1 - r);
    const cy = Math.min(Math.max(y, y0 + r), y1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  shade((x, y) => roundRect(x, y, 1, 1, 31, 31, 7), [74, 92, 255]);

  // Selection corners (white L-shapes).
  const corner = (x: number, y: number) => {
    const t = 2.2, l = 7, a = 5, b = 27;
    const inH = (yy: number) => y >= yy - t / 2 && y <= yy + t / 2;
    const inV = (xx: number) => x >= xx - t / 2 && x <= xx + t / 2;
    return (
      (inH(a) && x >= a - t / 2 && x <= a + l) || (inV(a) && y >= a - t / 2 && y <= a + l) ||
      (inH(a) && x <= b + t / 2 && x >= b - l) || (inV(b) && y >= a - t / 2 && y <= a + l) ||
      (inH(b) && x >= a - t / 2 && x <= a + l) || (inV(a) && y <= b + t / 2 && y >= b - l) ||
      (inH(b) && x <= b + t / 2 && x >= b - l) || (inV(b) && y <= b + t / 2 && y >= b - l)
    );
  };
  shade(corner, [255, 255, 255]);

  // Sparkle: four-pointed star (astroid-like curve).
  const sparkle = (x: number, y: number) => {
    const dx = Math.abs(x - 16) / 8.5, dy = Math.abs(y - 16) / 8.5;
    return Math.sqrt(dx) + Math.sqrt(dy) <= 1;
  };
  shade(sparkle, [255, 255, 255]);

  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}
