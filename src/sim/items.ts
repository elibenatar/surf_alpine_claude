import { COURSE_LENGTH, type Course } from './course';
import { Rng, clamp, damp, lerp, wrapAngle } from '../core/math';
import type { CrashCause } from './rider';

export const ITEMS = ['none', 'green', 'red', 'blue', 'cocoa', 'cocoa3', 'shield', 'ice', 'fake', 'blizzard', 'avalanche', 'yeti'] as const;
export type ItemId = (typeof ITEMS)[number];
export const ITEM_INFO: Record<ItemId, { name: string; hint: string }> = {
  none: { name: '', hint: '' },
  green: { name: 'Green snowball', hint: 'Rolls straight and bounces off trees' },
  red: { name: 'Red snowball', hint: 'Homes in on the rider ahead' },
  blue: { name: 'Blue snowball', hint: 'Hunts whoever is in first' },
  cocoa: { name: 'Hot cocoa', hint: 'Burst of speed' },
  cocoa3: { name: 'Triple cocoa', hint: 'Three bursts of speed' },
  shield: { name: 'Ice shield', hint: 'Blocks one hit' },
  ice: { name: 'Ice patch', hint: 'Drop it behind you' },
  fake: { name: 'Fake item box', hint: 'Drop it and look innocent' },
  blizzard: { name: 'Blizzard', hint: 'Whites out everyone ahead' },
  avalanche: { name: 'Avalanche', hint: 'Surf it down the hill' },
  yeti: { name: 'Yeti', hint: 'Fast and unstoppable' },
};

export const BLUE_DODGE_POINTS = 280;
export const BLUE_LOCK_TIME = 2.4;
export const ROLL_TIME = 1.5;
const BOX_RESPAWN = 4;

// Weights at the front, middle and back of the pack.
const ODDS: Record<Exclude<ItemId, 'none'>, [number, number, number]> = {
  green: [24, 20, 4],
  red: [0, 24, 12],
  blue: [0, 3, 8],
  cocoa: [10, 16, 10],
  cocoa3: [0, 9, 18],
  shield: [24, 10, 3],
  ice: [24, 8, 0],
  fake: [18, 6, 0],
  blizzard: [0, 6, 10],
  avalanche: [0, 2, 12],
  yeti: [0, 1, 20],
};
/** rank01: 0 is first place, 1 is last. */
export function itemOdds(rank01: number, blueAllowed = true): [ItemId, number][] {
  const out: [ItemId, number][] = [];
  for (const [id, w] of Object.entries(ODDS) as [ItemId, [number, number, number]][]) {
    if (id === 'blue' && !blueAllowed) continue;
    const v = rank01 < 0.5 ? lerp(w[0], w[1], rank01 * 2) : lerp(w[1], w[2], rank01 * 2 - 1);
    if (v > 0) out.push([id, v]);
  }
  return out;
}
export function rollItem(rng: Rng, rank01: number, blueAllowed = true): ItemId {
  const odds = itemOdds(rank01, blueAllowed);
  let r = rng.next() * odds.reduce((a, [, w]) => a + w, 0);
  for (const [id, w] of odds) if ((r -= w) <= 0) return id;
  return 'green';
}

export type BallKind = 'green' | 'red' | 'blue';
export interface Ball {
  id: number; kind: BallKind; owner: number; target: number;
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  age: number; bounces: number; lock: number; straight: boolean;
}
export interface Hazard { id: number; kind: 'ice' | 'fake'; owner: number; x: number; y: number; z: number; age: number }
export interface Avalanche { id: number; owner: number; d: number; speed: number; age: number; life: number }

/** What the item world needs to know about each rider. */
export interface Target {
  slot: number;
  x: number; y: number; z: number;
  px: number; py: number; pz: number; // position last tick, for swept tests
  vx: number; vz: number;
  yaw: number;
  live: number;
  untouchable: boolean;
  yeti: boolean;
  racing: boolean;
  rank: number; // 0-based
}
export type ItemEvent =
  | { t: 'hit'; slot: number; by: number; cause: CrashCause }
  | { t: 'slip'; slot: number; by: number }
  | { t: 'pop'; id: number; kind: BallKind; x: number; y: number; z: number }
  | { t: 'hazard'; h: Hazard }
  | { t: 'hazardGone'; id: number }
  | { t: 'box'; id: number; slot: number }
  | { t: 'lock'; slot: number }
  | { t: 'dodged'; slot: number }
  | { t: 'avalanche'; a: Avalanche }
  | { t: 'blizzard'; by: number; slots: number[] };

/** Runs on the host only. Everything thrown, dropped or rolling lives here. */
export class ItemWorld {
  balls: Ball[] = [];
  hazards: Hazard[] = [];
  avalanches: Avalanche[] = [];
  boxTimer: Float32Array;
  private nextId = 1;
  events: ItemEvent[] = [];

