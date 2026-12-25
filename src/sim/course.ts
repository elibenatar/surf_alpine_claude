import { BIOMES, type Biome, type BiomeId, type PropKind, type SectionType, type TreeKind } from './biomes';
import { Rng, clamp, clamp01, dcos, dsin, dtan, fbm, hash01, lerp, noise2, ridged, smoother, smoothstep } from '../core/math';

// Course space: `d` metres down the fall line (world z = -d), `u` metres to the
// rider's right of the centre line. The height grid is sheared along the centre
// line so it can stay narrow however much the run twists.

/** Bump whenever generation changes: peers with different versions cannot race. */
export const COURSE_VERSION = 1;
export const COURSE_LENGTH = 3000;
export const D0 = -60;
export const RUNOUT = 240;
export const HALF = 128;
export const COLS = HALF * 2 + 1;

export interface Section {
  type: SectionType | 'start' | 'finish';
  d0: number;
  d1: number;
  heading: number;
  grade: number;
  w: number;
  bowl: number;
  pipe: number;
  wallL: number;
  wallR: number;
  rough: number;
  groom: number;
  inner: number; // interior tree density
  roll: number;
  island: number;
  wiggle: number;
}
export interface Ramp {
  x: number; z: number; d: number; u: number;
  fx: number; fz: number; // uphill-to-lip direction
  len: number; width: number; height: number;
  size: 'lead' | 's' | 'm' | 'l';
}
export type RailKind = 'rail' | 'box' | 'log' | 'tube';
export interface Rail {
  id: number;
  kind: RailKind;
  pts: Float32Array; // xyz
  cum: Float32Array;
  length: number;
  width: number;
  d0: number; d1: number; u: number;
}
export interface Tree { x: number; y: number; z: number; s: number; rot: number; kind: TreeKind; v: number; far: boolean }
export interface Rock { x: number; y: number; z: number; s: number; sy: number; rot: number; v: number }
export interface Prop { kind: PropKind | 'marker'; x: number; y: number; z: number; rot: number; s: number; side: number; span: number }
export interface Obstacle { x: number; z: number; y0: number; y1: number; r: number; soft: boolean }
export interface ItemBoxSpot { id: number; x: number; y: number; z: number; d: number; u: number }
interface Cliff { d: number; h: number }

export interface GroundSample { h: number; nx: number; ny: number; nz: number; ice: number; powder: number; ramp: Ramp | null }
export const groundSample = (): GroundSample => ({ h: 0, nx: 0, ny: 1, nz: 0, ice: 0, powder: 0, ramp: null });

const BUCKET = 8;

export class Course {
  readonly biome: Biome;
  readonly rows = COURSE_LENGTH + RUNOUT - D0 + 1;
  readonly length = COURSE_LENGTH;
  sections: Section[] = [];
  cx: Float64Array;
  phi: Float64Array;
  E: Float64Array;
  w: Float32Array;
  H: Float32Array;
  groom: Float32Array;
  /** Distance ridden along the centre line at each row. */
  path: Float64Array;
  private p: Record<'bowl' | 'pipe' | 'wallL' | 'wallR' | 'farL' | 'farR' | 'rough' | 'roll' | 'inner' | 'grade', Float32Array>;
  private bank: Float32Array;
  cliffs: Cliff[] = [];
  ramps: Ramp[] = [];
  rails: Rail[] = [];
  trees: Tree[] = [];
  rocks: Rock[] = [];
  props: Prop[] = [];
  boxes: ItemBoxSpot[] = [];
  obstacles: Obstacle[][] = [];
  private rampBuckets: Ramp[][] = [];
  railBuckets: Rail[][] = [];

  constructor(readonly biomeId: BiomeId, readonly seed: number) {
    this.biome = BIOMES[biomeId];
    const n = this.rows;
    this.cx = new Float64Array(n);
    this.phi = new Float64Array(n);
    this.E = new Float64Array(n);
    this.path = new Float64Array(n);
    this.w = new Float32Array(n);
    this.groom = new Float32Array(n);
    this.bank = new Float32Array(n);
    this.H = new Float32Array(n * COLS);
    const f = () => new Float32Array(n);
    this.p = { bowl: f(), pipe: f(), wallL: f(), wallR: f(), farL: f(), farR: f(), rough: f(), roll: f(), inner: f(), grade: f() };
    const nb = Math.ceil(n / BUCKET) + 2;
    for (let i = 0; i < nb; i++) {
      this.obstacles.push([]);
      this.rampBuckets.push([]);
      this.railBuckets.push([]);
    }
    const rng = new Rng(seed ^ 0x5eed);
    this.layoutSections(rng);
    this.buildProfiles();
    this.buildHeights();
    this.placeFeatures(rng);
    this.placeBoxes(rng);
    this.placeNature();
    this.placeProps(rng);
  }

