import type { Course } from './course';
import { Mode, noInput, type Rider, type RiderInput } from './rider';
import { Rng, clamp, wrapAngle } from '../core/math';

/** Drives a rider with the same inputs a person has. */
export class Bot {
  input: RiderInput = noInput();
  private think = 0;
  private targetU = 0;
  private goalRamp = -1;
  private plan: { spin: number; flip: number; grab: number } | null = null;
  private rng: Rng;
  private bias: number;
  private wantsBoxes = true;
  private noise = 0;

  constructor(readonly rider: Rider, readonly skill: number, seed: number) {
    this.rng = new Rng(seed);
    this.bias = this.rng.range(-0.5, 0.5);
  }

  update(dt: number, hasItem: boolean, hazards: { x: number; z: number; r: number }[] = []) {
    const r = this.rider;
    const c = r.course;
    const i = this.input;
    if (r.mode === Mode.Air) {
      this.fly();
      return;
    }
    this.plan = null;
    i.grab = 0;
    this.think -= dt;
    if (this.think <= 0) {
      this.think = 0.12 + 0.1 * (1 - this.skill);
      this.wantsBoxes = !hasItem;
      this.noise = this.rng.range(-1, 1) * (1 - this.skill) * 0.12;
      this.choose(c, hazards);
    }
    const look = clamp(r.speed * 0.62, 9, 24);
    const d = r.d;
    const tx = c.centerX(d + look) + this.targetU;
    const want = Math.atan2(tx - r.pos.x, look);
    const cur = Math.atan2(r.vel.x, -r.vel.z);
    const err = wrapAngle(want - cur);
    i.steer = clamp(err * 2.8 + this.noise, -1, 1);
    i.pitch = Math.abs(err) < 0.22 ? 1 : 0;
    if (r.speed > 25 && Math.abs(err) > 0.75) i.pitch = -1;
    i.boost = r.boost > 0.25 && Math.abs(err) < 0.2 && r.d > 40 ? true : i.boost && r.boost > 0.02 && Math.abs(err) < 0.35;

    if (r.mode === Mode.Grind) {
      i.steer = 0;
      i.jump = r.rail!.length - r.railS < 9 && r.rail!.length - r.railS > 1.4 + (1 - this.skill) * 2;
      return;
    }
    // Load on the approach, release on the lip.
    const q = c.rampAt(r.pos.x, r.pos.z);
    if (q) {
      const a = (r.pos.x - q.x) * q.fx + (r.pos.z - q.z) * q.fz;
      i.jump = q.size !== 'lead' && a < q.len - r.speed * 0.02 - (1 - this.skill) * 1.5;
    } else {
      i.jump = this.goalRamp >= 0 && c.ramps[this.goalRamp].size !== 'lead' && c.ramps[this.goalRamp].d - d < 16 && c.ramps[this.goalRamp].d > d;
      if (i.jump && Math.abs(err) > 0.4) i.jump = false;
    }
  }

  private choose(c: Course, hazards: { x: number; z: number; r: number }[]) {
    const r = this.rider;
    const d = r.d;
    const u = r.u;
    const sp = Math.max(r.speed, 10);
    const w = c.halfWidth(d + 25);
    let want = this.bias * w * 0.6;
    const s = c.sectionAt(d + 20);
    if (s.type === 'glade') want = c.laneU(d + 22);
    if (s.island) want = (u + this.bias * 6 >= 0 ? 1 : -1) * w * 0.6;
    this.goalRamp = -1;
    let bestScore = 0;
    c.ramps.forEach((q, i) => {
      const ahead = q.d - d;
      if (ahead < 1 || ahead > 75) return;
      const reach = Math.abs(q.u - u) / (ahead + 4);
      if (reach > 0.4) return;
      const sc = (1 - reach * 2) * (this.skill * 0.6 + 0.5) + (q.size === 'l' ? 0.3 : 0) - Math.abs(q.u / w - this.bias) * 0.3;
      if (sc > bestScore) {
        bestScore = sc;
        this.goalRamp = i;
        want = q.u;
      }
    });
    if (this.wantsBoxes) {
      let best = 1e9;
      for (const b of c.boxes) {
        const ahead = b.d - d;
        if (ahead < 3 || ahead > 62) continue;
        const cost = Math.abs(b.u - u) + Math.abs(b.u - want) * 0.3;
        if (Math.abs(b.u - u) / ahead < 0.45 && cost < best) {
          best = cost;
          want = b.u;
          this.goalRamp = -1;
        }
      }
    }
    // Score candidate lines against trees, rocks and dropped traps.
    let bestC = 1e9;
    const horizon = sp * 1.35;
    const obs: { d: number; x: number; r: number }[] = [];
    c.forObstacles(d, d + horizon, (o) => obs.push({ d: -o.z, x: o.x, r: o.r }));
    for (const h of hazards) obs.push({ d: -h.z, x: h.x, r: h.r });
    const lim = w * 0.88;
    for (let k = -6; k <= 7; k++) {
      const cand = k === 7 ? clamp(want, -lim, lim) : (k / 6) * lim;
      let cost = Math.abs(cand - want) * 0.35 + Math.abs(cand - u) * 0.12;
      const look = clamp(sp * 0.62, 9, 24);
      for (const o of obs) {
        const ahead = o.d - d;
        if (ahead < 0) continue;
        const t = Math.min(1, ahead / look);
        const px = r.pos.x + (c.centerX(d + look) + cand - r.pos.x) * t + (t >= 1 ? c.centerX(o.d) - c.centerX(d + look) : 0);
        const miss = Math.abs(px - o.x) - o.r - 0.35;
        if (miss < 1.3) cost += (miss < 0.4 ? 60 : 14) * (1.2 - ahead / horizon);
      }
      if (cost < bestC) {
        bestC = cost;
        this.targetU = cand;
      }
    }
    if (Math.abs(this.targetU - want) > 1) this.goalRamp = -1;
  }

  private fly() {
    const r = this.rider;
    const i = this.input;
    i.boost = false;
    i.jump = false;
    if (!r.bigAir) {
      i.steer = 0;
      i.pitch = 0;
      return;
    }
    if (!this.plan) {
      const t = r.tLand;
      const nerve = this.skill * 0.8 + this.rng.next() * 0.5;
      const roll = this.rng.next();
      this.plan = { spin: 0, flip: 0, grab: 0 };
      if (t > 0.75 && nerve > 0.35) {
        if (roll < 0.55 || t < 1.15) this.plan.spin = this.rng.sign();
        else this.plan.flip = this.rng.sign();
        if (t > 1.7 && roll > 0.8) this.plan.spin = this.rng.sign();
        if (this.rng.next() < 0.35 + this.skill * 0.4) this.plan.grab = this.rng.int(1, 3);
      }
    }
    const spare = 0.42 + (this.rng.next() - 0.5) * 0.1 * (1 - this.skill);
    const p = this.plan;
    const TAU = Math.PI * 2;
    i.steer = 0;
    i.pitch = 0;
    if (r.tLand > spare) {
      if (p.spin) {
        const done = Math.abs(r.spin) / Math.PI;
        const canFit = (Math.floor(done) + 1 - done) * 0.52 < r.tLand - 0.3;
        if (canFit || done % 1 < 0.75) i.steer = p.spin;
      }
      if (p.flip) {
        const done = Math.abs(r.flip) / TAU;
        const next = Math.floor(done) + 1 - done;
        if (next * 1.15 < r.tLand - 0.2 || done % 1 > 0.35) i.pitch = p.flip;
      }
    }
    i.grab = r.airT > 0.25 && r.tLand > 0.4 ? p.grab : 0;
  }
}