  constructor(readonly course: Course) {
    this.boxTimer = new Float32Array(course.boxes.length);
  }
  get blueActive() {
    return this.balls.some((b) => b.kind === 'blue');
  }

  use(item: ItemId, who: Target, aim: number, all: Target[]) {
    const c = this.course;
    const fx = Math.sin(who.yaw);
    const fz = -Math.cos(who.yaw);
    const sp = Math.hypot(who.vx, who.vz);
    if (item === 'green' || item === 'red') {
      const back = aim < 0;
      const v = back ? -14 : Math.max(sp + 24, 44);
      const o = back ? -2.4 : 2.4;
      // Throw along the hill, not level with the horizon, or it sails over everyone close by.
      const dir = Math.sign(v) * 8;
      const fall = (c.heightAt(who.x + fx * dir, who.z + fz * dir) - c.heightAt(who.x, who.z)) / 8;
      let target = -1;
      if (item === 'red' && !back) {
        const t = all.find((a) => a.racing && a.rank === who.rank - 1);
        if (t) target = t.slot;
      }
      this.balls.push({
        id: this.nextId++, kind: item, owner: who.slot, target, x: who.x + fx * o, y: who.y + 0.8, z: who.z + fz * o,
        vx: fx * v, vy: fall * Math.abs(v) + 0.8, vz: fz * v, age: 0, bounces: 0, lock: 0, straight: target < 0,
      });
    } else if (item === 'blue') {
      this.balls.push({
        id: this.nextId++, kind: 'blue', owner: who.slot, target: -1, x: who.x, y: who.y + 3, z: who.z,
        vx: 0, vy: 0, vz: -40, age: 0, bounces: 0, lock: 0, straight: false,
      });
    } else if (item === 'ice' || item === 'fake') {
      const ahead = aim > 0;
      const o = ahead ? 34 : -4;
      const x = who.x + fx * o;
      const z = who.z + fz * o;
      const h: Hazard = { id: this.nextId++, kind: item, owner: who.slot, x, y: c.heightAt(x, z), z, age: 0 };
      this.hazards.push(h);
      this.events.push({ t: 'hazard', h: { ...h } });
      if (this.hazards.length > 40) this.dropHazard(this.hazards[0]);
    } else if (item === 'avalanche') {
      const a: Avalanche = { id: this.nextId++, owner: who.slot, d: -who.z - 8, speed: Math.max(41, sp + 6), age: 0, life: 8.5 };
      this.avalanches.push(a);
      this.events.push({ t: 'avalanche', a: { ...a } });
    } else if (item === 'blizzard') {
      const ahead = all.filter((t) => t.racing && t.slot !== who.slot && (who.rank === 0 || t.rank < who.rank)).map((t) => t.slot);
      this.events.push({ t: 'blizzard', by: who.slot, slots: ahead });
    }
  }

  private dropHazard(h: Hazard) {
    this.hazards.splice(this.hazards.indexOf(h), 1);
    this.events.push({ t: 'hazardGone', id: h.id });
  }
  private pop(b: Ball) {
    const i = this.balls.indexOf(b);
    if (i >= 0) this.balls.splice(i, 1);
    this.events.push({ t: 'pop', id: b.id, kind: b.kind, x: b.x, y: b.y, z: b.z });
  }

  step(dt: number, riders: Target[], takeBox: (slot: number, box: number) => boolean) {
    for (let i = 0; i < this.boxTimer.length; i++) if (this.boxTimer[i] > 0) this.boxTimer[i] -= dt;
    for (const r of riders) {
      if (!r.racing) continue;
      const d = -r.z;
      const pd = -r.pz;
      for (const b of this.course.boxes) {
        if (b.d < Math.min(pd, d) - 1.5 || b.d > Math.max(pd, d) + 1.5 || this.boxTimer[b.id] > 0) continue;
        if (sweptDist(r, b.x, b.z) < 1.5 && Math.abs(r.y + 0.9 - b.y) < 2.6 && takeBox(r.slot, b.id)) {
          this.boxTimer[b.id] = BOX_RESPAWN;
          this.events.push({ t: 'box', id: b.id, slot: r.slot });
        }
      }
      for (const h of [...this.hazards]) {
        if (h.owner === r.slot && h.age < 1) continue;
        const rad = h.kind === 'ice' ? 1.9 : 1.35;
        if (Math.abs(r.z - h.z) > 6 || sweptDist(r, h.x, h.z) > rad) continue;
        const above = r.y - h.y;
        if (above > (h.kind === 'ice' ? 0.35 : 1.9)) continue;
        this.dropHazard(h);
        if (r.yeti) continue;
        if (h.kind === 'ice') this.events.push({ t: 'slip', slot: r.slot, by: h.owner });
        else this.events.push({ t: 'hit', slot: r.slot, by: h.owner, cause: 'fake' });
      }
      if (r.yeti)
        for (const o of riders)
          if (o !== r && o.racing && !o.untouchable && Math.hypot(o.x - r.x, o.z - r.z) < 2.3 && Math.abs(o.y - r.y) < 2.5)
            this.events.push({ t: 'hit', slot: o.slot, by: r.slot, cause: 'yeti' });
    }
    for (const h of [...this.hazards]) {
      h.age += dt;
      if (h.age > 60) this.dropHazard(h);
    }
    for (const b of [...this.balls]) this.stepBall(b, dt, riders);
    for (const a of [...this.avalanches]) {
      a.age += dt;
      a.d += a.speed * dt;
      if (a.age > a.life || a.d > COURSE_LENGTH + 20) {
        this.avalanches.splice(this.avalanches.indexOf(a), 1);
        continue;
      }
      for (const r of riders) {
        if (!r.racing || r.slot === a.owner || r.untouchable) continue;
        const d = -r.z;
        if (d < a.d + 1 && d > a.d - 16 && r.y - this.course.heightAt(r.x, r.z) < 5)
          this.events.push({ t: 'hit', slot: r.slot, by: a.owner, cause: 'avalanche' });
      }
    }
  }