  // --- layout -------------------------------------------------------------
  private layoutSections(rng: Rng) {
    const g = this.biome.gen;
    const mk = (type: Section['type'], d0: number, len: number, o: Partial<Section>): Section => ({
      type, d0, d1: d0 + len, heading: 0, grade: 0.3, w: 22, bowl: 1.2, pipe: 0, wallL: 0.8, wallR: 0.8,
      rough: 1, groom: 1, inner: 0, roll: 0, island: 0, wiggle: 0, ...o,
    });
    const S = this.sections;
    S.push(mk('start', D0, 60 + 130, { grade: 0.27, w: 20, bowl: 0.6, rough: 0.35 }));
    let d = S[0].d1;
    let last: SectionType | undefined;
    let side = rng.sign();
    const end = COURSE_LENGTH - 130;
    while (d < end - 60) {
      const type = rng.weighted(g.sections, last);
      last = type;
      side = -side;
      const turn = side * rng.range(0.18, 0.62) * g.twist;
      let len = 180;
      let o: Partial<Section> = {};
      switch (type) {
        case 'open':
          len = rng.range(170, 260);
          o = { heading: turn, grade: rng.range(0.29, 0.37), w: rng.range(21, 27), wiggle: 0.12 };
          break;
        case 'glade':
          len = rng.range(190, 280);
          o = { heading: turn * 0.7, grade: rng.range(0.32, 0.39), w: rng.range(24, 30), groom: 0, inner: g.gladeDensity, rough: 1.4 };
          break;
        case 'gully':
          len = rng.range(190, 280);
          o = { heading: turn, grade: rng.range(0.3, 0.37), w: rng.range(12, 14.5), bowl: rng.range(3.5, 5), groom: 0.3, wiggle: 0.24, wallL: 1.2, wallR: 1.2 };
          break;
        case 'park':
          len = rng.range(250, 340);
          o = { heading: turn * 0.45, grade: rng.range(0.29, 0.33), w: rng.range(21, 25), rough: 0.35, bowl: 0.5 };
          break;
        case 'ridge': {
          len = rng.range(160, 240);
          const both = rng.chance(0.45);
          const s = rng.sign();
          o = { heading: turn * 0.6, grade: rng.range(0.3, 0.35), w: rng.range(14, 17), bowl: 0.9, groom: 0.6,
            wallL: both || s < 0 ? -1 : 0.9, wallR: both || s > 0 ? -1 : 0.9, rough: 0.6 };
          break;
        }
        case 'chute':
          len = rng.range(110, 160);
          o = { heading: turn * 0.5, grade: rng.range(0.44, 0.54), w: rng.range(10.5, 13), bowl: 1.6, wallL: 1.9, wallR: 1.9, groom: 0.1, rough: 0.9 };
          break;
        case 'rollers':
          len = rng.range(170, 240);
          o = { heading: turn * 0.5, grade: rng.range(0.32, 0.36), w: rng.range(18, 23), roll: rng.range(0.9, 1.25), rough: 0.4 };
          break;
        case 'split':
          len = rng.range(260, 330);
          o = { heading: turn * 0.45, grade: rng.range(0.31, 0.36), w: rng.range(33, 37), island: 1, rough: 0.7, groom: 0.8 };
          break;
        case 'pipe':
          len = rng.range(200, 260);
          o = { heading: turn * 0.35, grade: rng.range(0.3, 0.34), w: 13, bowl: 0, pipe: 1, rough: 0.1 };
          break;
      }
      if (d + len > end - 90) len = end - d;
      const s = mk(type, d, len, o);
      s.grade *= g.grade;
      s.rough *= g.roughness;
      S.push(s);
      d = s.d1;
      if ((type === 'chute' && rng.chance(0.55 + g.drops * 0.45)) || (type === 'ridge' && rng.chance(g.drops * 0.5)))
        this.cliffs.push({ d: d - 18, h: rng.range(4.5, 8.5) });
      else if (type === 'open' && rng.chance(g.drops * 0.35)) this.cliffs.push({ d: d - 30, h: rng.range(3, 5) });
    }
    S.push(mk('finish', d, COURSE_LENGTH + RUNOUT + 1 - d, { grade: 0.27, w: 24, bowl: 1, rough: 0.3 }));
  }

