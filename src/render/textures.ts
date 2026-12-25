import * as THREE from 'three';
import { hash01, hashInt } from '../core/math';

/** Tileable gradient noise on a `per`-cell lattice. */
function tnoise(x: number, y: number, per: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const g = (cx: number, cy: number, dx: number, dy: number) => {
    const h = hashInt(((cx % per) + per) % per, ((cy % per) + per) % per, seed);
    return ((h & 0xffff) / 32768 - 1) * dx + ((h >>> 16) / 32768 - 1) * dy;
  };
  const a = g(ix, iy, fx, fy);
  const b = g(ix + 1, iy, fx - 1, fy);
  const c = g(ix, iy + 1, fx, fy - 1);
  const d = g(ix + 1, iy + 1, fx - 1, fy - 1);
  return a + (b - a) * u + (c - a + (a - b - c + d) * u) * v;
}
function tfbm(u: number, v: number, per: number, oct: number, seed: number) {
  let s = 0;
  let a = 0.5;
  for (let i = 0; i < oct; i++) {
    s += a * tnoise(u * per, v * per, per, seed + i);
    per *= 2;
    a *= 0.5;
  }
  return s;
}

/**
 * noise: R smooth fbm, G finer fbm, B crack lines, A per-texel white noise.
 * detail: RG normal of soft wind-packed snow, B height, A crisp grain.
 */
export function makeNoiseTextures(size = 512) {
  const noise = new Uint8Array(size * size * 4);
  const h = new Float32Array(size * size);
  const cells = 9;
  const px: number[] = [];
  const py: number[] = [];
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++) {
      px.push(hash01(i, j, 5));
      py.push(hash01(i, j, 6));
    }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const o = (y * size + x) * 4;
      const warp = tnoise(u * 12, v * 12, 12, 91) * 0.03;
      // Voronoi border distance gives cracked ice, rock joints and lava seams.
      const cu = (u + warp) * cells;
      const cv = (v - warp) * cells;
      const ci = Math.floor(cu);
      const cj = Math.floor(cv);
      let d1 = 9;
      let d2 = 9;
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const k = (((cj + j) % cells) + cells) % cells * cells + ((((ci + i) % cells) + cells) % cells);
          const dx = ci + i + px[k] - cu;
          const dy = cj + j + py[k] - cv;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) d2 = d;
        }
      noise[o] = 255 * Math.min(1, Math.max(0, 0.5 + 0.95 * tfbm(u, v, 4, 6, 11)));
      noise[o + 1] = 255 * Math.min(1, Math.max(0, 0.5 + 0.95 * tfbm(u, v, 16, 4, 31)));
      noise[o + 2] = 255 * Math.min(1, (d2 - d1) * 1.6);
      noise[o + 3] = 255 * hash01(x, y, 77);
      h[y * size + x] = tfbm(u, v, 10, 3, 51) * 1.0 + tfbm(u, v, 48, 3, 57) * 0.32;
    }
  }
  const detail = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const dx = h[y * size + ((x + 1) % size)] - h[y * size + ((x + size - 1) % size)];
      const dy = h[((y + 1) % size) * size + x] - h[((y + size - 1) % size) * size + x];
      const k = 9;
      const l = 1 / Math.sqrt(dx * dx * k * k + dy * dy * k * k + 1);
      detail[i * 4] = 127.5 - dx * k * l * 127.5;
      detail[i * 4 + 1] = 127.5 - dy * k * l * 127.5;
      detail[i * 4 + 2] = 255 * Math.min(1, Math.max(0, 0.5 + h[i]));
      detail[i * 4 + 3] = 255 * hash01(x, y, 99);
    }
  const mk = (data: Uint8Array) => {
    const t = new THREE.DataTexture(data as Uint8Array<ArrayBuffer>, size, size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };
  return { noise: mk(noise), detail: mk(detail) };
}

export function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
/** Soft, lumpy puff used for snow spray and avalanche billows. */
export function puffTexture(): THREE.CanvasTexture {
  return canvasTexture(128, 128, (g) => {
    for (let i = 0; i < 46; i++) {
      const a = hash01(i, 1, 3) * 6.283;
      const r = Math.sqrt(hash01(i, 2, 3)) * 34;
      const s = 10 + hash01(i, 3, 3) * 20;
      const x = 64 + Math.cos(a) * r;
      const y = 64 + Math.sin(a) * r;
      const q = g.createRadialGradient(x, y, 0, x, y, s);
      q.addColorStop(0, 'rgba(255,255,255,0.17)');
      q.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = q;
      g.fillRect(0, 0, 128, 128);
    }
  });
}
