export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const invLerp = (a: number, b: number, v: number) => clamp01((v - a) / (b - a));
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const smoother = (t: number) => {
  t = clamp01(t);
  return t * t * t * (t * (t * 6 - 15) + 10);
};
/** Frame-rate independent exponential approach. */
export const damp = (a: number, b: number, rate: number, dt: number) => b + (a - b) * Math.exp(-rate * dt);
export const wrapAngle = (a: number) => {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
};

// ---------------------------------------------------------------------------
// Deterministic maths. Courses are rebuilt on every machine from a seed, so the
// generator may only use operations whose results IEEE-754 pins down exactly
// (+ - * / sqrt floor). Math.sin/exp/pow may differ between browser engines.
// ---------------------------------------------------------------------------
const TAU = 6.283185307179586;
export function dsin(x: number): number {
  x = x - Math.floor(x / TAU + 0.5) * TAU; // [-pi, pi]
  if (x > 1.5707963267948966) x = Math.PI - x;
  else if (x < -1.5707963267948966) x = -Math.PI - x;
  const x2 = x * x;
  return x * (1 - (x2 / 6) * (1 - (x2 / 20) * (1 - (x2 / 42) * (1 - (x2 / 72) * (1 - x2 / 110)))));
}
export const dcos = (x: number) => dsin(x + 1.5707963267948966);
export const dtan = (x: number) => dsin(x) / dcos(x);

export function hashInt(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
export const hash01 = (x: number, y: number, seed: number) => hashInt(x, y, seed) / 4294967296;

export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number) {
    return a + (b - a) * this.next();
  }
  int(a: number, b: number) {
    return a + Math.floor(this.next() * (b - a + 1));
  }
  chance(p: number) {
    return this.next() < p;
  }
  sign() {
    return this.next() < 0.5 ? -1 : 1;
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
  weighted<T extends string>(w: Partial<Record<T, number>>, exclude?: T): T {
    const keys = (Object.keys(w) as T[]).filter((k) => k !== exclude && (w[k] ?? 0) > 0);
    let total = 0;
    for (const k of keys) total += w[k]!;
    let r = this.next() * total;
    for (const k of keys) {
      r -= w[k]!;
      if (r <= 0) return k;
    }
    return keys[keys.length - 1];
  }
}

/** Gradient noise, roughly [-1, 1]. */
export function noise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const g = (cx: number, cy: number, dx: number, dy: number) => {
    const h = hashInt(cx, cy, seed);
    const gx = (h & 0xffff) / 32768 - 1;
    const gy = (h >>> 16) / 32768 - 1;
    return gx * dx + gy * dy;
  };
  const a = g(ix, iy, fx, fy);
  const b = g(ix + 1, iy, fx - 1, fy);
  const c = g(ix, iy + 1, fx, fy - 1);
  const d = g(ix + 1, iy + 1, fx - 1, fy - 1);
  return 1.5 * (a + (b - a) * u + (c - a + (a - b - c + d) * u) * v);
}
export function fbm(x: number, y: number, seed: number, oct: number): number {
  let s = 0;
  let a = 0.5;
  for (let i = 0; i < oct; i++) {
    s += a * noise2(x, y, seed + i * 101);
    const nx = x * 1.62 - y * 1.18;
    y = x * 1.18 + y * 1.62;
    x = nx;
    a *= 0.5;
  }
  return s;
}
/** Ridged multifractal, roughly [0, 1]: sharp crests, broad valleys. */
export function ridged(x: number, y: number, seed: number, oct: number): number {
  let s = 0;
  let a = 0.55;
  let prev = 1;
  for (let i = 0; i < oct; i++) {
    let n = 1 - Math.abs(noise2(x, y, seed + i * 77));
    n *= n;
    s += n * a * prev;
    prev = n;
    const nx = x * 1.62 - y * 1.18;
    y = x * 1.18 + y * 1.62;
    x = nx;
    a *= 0.5;
  }
  return s;
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}