  private buildProfiles() {
    const n = this.rows;
    const S = this.sections;
    let si = 0;
    let x = 0;
    let y = 0;
    let path = 0;
    for (let r = 0; r < n; r++) {
      const d = D0 + r;
      while (si < S.length - 1 && d >= S[si].d1) si++;
      const s = S[si];
      const q = S[Math.max(0, si - 1)];
      const k = smoother((d - s.d0) / 34);
      const kh = smoother((d - s.d0) / 85);
      const mix = (key: keyof Section) => lerp(q[key] as number, s[key] as number, k);
      const wig = (sec: Section) => (sec.wiggle ? sec.wiggle * dsin((d - sec.d0) / 21) * clamp01((d - sec.d0) / 40) * clamp01((sec.d1 - d) / 40) : 0);
      this.phi[r] = lerp(q.heading, s.heading, kh) + wig(s);
      this.w[r] = mix('w');
      this.groom[r] = mix('groom');
      for (const key of ['bowl', 'pipe', 'wallL', 'wallR', 'rough', 'inner'] as const) this.p[key][r] = mix(key);
      this.p.roll[r] = (s.roll || 0) * smoother((d - s.d0) / 40) * smoother((s.d1 - d) / 40);
      let grade = mix('grade');
      for (const c of this.cliffs) grade += 0.13 * smoothstep(c.d, c.d + 8, d) * (1 - smoothstep(c.d + 30, c.d + 60, d));
      // Flatten into the finish corral.
      grade = lerp(grade, 0.03, smoothstep(COURSE_LENGTH + 10, COURSE_LENGTH + 130, d));
      this.p.grade[r] = grade;
      if (r > 0) {
        const c = dcos(this.phi[r]);
        x += dtan(this.phi[r]);
        y -= grade / c;
        path += 1 / c;
      }
      this.cx[r] = x;
      this.E[r] = y;
      this.path[r] = path;
    }
    // High on the valley sides the change from one section to the next takes far longer,
    // otherwise a small difference in steepness adds up to a sheer face across the valley.
    for (const [from, to] of [['wallL', 'farL'], ['wallR', 'farR']] as const) {
      let src = this.p[from];
      for (let pass = 0; pass < 2; pass++) {
        const out = pass ? this.p[to] : new Float32Array(n);
        const R = 95;
        let sum = 0;
        for (let k = -R; k <= R; k++) sum += src[clamp(k, 0, n - 1)];
        for (let r = 0; r < n; r++) {
          out[r] = sum / (2 * R + 1);
          sum += src[Math.min(n - 1, r + R + 1)] - src[Math.max(0, r - R)];
        }
        src = out;
      }
    }
    const yEnd = y;
    for (let r = 0; r < n; r++) {
      this.E[r] -= yEnd;
      const a = Math.max(0, r - 12);
      const b = Math.min(n - 1, r + 12);
      const curv = (this.phi[b] - this.phi[a]) / (b - a);
      this.bank[r] = clamp(-curv * 22, -0.3, 0.3);
    }
  }

  /** Analytic ground height. `r` may be fractional or outside the grid. */
  private raw(u: number, d: number, x: number): number {
    const n = this.rows;
    const rf = clamp(d - D0, 0, n - 1);
    const r = Math.min(n - 2, Math.floor(rf));
    const f = rf - r;
    const at = (a: Float32Array | Float64Array) => a[r] + (a[r + 1] - a[r]) * f;
    const w = at(this.w);
    const au = Math.abs(u);
    const e = Math.max(0, au - w);
    const seed = this.seed;
    let h = at(this.E);
    if (d < D0) h += Math.min((D0 - d) * 0.42, 420);
    else if (d > D0 + n - 1) h -= Math.min((d - D0 - n + 1) * 0.1, 160);

    // Floor.
    const ui = Math.min(au, w) / w;
    const pipe = at(this.p.pipe);
    h += at(this.p.bowl) * ui * ui * (1 - pipe);
    if (pipe > 0) {
      const s = clamp01((au - 4.5) / (w - 4.5));
      h += pipe * 5.2 * s * s;
    }
    h += at(this.bank) * clamp(u, -w - 8, w + 8);
    const roll = at(this.p.roll);
    if (roll > 0) h += roll * dsin((d - D0) * 0.157) * (1 - smoothstep(0, 25, e));

    // Walls or drop-offs.
    if (e > 0) {
      const wall = u < 0 ? at(this.p.wallL) : at(this.p.wallR);
      const deck = pipe * 9;
      const e2 = Math.max(0, e - deck);
      const rise = Math.sqrt(e2 * e2 + 16) - 4;
      const e3 = Math.min(e2, 26);
      const low = Math.sqrt(e3 * e3 + 16) - 4;
      const farWall = u < 0 ? at(this.p.farL) : at(this.p.farR);
      h += low * (wall >= 0 ? wall * 0.72 : wall * 0.95) + (rise - low) * (farWall >= 0 ? farWall * 0.72 : farWall * 0.95);
      const amp = Math.min(e2 * 0.16, 9) + Math.min(e2 * 0.06, 14);
      h += amp * fbm(x / 47, d / 47, seed + 11, 4);
    }
    // Snow surface relief.
    const rough = at(this.p.rough);
    const gr = at(this.groom);
    h += rough * 0.95 * noise2(x / 41, d / 41, seed + 3) * (1 - 0.45 * gr);
    h += rough * 0.22 * noise2(x / 8.5, d / 8.5, seed + 5) * (1 - gr);

    for (const c of this.cliffs) {
      if (d < c.d - 130) continue;
      const dc = c.d + noise2(u / 13, c.d, seed + 21) * 3.2;
      const wid = 1.8 + e * 1.1;
      const t = smoothstep(dc - e * 0.55, dc - e * 0.55 + wid, d);
      h += 0.55 * smoothstep(dc - 9, dc, d) * (1 - t) - c.h * t;
    }
    for (const s of this.sections) {
      if (!s.island || d < s.d0 || d > s.d1) continue;
      const mid = (s.d0 + s.d1) / 2;
      const a = Math.abs(d - mid) / ((s.d1 - s.d0) / 2 - 45);
      if (a >= 1) continue;
      const halfW = 9.5 * Math.sqrt(1 - a * a) + 0.001;
      const b = au / halfW;
      if (b < 1) {
        const k = (1 - b * b) * Math.sqrt(1 - a * a);
        h += k * (6.5 + 3 * noise2(x / 9, d / 9, seed + 33));
      }
    }
    return h;
  }