  private stepBall(b: Ball, dt: number, riders: Target[]) {
    const c = this.course;
    b.age += dt;
    if (b.kind === 'blue') {
      this.stepBlue(b, dt, riders);
      return;
    }
    if (b.age > (b.kind === 'red' ? 14 : 9) || -b.z > COURSE_LENGTH + 60) return this.pop(b);
    if (!b.straight) {
      const t = riders[b.target];
      if (!t || !t.racing) b.straight = true;
      else {
        const dist = Math.hypot(t.x - b.x, t.z - b.z);
        const d = -b.z;
        let ax: number;
        let az: number;
        if (dist < 48) {
          const lead = Math.min(0.5, dist / 60);
          ax = t.x + t.vx * lead - b.x;
          az = t.z + t.vz * lead - b.z;
        } else {
          // Follow the run until the target is in sight, drifting towards their line.
          const look = 16;
          const tu = t.x - c.centerX(-t.z);
          const w = c.halfWidth(d + look) * 0.7;
          let u = clamp(tu, -w, w);
          if (c.sectionAt(d + look).island) u = (b.x - c.centerX(d) >= 0 ? 1 : -1) * w * 0.85;
          ax = c.centerX(d + look) + u - b.x;
          az = -look;
        }
        const cur = Math.atan2(b.vx, -b.vz);
        const off = wrapAngle(Math.atan2(ax, -az) - cur);
        const rate = (dist < 16 ? 7 : 3) * dt;
        const turn = clamp(off, -rate, rate);
        const tv = Math.hypot(t.vx, t.vz);
        // Ran past them: drop back rather than circling at full speed.
        const want = dist < 30 && Math.abs(off) > 1.2 ? tv * 0.45 + 4 : dist < 16 ? tv + 9 : Math.max(43, tv + 14);
        const sp = damp(Math.hypot(b.vx, b.vz), want, dist < 30 ? 5 : 2, dt);
        b.vx = Math.sin(cur + turn) * sp;
        b.vz = -Math.cos(cur + turn) * sp;
      }
    }
    b.vy -= 22 * dt;
    const ox = b.x;
    const oz = b.z;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;
    const h = c.heightAt(b.x, b.z) + 0.55;
    if (b.y < h) {
      const rise = h - b.y;
      const run = Math.hypot(b.vx, b.vz) * dt;
      // Rolling into something near vertical: bounce back off it.
      if (rise > run * 1.3 + 0.12 && b.age > 0.1) {
        const u = b.x - c.centerX(-b.z);
        b.vx = -Math.sign(u || 1) * Math.abs(b.vx) * 0.9;
        b.x = ox;
        b.bounces++;
      }
      b.y = h;
      const slope = (h - (c.heightAt(ox, oz) + 0.55)) / dt;
      b.vy = Math.max(slope, -b.vy * 0.25);
    }
    // Trees and rocks stop reds; greens ricochet.
    let gone = false;
    c.forObstacles(-b.z - 3, -b.z + 3, (o) => {
      if (gone) return;
      const dx = b.x - o.x;
      const dz = b.z - o.z;
      const rr = o.r + 0.5;
      if (dx * dx + dz * dz > rr * rr || b.y > o.y1 || b.y < o.y0) return;
      if (b.kind === 'red' || ++b.bounces > 5) {
        gone = true;
        return;
      }
      const l = Math.hypot(dx, dz) || 1;
      const nx = dx / l;
      const nz = dz / l;
      const vn = b.vx * nx + b.vz * nz;
      if (vn < 0) {
        b.vx -= 2 * vn * nx;
        b.vz -= 2 * vn * nz;
      }
      b.x = o.x + nx * rr;
      b.z = o.z + nz * rr;
    });
    const w = c.halfWidth(-b.z);
    const u = b.x - c.centerX(-b.z);
    if (b.straight && Math.abs(u) > w + 5) {
      if (c.wallAt(-b.z, u) < 0) gone = gone || Math.abs(u) > w + 20;
      else if (Math.sign(b.vx) === Math.sign(u)) {
        b.vx *= -0.95;
        if (++b.bounces > 5) gone = true;
      }
    }
    if (gone) return this.pop(b);
    for (const z of [...this.hazards])
      if (Math.hypot(z.x - b.x, z.z - b.z) < 1.8 && Math.abs(z.y - b.y) < 2.5 && !(z.owner === b.owner && z.age < 0.3)) {
        this.dropHazard(z);
        return this.pop(b);
      }
    for (const o of this.balls)
      if (o !== b && o.kind !== 'blue' && Math.hypot(o.x - b.x, o.z - b.z) < 1.3 && Math.abs(o.y - b.y) < 1.5) {
        this.pop(o);
        return this.pop(b);
      }
    for (const r of riders) {
      if (!r.racing || (r.slot === b.owner && b.age < 1)) continue;
      const dx = r.x - b.x;
      const dz = r.z - b.z;
      if (dx * dx + dz * dz > 1.55 * 1.55 || b.y - r.y > 2.6 || r.y - b.y > (b.straight ? 1.1 : 1.6)) continue;
      if (!r.untouchable) this.events.push({ t: 'hit', slot: r.slot, by: b.owner, cause: b.kind });
      return this.pop(b);
    }
  }