  private buildHeights() {
    const { rows, H, cx } = this;
    for (let r = 0; r < rows; r++) {
      const d = D0 + r;
      for (let c = 0; c < COLS; c++) {
        const u = c - HALF;
        H[r * COLS + c] = this.raw(u, d, cx[r] + u);
      }
    }
  }

  /** Terrain far from the run: valley sides blending into the surrounding range. */
  outerHeight(x: number, z: number): number {
    const d = -z;
    const u = x - this.centerX(d);
    const au = Math.abs(u);
    const t = smoothstep(220, 900, au) ;
    const far = Math.max(smoothstep(D0 - 40, D0 - 700, d), smoothstep(COURSE_LENGTH + RUNOUT, COURSE_LENGTH + RUNOUT + 900, d), t);
    let near = 0;
    if (far < 1) near = this.raw(clamp(u, -420, 420), d, x);
    // Spurs and couloirs break up the valley sides beyond the ridden corridor.
    const cut = smoothstep(135, 330, au);
    if (cut > 0) near += cut * (1 - far) * (ridged(x / 330, z / 210, this.seed + 61, 5) - 0.42) * 190;
    if (far <= 0) return near;
    return lerp(near, this.backdrop(x, z), far);
  }
  private backdrop(x: number, z: number): number {
    const d = -z;
    const n = this.rows;
    const pk = this.biome.gen.peakHeight;
    const base = this.E[Math.floor(clamp(d - D0, 0, n - 1))] - Math.min(Math.max(0, d - COURSE_LENGTH) * 0.08, 380);
    const u = Math.abs(x - this.centerX(d));
    const dist = Math.sqrt(u * u + Math.max(0, -d, d - COURSE_LENGTH) ** 2);
    const amp = (420 + 780 * smoothstep(1200, 6500, dist)) * pk;
    const m = ridged(x / 2300, z / 2300, this.seed + 51, 6);
    return base * 0.75 + (m - 0.34) * amp * 1.5 + 60;
  }

  // --- queries ------------------------------------------------------------
  private rowf(d: number) {
    return clamp(d - D0, 0, this.rows - 1.001);
  }
  private interp(a: Float64Array | Float32Array, d: number) {
    const rf = this.rowf(d);
    const r = Math.floor(rf);
    return a[r] + (a[r + 1] - a[r]) * (rf - r);
  }
  centerX(d: number) { return this.interp(this.cx, d); }
  heading(d: number) { return this.interp(this.phi, d); }
  halfWidth(d: number) { return this.interp(this.w, d); }
  pathAt(d: number) { return this.interp(this.path, d); }
  pipeAt(d: number) { return this.interp(this.p.pipe, d); }
  wallAt(d: number, u: number) { return this.interp(u < 0 ? this.p.wallL : this.p.wallR, d); }
  sectionAt(d: number): Section {
    for (const s of this.sections) if (d < s.d1) return s;
    return this.sections[this.sections.length - 1];
  }
  /** Natural lane kept clear of trees inside glades. */
  laneU(d: number) {
    return this.halfWidth(d) * 0.5 * dsin(d / 34 + (this.seed % 7));
  }
  terrainAt(x: number, z: number): number {
    const rf = this.rowf(-z);
    const r = Math.floor(rf);
    const f = rf - r;
    const uc = clamp(x - (this.cx[r] + (this.cx[r + 1] - this.cx[r]) * f) + HALF, 0, COLS - 1.001);
    const c = Math.floor(uc);
    const g = uc - c;
    const H = this.H;
    const i = r * COLS + c;
    const a = H[i] + (H[i + 1] - H[i]) * g;
    const b = H[i + COLS] + (H[i + COLS + 1] - H[i + COLS]) * g;
    return a + (b - a) * f;
  }
  private bucket(d: number) {
    return clamp(Math.floor((d - D0) / BUCKET), 0, this.obstacles.length - 1);
  }
  rampAt(x: number, z: number): Ramp | null {
    for (const q of this.rampBuckets[this.bucket(-z)]) {
      const dx = x - q.x;
      const dz = z - q.z;
      const a = dx * q.fx + dz * q.fz;
      if (a < 0 || a > q.len) continue;
      if (Math.abs(-dx * q.fz + dz * q.fx) < q.width / 2) return q;
    }
    return null;
  }
  heightAt(x: number, z: number): number {
    let h = this.terrainAt(x, z);
    const q = this.rampAt(x, z);
    if (q) {
      const a = ((x - q.x) * q.fx + (z - q.z) * q.fz) / q.len;
      const b = Math.abs(-(x - q.x) * q.fz + (z - q.z) * q.fx);
      h += q.height * a * a * clamp01((q.width / 2 - b) / 0.35);
    }
    return h;
  }
  sample(x: number, z: number, out: GroundSample): GroundSample {
    const ramp = this.rampAt(x, z);
    out.h = this.heightAt(x, z);
    out.ramp = ramp;
    const e = 0.7;
    let gx: number;
    let gz: number;
    gx = (this.terrainAt(x + e, z) - this.terrainAt(x - e, z)) / (2 * e);
    gz = (this.terrainAt(x, z + e) - this.terrainAt(x, z - e)) / (2 * e);
    if (ramp) {
      const a = ((x - ramp.x) * ramp.fx + (z - ramp.z) * ramp.fz) / ramp.len;
      const sl = (2 * ramp.height * a) / ramp.len;
      gx += sl * ramp.fx;
      gz += sl * ramp.fz;
    }
    const l = 1 / Math.sqrt(gx * gx + gz * gz + 1);
    out.nx = -gx * l;
    out.ny = l;
    out.nz = -gz * l;
    const d = -z;
    const u = x - this.centerX(d);
    const e2 = Math.abs(u) - this.halfWidth(d);
    out.powder = clamp01((1 - this.interp(this.groom, d)) * 0.8 + clamp01(e2 / 5));
    out.ice = ramp ? 0 : this.iceAt(x, d, e2);
    return out;
  }
  iceAt(x: number, d: number, e: number): number {
    const ice = this.biome.gen.ice;
    if (ice <= 0 || d < 60 || d > COURSE_LENGTH) return 0;
    const v = fbm(x / 26, d / 44, this.seed + 71, 2);
    return smoothstep(0.42 - ice * 0.55, 0.5 - ice * 0.55, v) * (1 - clamp01(e / 6));
  }
  forObstacles(d0: number, d1: number, fn: (o: Obstacle) => void) {
    const a = this.bucket(d0);
    const b = this.bucket(d1);
    for (let i = a; i <= b; i++) for (const o of this.obstacles[i]) fn(o);
  }
  toWorld(d: number, u: number): { x: number; z: number } {
    return { x: this.centerX(d) + u, z: -d };
  }