  private stepBlue(b: Ball, dt: number, riders: Target[]) {
    const c = this.course;
    if (b.lock <= 0) {
      const lead = riders.filter((r) => r.racing).sort((a, z) => a.rank - z.rank)[0];
      if (!lead || b.age > 45) return this.pop(b);
      b.target = lead.slot;
      const d = -b.z;
      const gap = -lead.z - d;
      if (Math.abs(gap) < 10) {
        b.lock = BLUE_LOCK_TIME;
        this.events.push({ t: 'lock', slot: lead.slot });
        return;
      }
      const sp = clamp(Math.abs(gap) * 1.6, 62, 105) * Math.sign(gap);
      const nd = d + sp * dt;
      const k = clamp(1 - Math.abs(gap) / 90, 0, 1);
      const tx = lerp(c.centerX(nd) + Math.sin(b.age * 2.2) * c.halfWidth(nd) * 0.3, lead.x, k);
      const nx = damp(b.x, tx, 6, dt);
      b.vx = (nx - b.x) / dt;
      b.x = nx;
      b.z = -nd;
      b.vz = -sp;
      b.y = damp(b.y, Math.max(c.terrainAt(b.x, b.z), c.terrainAt(b.x, b.z - 12)) + 6, 7, dt);
      return;
    }
    const t = riders[b.target];
    if (!t || !t.racing) return this.pop(b);
    b.lock -= dt;
    const drop = clamp(b.lock / 0.32, 0, 1);
    const a = b.age * 7;
    b.x = damp(b.x, t.x + Math.cos(a) * 1.6 * drop, 22, dt);
    b.z = damp(b.z, t.z + Math.sin(a) * 1.6 * drop + t.vz * 0.04, 22, dt);
    b.y = damp(b.y, t.y + 1 + 4.6 * drop, 18, dt);
    if (b.lock > 0) return;
    b.x = t.x;
    b.y = t.y + 0.8;
    b.z = t.z;
    if (t.live >= BLUE_DODGE_POINTS) this.events.push({ t: 'dodged', slot: t.slot });
    else
      for (const r of riders)
        if (r.racing && !r.untouchable && Math.hypot(r.x - t.x, r.z - t.z) < 6.5 && Math.abs(r.y - t.y) < 5)
          this.events.push({ t: 'hit', slot: r.slot, by: b.owner, cause: 'blue' });
    this.pop(b);
  }
}

function sweptDist(r: Target, x: number, z: number): number {
  const dx = r.x - r.px;
  const dz = r.z - r.pz;
  const l = dx * dx + dz * dz;
  // A teleport (reset) is not a path.
  if (l > 400) return Math.hypot(r.x - x, r.z - z);
  const t = l > 0 ? clamp(((x - r.px) * dx + (z - r.pz) * dz) / l, 0, 1) : 0;
  return Math.hypot(r.px + dx * t - x, r.pz + dz * t - z);
}