  // --- features -----------------------------------------------------------
  private addRamp(d: number, u: number, size: Ramp['size'], headingOffset = 0): Ramp {
    const dims = { lead: [6, 3.4, 1.0], s: [9.5, 5, 1.25], m: [11.5, 6, 2.15], l: [14, 8, 3.4] }[size];
    const { x, z } = this.toWorld(d, u);
    const a = this.heading(d + 6) + headingOffset;
    const q: Ramp = { x, z, d, u, fx: dsin(a), fz: -dcos(a), len: dims[0], width: dims[1], height: dims[2], size };
    this.ramps.push(q);
    for (let b = this.bucket(d - 6); b <= this.bucket(d + q.len + 6); b++) this.rampBuckets[b].push(q);
    return q;
  }
  private addRail(d: number, u: number, len: number, kind: RailKind, shape: 'flat' | 'kink' | 'rainbow' | 'down', lead = true) {
    if (lead) this.addRamp(d - 6.2, u, 'lead');
    const w0 = this.halfWidth(d);
    const cos = dcos(this.heading(d + len / 2));
    const dl = len * cos;
    const n = Math.max(2, Math.ceil(len / 2));
    const base = kind === 'log' ? 0.85 : 1.0;
    // Ends sit on straight chords so the bar reads as rigid steel rather than draped cloth.
    const ground = (t: number) => {
      const p = this.toWorld(d + t * dl, u * (this.halfWidth(d + t * dl) / w0));
      return { x: p.x, z: p.z, y: this.terrainAt(p.x, p.z) };
    };
    const chord = Math.max(1, Math.round(len / 14));
    const pts = new Float32Array((n + 1) * 3);
    const cum = new Float32Array(n + 1);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const g = ground(t);
      const c = Math.min(chord - 1, Math.floor(t * chord));
      const a = ground(c / chord);
      const b = ground((c + 1) / chord);
      let y = Math.max(lerp(a.y, b.y, t * chord - c), g.y - 0.3) + base;
      if (shape === 'rainbow') y += 1.7 * 4 * t * (1 - t);
      else if (shape === 'kink') y += 1.0 * clamp01((t - 0.15) / 0.2) * (1 - clamp01((t - 0.62) / 0.2));
      else if (shape === 'down') y += 0.5 * clamp01(t / 0.3);
      pts[i * 3] = g.x;
      pts[i * 3 + 1] = y;
      pts[i * 3 + 2] = g.z;
      if (i > 0) {
        const dx = pts[i * 3] - pts[i * 3 - 3];
        const dy = pts[i * 3 + 1] - pts[i * 3 - 2];
        const dz = pts[i * 3 + 2] - pts[i * 3 - 1];
        cum[i] = cum[i - 1] + Math.sqrt(dx * dx + dy * dy + dz * dz);
      }
    }
    const rail: Rail = {
      id: this.rails.length, kind, pts, cum, length: cum[n],
      width: kind === 'box' ? 0.6 : kind === 'tube' ? 0.55 : kind === 'log' ? 0.45 : 0.16, d0: d, d1: d + dl, u,
    };
    this.rails.push(rail);
    for (let b = this.bucket(d - 4); b <= this.bucket(d + dl + 4); b++) this.railBuckets[b].push(rail);
  }
  private railKind(rng: Rng): RailKind {
    const st = this.biome.gen.railStyle;
    if (st === 'log') return rng.pick(['log', 'log', 'box'] as const);
    if (st === 'mixed') return rng.pick(['log', 'rail', 'tube', 'box'] as const);
    return rng.pick(['rail', 'rail', 'box', 'tube'] as const);
  }
  private placeFeatures(rng: Rng) {
    const shape = () => rng.pick(['flat', 'kink', 'rainbow', 'down'] as const);
    const nearCliff = (d: number) => this.cliffs.some((c) => d > c.d - 45 && d < c.d + 55);
    for (const s of this.sections) {
      const w = s.w;
      if (s.type === 'park') {
        let d = s.d0 + 48;
        let kick = rng.chance(0.5);
        while (d < s.d1 - 45) {
          if (kick) {
            const big = rng.chance(0.5);
            if (big) {
              this.addRamp(d, 0, 'l');
              this.addRamp(d + 3, -w * 0.62, 's');
              this.addRamp(d + 3, w * 0.62, 's');
            } else {
              this.addRamp(d, -w * 0.38, 'm');
              this.addRamp(d, w * 0.38, 'm');
            }
            d += rng.range(78, 92);
          } else {
            const n = rng.int(2, 3);
            for (let i = 0; i < n; i++) {
              const u = n === 2 ? (i - 0.5) * w * 0.85 : (i - 1) * w * 0.6;
              this.addRail(d + (n === 3 && i === 1 ? 9 : 0), u, rng.range(18, 34), this.railKind(rng), shape());
            }
            d += rng.range(58, 70);
          }
          kick = !kick;
        }
      } else if (s.type === 'split') {
        const ps = rng.sign();
        let d = s.d0 + 60;
        while (d < s.d1 - 55) {
          if (rng.chance(0.5)) this.addRail(d, ps * w * 0.6, rng.range(26, 44), this.railKind(rng), shape());
          else this.addRamp(d, ps * w * 0.6, rng.pick(['m', 'l'] as const));
          d += rng.range(70, 90);
        }
        this.addRamp((s.d0 + s.d1) / 2 + rng.range(-20, 20), -ps * w * 0.6, 's');
      } else if (s.type === 'open' || s.type === 'rollers') {
        const d = lerp(s.d0, s.d1, rng.range(0.4, 0.62));
        if (!nearCliff(d)) {
          if (rng.chance(0.5)) this.addRamp(d, rng.range(-0.4, 0.4) * w, rng.pick(['s', 'm'] as const));
          else this.addRail(d, rng.range(-0.5, 0.5) * w, rng.range(20, 30), this.railKind(rng), 'flat');
        }
      } else if (s.type === 'glade') {
        for (const t of [0.3, 0.68]) {
          const d = lerp(s.d0, s.d1, t);
          this.addRail(d, this.laneU(d) * 0.9, rng.range(14, 20), 'log', 'flat');
        }
      } else if (s.type === 'gully') {
        const d = lerp(s.d0, s.d1, rng.range(0.35, 0.65));
        if (rng.chance(0.6)) this.addRail(d, 0, rng.range(20, 34), this.railKind(rng), 'flat');
        else this.addRamp(d, 0, 'm');
      } else if (s.type === 'ridge') {
        const d = s.d0 + 55;
        if (rng.chance(0.6)) this.addRail(d, rng.range(-0.3, 0.3) * w, rng.range(36, 60), this.railKind(rng), 'flat');
        else this.addRamp(d, 0, 's');
      }
    }
  }

  private placeBoxes(rng: Rng) {
    let d = 170;
    while (d < COURSE_LENGTH - 140) {
      const s = this.sectionAt(d);
      // Keep rows off ramps so nobody has to choose between a trick and an item by accident.
      let tries = 0;
      while (tries++ < 12 && this.ramps.some((q) => d > q.d - 14 && d < q.d + q.len + 10)) d += 6;
      const w = this.halfWidth(d);
      const us = s.type === 'split' ? [-0.78, -0.62, -0.46, 0.46, 0.62, 0.78] : w < 15 ? [-0.6, -0.2, 0.2, 0.6] : [-0.66, -0.33, 0, 0.33, 0.66];
      for (const k of us) {
        const u = k * w;
        const { x, z } = this.toWorld(d, u);
        this.boxes.push({ id: this.boxes.length, x, y: this.terrainAt(x, z) + 1.25, z, d, u });
      }
      d += rng.range(215, 270);
    }
  }

  // --- nature -------------------------------------------------------------
  private addObstacle(o: Obstacle) {
    this.obstacles[this.bucket(-o.z)].push(o);
  }
  private featureClear(d: number, u: number): boolean {
    for (const q of this.ramps) if (d > q.d - 22 && d < q.d + 62 && Math.abs(u - q.u) < q.width / 2 + 3) return false;
    for (const r of this.rails) if (d > r.d0 - 26 && d < r.d1 + 26 && Math.abs(u - r.u) < 4.5) return false;
    for (const b of this.boxes) if (Math.abs(d - b.d) < 14 && Math.abs(u - b.u) < 3) return false;
    return true;
  }
  private placeNature() {
    const g = this.biome.gen;
    const seed = this.seed;
    const kinds = Object.keys(g.trees) as TreeKind[];
    const wsum = kinds.reduce((a, k) => a + g.trees[k]!, 0);
    const kindFor = (h: number): TreeKind => {
      let r = h * wsum;
      for (const k of kinds) {
        r -= g.trees[k]!;
        if (r <= 0) return k;
      }
      return kinds[0];
    };
    const cell = 5;
    for (let ci = 0; ci * cell < this.rows - 1; ci++) {
      for (let cj = -25; cj < 25; cj++) {
        const h1 = hash01(ci, cj, seed + 201);
        const h2 = hash01(ci, cj, seed + 202);
        const h3 = hash01(ci, cj, seed + 203);
        const h4 = hash01(ci, cj, seed + 204);
        const d = D0 + (ci + 0.1 + 0.8 * h1) * cell;
        const u = (cj + 0.1 + 0.8 * h2) * cell;
        const w = this.halfWidth(d);
        const e = Math.abs(u) - w;
        const { x, z } = this.toWorld(d, u);
        const s = this.sectionAt(d);
        const sl = Math.abs(this.terrainAt(x + 1, z) - this.terrainAt(x - 1, z)) / 2;
        const cliffy = this.cliffs.some((c) => d > c.d - 8 && d < c.d + 14);
        const clump = noise2(x / 38, d / 38, seed + 61);
        let dens = 0;
        let rockD = 0;
        const onIsland = s.island > 0 && Math.abs(u) < 7 && Math.abs(d - (s.d0 + s.d1) / 2) < (s.d1 - s.d0) / 2 - 60;
        const pipeDeck = this.pipeAt(d) > 0.3 ? 9 : 0;
        if (onIsland) {
          dens = g.treeDensity * 0.9;
          rockD = g.rockDensity;
        } else if (e > 3 + pipeDeck) {
          const falls = this.wallAt(d, u) < 0;
          dens = g.treeDensity * clamp01(0.55 + clump * 1.3) * (falls ? 0.35 : 1) * smoothstep(2, 12, e);
          rockD = g.rockDensity * clamp01(0.5 - clump) * (s.type === 'chute' ? 2.4 : 1);
        } else if (e < -2 && s.type === 'glade' && d > s.d0 + 25 && d < s.d1 - 20) {
          if (Math.abs(u - this.laneU(d)) > 4.5 && this.featureClear(d, u)) dens = s.inner;
        }
        if (d > COURSE_LENGTH - 60 && e < 14) dens = rockD = 0;
        if (d < 40 && e < 10) dens = rockD = 0;
        if (sl < 1.1 && !cliffy && h3 < dens && kinds.length) {
          const sc = 0.62 + 0.75 * h4;
          const y = this.terrainAt(x, z);
          this.trees.push({ x, y, z, s: sc, rot: h1 * 6.283, kind: kindFor(h2 * 0.999), v: Math.floor(h4 * 2.999), far: false });
          this.addObstacle({ x, z, y0: y - 1, y1: y + 7 * sc, r: 0.22 + 0.16 * sc, soft: false });
        } else if (h3 > 1 - rockD * 0.5 && (e > 4 + pipeDeck || onIsland)) {
          const sc = 0.5 + 2.6 * h4 * h4 + (e > 25 ? 1.8 * h1 : 0);
          const sy = 0.6 + 0.8 * h2;
          const y = this.terrainAt(x, z);
          this.rocks.push({ x, y: y - sc * 0.25 * sy, z, s: sc, sy, rot: h1 * 6.283, v: Math.floor(h2 * 3.999) });
          this.addObstacle({ x, z, y0: y - 2, y1: y + sc * sy * 0.8, r: sc * 0.8, soft: false });
        }
      }
    }
    // Distant forest: visual only.
    if (kinds.length) {
      const c2 = 11;
      for (let ci = 0; ci * c2 < this.rows + 200; ci++) {
        for (let cj = -44; cj < 44; cj++) {
          const h1 = hash01(ci, cj, seed + 301);
          const h2 = hash01(ci, cj, seed + 302);
          const u = (cj + h1) * c2;
          if (Math.abs(u) < 126) continue;
          const d = D0 - 100 + (ci + h2) * c2;
          const { x, z } = this.toWorld(d, u);
          if (hash01(ci, cj, seed + 303) > g.treeDensity * 1.3 * clamp01(0.45 + 1.4 * noise2(x / 120, d / 120, seed + 62))) continue;
          const y = this.outerHeight(x, z);
          if (Math.abs(this.outerHeight(x + 4, z) - y) > 4.4) continue;
          this.trees.push({ x, y, z, s: 0.8 + 0.7 * h1, rot: h2 * 6.283, kind: kindFor(h2 * 0.999), v: Math.floor(h1 * 2.999), far: true });
        }
      }
    }
  }

  private placeProps(rng: Rng) {
    const add = (kind: Prop['kind'], d: number, u: number, o: Partial<Prop> = {}) => {
      const { x, z } = this.toWorld(d, u);
      this.props.push({ kind, x, y: this.terrainAt(x, z), z, rot: -this.heading(d), s: 1, side: u < 0 ? -1 : 1, span: 0, ...o });
    };
    for (let d = 20; d <= COURSE_LENGTH; d += 22) {
      const w = this.halfWidth(d);
      add('marker', d, -w - 0.5);
      add('marker', d, w + 0.5);
    }
    const kinds = this.biome.gen.props;
    const clearD = (d: number) => !this.cliffs.some((c) => Math.abs(d - c.d) < 25);
    if (kinds.includes('torii')) {
      for (let d = 260; d < COURSE_LENGTH - 120; d += rng.range(300, 420)) {
        const w = this.halfWidth(d);
        if (w > 28 || !clearD(d)) continue;
        // Wide gates straddle the whole run; the posts stand just off the piste.
        const span = w + 1.6;
        add('torii', d, 0, { span });
        for (const s of [-1, 1]) {
          const { x, z } = this.toWorld(d, s * span * dcos(this.heading(d)));
          const y = this.terrainAt(x, z);
          this.addObstacle({ x, z, y0: y - 1, y1: y + 12, r: 0.6, soft: false });
        }
      }
    }
    if (kinds.includes('arch')) {
      for (let d = 340; d < COURSE_LENGTH - 150; d += rng.range(420, 620)) {
        const w = this.halfWidth(d);
        if (w > 24 || !clearD(d) || this.wallAt(d, 1) < 0.4 || this.wallAt(d, -1) < 0.4) continue;
        add('arch', d, 0, { span: w + 7, s: rng.range(0.85, 1.25) });
      }
    }
    if (kinds.includes('lamp') || kinds.includes('lantern')) {
      const lamp = kinds.includes('lamp');
      let side = 1;
      for (let d = 10; d < COURSE_LENGTH + 90; d += lamp ? 38 : 64) {
        side = -side;
        const u = side * (this.halfWidth(d) + (lamp ? 2.6 : 2));
        if (this.wallAt(d, u) < 0) continue;
        add(lamp ? 'lamp' : 'lantern', d, u + (this.pipeAt(d) > 0.3 ? side * 6 : 0));
        const p = this.props[this.props.length - 1];
        this.addObstacle({ x: p.x, z: p.z, y0: p.y - 1, y1: p.y + 8, r: 0.25, soft: false });
      }
    }
    if (kinds.includes('lift')) {
      const side = rng.sign();
      for (let d = 60; d < COURSE_LENGTH - 60; d += 92) {
        let e = 0;
        for (let k = -46; k <= 46; k += 23) e = Math.max(e, this.halfWidth(d + k));
        const u = side * (52 + rng.range(-1, 1) * 0.5);
        if (e > 44) continue;
        add('lift', d, u);
      }
    }
  }
}

export function randomSeed(): number {
  return 1 + Math.floor(Math.random() * 999999);
}
