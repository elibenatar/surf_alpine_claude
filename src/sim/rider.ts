import { Quaternion, Vector3 } from 'three';
import { COURSE_LENGTH, D0, groundSample, type Course, type GroundSample, type Rail } from './course';
import { clamp, clamp01, damp, lerp, wrapAngle } from '../core/math';
import { TrickBook, type TrickResult } from './tricks';

export interface RiderInput {
  steer: number; // -1 left .. 1 right (air: spin)
  pitch: number; // 1 tuck / front flip, -1 brake / back flip
  jump: boolean;
  boost: boolean;
  grab: number; // 0 none, 1..3
}
export const noInput = (): RiderInput => ({ steer: 0, pitch: 0, jump: false, boost: false, grab: 0 });

export const enum Mode { Ride = 0, Air = 1, Grind = 2, Crash = 3, Reset = 4 }
export type CrashCause = 'landing' | 'obstacle' | 'green' | 'red' | 'blue' | 'ice' | 'fake' | 'avalanche' | 'yeti';
export type RiderEvent =
  | { t: 'ollie'; power: number }
  | { t: 'land'; impact: number; quality: 0 | 1 | 2; trick: TrickResult | null }
  | { t: 'crash'; cause: CrashCause }
  | { t: 'grind'; on: boolean }
  | { t: 'reset' }
  | { t: 'bump'; speed: number };

export const STEP = 1 / 120;
const G_SLOPE = 15;
const G_AIR = 13.5;
const DRAG = 0.0051;

const UP = new Vector3(0, 1, 0);
const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _f = new Vector3();
const _q = new Quaternion();
const _q2 = new Quaternion();
const _g: GroundSample = groundSample();
const _g2: GroundSample = groundSample();

export class Rider {
  pos = new Vector3();
  vel = new Vector3();
  /** Board orientation: nose is local -Z, deck normal is local +Y. */
  q = new Quaternion();
  yaw = 0;
  n = new Vector3(0, 1, 0);
  mode: Mode = Mode.Ride;
  steer = 0;
  edge = 0;
  load = 0;
  tuck = 0;
  brake = 0;
  switchStance = false;
  ice = 0;
  powder = 0;

  boost = 0.35;
  boosting = false;
  cocoaT = 0;
  shieldT = 0;
  yetiT = 0;
  surfT = 0;
  invulnT = 0;
  slipT = 0;
  crashT = 0;
  resetT = 0;
  crashSpin = 0;

  airT = 0;
  tLand = 0;
  bigAir = false;
  private landN = new Vector3(0, 1, 0);
  private predictTick = 0;
  private spinRate = 0;
  private flipRate = 0;
  spin = 0;
  flip = 0;
  grab = 0;
  grabTime = 0;
  private flipAxis = new Vector3(1, 0, 0);

  rail: Rail | null = null;
  railS = 0;
  private railDir = 1;
  private railSpeed = 0;
  private railRel = 0;
  private railBlend = 0;
  private railCool = 0;
  private railBase = 0;
  private railSlide = 0;
  private railSkip = -1; // rail just left on purpose
  private want = 0; // raw steering this step, for telling 'line me up' from 'let me go'
  grindT = 0;

  tricks = new TrickBook();
  speedMul = 1;
  private jumpHeld = false;
  private stuckD = 0;
  private stuckT = 0;
  controllable = true;
  events: RiderEvent[] = [];

  constructor(readonly course: Course) {}

  get d() { return -this.pos.z; }
  get u() { return this.pos.x - this.course.centerX(this.d); }
  get speed() { return this.vel.length(); }
  get invincible() { return this.yetiT > 0 || this.surfT > 0 || this.invulnT > 0 || this.mode === Mode.Reset; }
  get score() { return this.tricks.total; }
  /** Points the current unfinished trick would be worth: what a blue snowball checks. */
  get livePoints(): number {
    if (this.mode === Mode.Air && this.bigAir) return this.tricks.value(this.spin, this.flip, this.grabTime, this.airT);
    if (this.mode === Mode.Grind) return this.tricks.grindValue(this.grindT);
    return 0;
  }

  place(d: number, u: number, speed = 0) {
    const { x, z } = this.course.toWorld(d, u);
    this.pos.set(x, this.course.heightAt(x, z), z);
    this.yaw = this.course.heading(d);
    this.vel.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw)).multiplyScalar(speed);
    this.mode = Mode.Ride;
    this.course.sample(x, z, _g);
    this.n.set(_g.nx, _g.ny, _g.nz);
    this.basis(this.q);
    this.stuckD = d;
    this.stuckT = 0;
    this.load = 0;
    this.spinRate = this.flipRate = 0;
  }

  private forward(out: Vector3): Vector3 {
    out.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    return out.addScaledVector(this.n, -out.dot(this.n)).normalize();
  }
  private basis(out: Quaternion): Quaternion {
    // Columns: right, up, back.
    const f = this.forward(_f);
    const up = this.n;
    const rx = f.y * up.z - f.z * up.y;
    const ry = f.z * up.x - f.x * up.z;
    const rz = f.x * up.y - f.y * up.x;
    return quatFromBasis(out, rx, ry, rz, up.x, up.y, up.z, -f.x, -f.y, -f.z);
  }

  step(input: RiderInput) {
    const dt = STEP;
    const dec = (k: 'cocoaT' | 'shieldT' | 'yetiT' | 'surfT' | 'invulnT' | 'slipT' | 'railCool') => {
      if (this[k] > 0) this[k] = Math.max(0, this[k] - dt);
    };
    dec('cocoaT'); dec('shieldT'); dec('yetiT'); dec('surfT'); dec('invulnT'); dec('slipT'); dec('railCool');
    this.tricks.tick(dt, this.mode === Mode.Ride);

    if (this.mode === Mode.Reset) {
      this.resetT -= dt;
      if (this.resetT <= 0) {
        this.place(this.stuckD, clamp(this.course.laneU(this.stuckD) * 0.6, -8, 8), 13);
        if (this.course.sectionAt(this.stuckD).island) this.place(this.stuckD, this.course.halfWidth(this.stuckD) * 0.6, 13);
        this.invulnT = 1.5;
      }
      return;
    }
    const steerIn = this.controllable ? clamp(input.steer, -1, 1) : 0;
    this.want = steerIn;
    this.steer = damp(this.steer, steerIn, 9, dt);
    this.boosting = false;

    switch (this.mode) {
      case Mode.Ride: this.ride(input, dt); break;
      case Mode.Air: this.air(input, dt); break;
      case Mode.Grind: this.grind(input, dt); break;
      case Mode.Crash: this.crash(dt); break;
    }
    this.jumpHeld = input.jump;
    if (this.mode !== (Mode.Reset as Mode)) {
      this.collide();
      this.bounds(dt);
    }
  }

  private thrust(input: RiderInput, dt: number): number {
    // Returns forward acceleration from boosts.
    let a = 0;
    if (this.cocoaT > 0) a += 19;
    if (this.surfT > 0) a += 15;
    if (this.yetiT > 0) a += 24;
    if (input.boost && this.boost > 0 && this.controllable && this.mode !== Mode.Crash) {
      this.boost = Math.max(0, this.boost - dt * 0.3);
      this.boosting = true;
      a += 13;
    }
    if (this.cocoaT > 0 || this.surfT > 0) this.boosting = true;
    return a;
  }

  private ride(input: RiderInput, dt: number) {
    const c = this.course;
    const g = c.sample(this.pos.x, this.pos.z, _g);
    this.ice = g.ice;
    this.powder = g.powder;
    this.n.set(g.nx, g.ny, g.nz);
    const v = this.vel;
    let speed = v.length();

    const pitch = this.controllable ? input.pitch : 0;
    this.tuck = damp(this.tuck, pitch > 0.3 ? 1 : 0, 8, dt);
    this.brake = damp(this.brake, pitch < -0.3 ? 1 : 0, 10, dt);

    // Steering turns the board; grip then pulls velocity round to follow it.
    const slip = this.slipT > 0 ? 1 : 0;
    let rate = lerp(2.6, 1.32, clamp01(speed / 42)) * (1 - 0.22 * this.tuck) * (1 + 0.55 * this.brake) * (1 - 0.15 * this.load);
    if (slip) rate *= 0.35;
    this.yaw += this.steer * rate * dt;
    if (this.yetiT > 0) this.yaw += wrapAngle(c.heading(this.d + 25) - clamp(this.u / 40, -0.5, 0.5) - this.yaw) * 2.2 * dt;

    v.x += G_SLOPE * g.ny * g.nx * dt;
    v.y += G_SLOPE * (g.ny * g.ny - 1) * dt;
    v.z += G_SLOPE * g.ny * g.nz * dt;

    this.railGuide(dt);
    const f = this.forward(_f);
    speed = v.length();
    let delta = 0;
    if (speed > 0.5) {
      const dot = v.dot(f) / speed;
      this.switchStance = dot < 0;
      const sgn = dot < 0 ? -1 : 1;
      _a.copy(v).divideScalar(speed);
      _b.crossVectors(_a, _c.copy(f).multiplyScalar(sgn));
      delta = Math.atan2(_b.dot(this.n), clamp(_a.dot(_c), -1, 1));
      const grip = 5.2 * (1 - 0.68 * g.ice) * (1 - 0.85 * slip) * (1 - 0.35 * this.brake);
      _q.setFromAxisAngle(this.n, delta * (1 - Math.exp(-grip * dt)));
      v.applyQuaternion(_q);
      speed *= 1 - Math.abs(Math.sin(delta)) * (0.5 + 1.1 * this.brake) * dt;
    }
    const boostA = this.thrust(input, dt);
    let k = DRAG * (1 - 0.2 * this.tuck) * (1 + 0.22 * g.powder - 0.12 * g.ice);
    if (boostA > 0) k *= 0.78;
    if (this.yetiT > 0) k *= 0.8;
    speed += (boostA - k * speed * speed * (2 - this.speedMul) ** 2 - 0.35) * dt;
    if (this.brake > 0.1) speed -= 13 * this.brake * (1 - 0.5 * g.ice) * dt;
    if (speed < 9 && pitch > -0.3 && this.controllable) speed += 6 * dt;
    speed = Math.max(speed, 0);
    if (v.lengthSq() > 0.05) v.setLength(speed);
    else if (this.controllable && pitch > -0.3) v.copy(f).multiplyScalar(0.5);

    const targetEdge = clamp(this.steer * lerp(0.35, 0.95, clamp01(speed / 26)) + this.brake * 0.35 * (this.steer < 0 ? -1 : 1), -1.05, 1.05);
    this.edge = damp(this.edge, targetEdge, 8, dt);

    // Load and pop.
    let popped = false;
    if (this.controllable) {
      if (input.jump) this.load = Math.min(1, this.load + dt / 0.5);
      else if (this.jumpHeld) {
        const p = 3.4 + 4.0 * this.load;
        v.addScaledVector(this.n, p).addScaledVector(UP, 0.6);
        this.events.push({ t: 'ollie', power: this.load });
        popped = true;
      }
    }

    this.pos.addScaledVector(v, dt);
    const h = c.heightAt(this.pos.x, this.pos.z);
    if (popped) {
      this.railCool = 0.22;
      this.takeOff(true);
      return;
    }
    const gap = this.pos.y - h;
    if (gap > 0.004) {
      let leave = gap > 0.12;
      if (!leave && !g.ramp) {
        const tau = 0.1;
        const hx = c.heightAt(this.pos.x + v.x * tau, this.pos.z + v.z * tau);
        leave = this.pos.y + v.y * tau - 0.5 * G_AIR * tau * tau - hx > 0.075;
      }
      if (leave) {
        this.takeOff(false);
        this.tryRail();
        return;
      }
    }
    this.pos.y = h;
    c.sample(this.pos.x, this.pos.z, _g2);
    this.n.set(_g2.nx, _g2.ny, _g2.nz);
    const vn = v.dot(this.n);
    const sp = v.length();
    v.addScaledVector(this.n, -vn);
    // Smooth transitions redirect speed; only real impacts eat it.
    if (sp > 0.1 && Math.abs(vn) < sp * 0.4) v.setLength(sp);

    this.basis(_q);
    _q2.setFromAxisAngle(_a.set(0, 0, 1), -this.edge * 0.62 * (this.switchStance ? -1 : 1) * (this.switchStance ? -1 : 1));
    _q.multiply(_q2);
    if (this.brake > 0.05) {
      _q2.setFromAxisAngle(_a.set(0, 1, 0), -this.brake * 1.05 * (this.steer < 0 ? -1 : 1));
      _q.multiply(_q2);
    }
    this.q.slerp(_q, 1 - Math.exp(-20 * dt));
    this.airT = 0;
    this.tryRail();
  }

  private takeOff(popped: boolean) {
    this.mode = Mode.Air;
    this.airT = 0;
    this.spin = this.flip = 0;
    this.grabTime = 0;
    this.grab = 0;
    this.spinRate = 0;
    this.flipRate = 0;
    this.predict();
    this.predictTick = 0;
    this.bigAir = this.tLand > (popped ? 0.5 : 0.75);
    _a.set(this.vel.x, 0, this.vel.z);
    if (_a.lengthSq() < 0.01) _a.set(0, 0, -1);
    _a.normalize();
    // Flip axis: horizontal, to the rider's right of travel.
    this.flipAxis.set(-_a.z, 0, _a.x);
  }

  private predict() {
    let { x, y, z } = this.pos;
    let vy = this.vel.y;
    const s = 0.05;
    let t = 0;
    while (t < 6) {
      t += s;
      x += this.vel.x * s;
      z += this.vel.z * s;
      vy -= G_AIR * s;
      y += vy * s;
      if (y <= this.course.heightAt(x, z)) break;
    }
    this.tLand = t;
    this.course.sample(x, z, _g2);
    this.landN.set(_g2.nx, _g2.ny, _g2.nz);
  }

  private air(input: RiderInput, dt: number) {
    const c = this.course;
    const v = this.vel;
    this.airT += dt;
    this.tLand -= dt;
    if (++this.predictTick >= 8) {
      this.predictTick = 0;
      this.predict();
      if (this.tLand + this.airT > 0.8) this.bigAir = true;
    }
    v.y -= G_AIR * dt;
    const boostA = this.thrust(input, dt) * 0.4;
    const hs = Math.hypot(v.x, v.z);
    if (hs > 0.1) {
      const fx = v.x / hs;
      const fz = v.z / hs;
      const s = this.steer * (this.bigAir ? 3.5 : 7);
      const drag = 0.0011 * hs * hs;
      v.x += (-fz * s + fx * (boostA - drag)) * dt;
      v.z += (fx * s + fz * (boostA - drag)) * dt;
    }
    if (c.pipeAt(this.d) > 0.5) {
      const u = this.u;
      const w = c.halfWidth(this.d);
      if (Math.abs(u) > w - 1.5) v.x -= Math.sign(u) * 15 * dt;
    }

    const wantSpin = this.controllable && this.bigAir ? this.steer : 0;
    const wantFlip = this.controllable && this.bigAir && Math.abs(input.pitch) > 0.25 ? input.pitch : 0;
    this.spinRate = damp(this.spinRate, wantSpin * 6.6, 7, dt);
    this.flipRate = damp(this.flipRate, -wantFlip * 5.6, 8, dt);
    if (Math.abs(this.spinRate) > 0.01) {
      _q.setFromAxisAngle(_a.set(0, 1, 0), -this.spinRate * dt);
      this.q.multiply(_q);
      this.spin += this.spinRate * dt;
    }
    if (Math.abs(this.flipRate) > 0.01) {
      _q.setFromAxisAngle(this.flipAxis, this.flipRate * dt);
      this.q.premultiply(_q);
      this.flip += this.flipRate * dt;
    }
    // Landing assist: rights the board when the player lets go, harder as the snow gets close.
    const near = this.tLand < 0.45;
    if (Math.abs(wantFlip) < 0.1 || this.tLand < 0.14) {
      _a.set(0, 1, 0).applyQuaternion(this.q);
      const target = this.airT + this.tLand > 0.6 && !near ? _b.set(0, 1, 0).lerp(this.landN, 0.5).normalize() : _b.copy(this.landN);
      const ang = _a.angleTo(target);
      if (ang > 0.001) {
        _c.crossVectors(_a, target);
        if (_c.lengthSq() < 1e-8) _c.copy(this.flipAxis);
        _c.normalize();
        const step = Math.min(ang, (near ? 7 : 4) * dt * clamp01(ang * 3 + 0.2));
        _q.setFromAxisAngle(_c, step);
        this.q.premultiply(_q);
        this.flip += step * _c.dot(this.flipAxis);
      }
    }
    if (Math.abs(wantSpin) < 0.15 && hs > 1) {
      _a.set(0, 0, -1).applyQuaternion(this.q);
      const cur = Math.atan2(_a.x, -_a.z);
      const dir = Math.atan2(v.x, -v.z);
      let e = wrapAngle(dir - cur);
      if (this.bigAir || this.switchStance) {
        if (e > Math.PI / 2) e -= Math.PI;
        if (e < -Math.PI / 2) e += Math.PI;
      }
      const step = clamp(e, -4 * dt, 4 * dt);
      _q.setFromAxisAngle(_a.set(0, 1, 0), -step);
      this.q.multiply(_q);
      if (this.bigAir) this.spin += step;
    } else if (!this.bigAir) this.yaw += this.steer * 1.2 * dt;

    this.grab = this.controllable && this.bigAir && input.grab > 0 && this.airT > 0.12 ? input.grab : 0;
    if (this.grab) {
      this.grabTime += dt;
      this.tricks.grabId = this.grab;
    }
    this.tuck = damp(this.tuck, this.grab ? 1 : 0.35, 6, dt);
    this.edge = damp(this.edge, 0, 5, dt);
    this.brake = damp(this.brake, 0, 8, dt);
    if (this.controllable && input.jump) this.load = Math.min(1, this.load + dt / 0.5);
    else this.load = damp(this.load, 0, 8, dt);

    this.railGuide(dt);
    this.pos.addScaledVector(v, dt);
    if (this.tryRail()) return;
    const h = c.heightAt(this.pos.x, this.pos.z);
    if (this.pos.y <= h) this.land(h);
  }

  private land(h: number) {
    const c = this.course;
    const v = this.vel;
    this.pos.y = h;
    this.railSkip = -1;
    c.sample(this.pos.x, this.pos.z, _g);
    this.n.set(_g.nx, _g.ny, _g.nz);
    const impact = Math.max(0, -v.dot(this.n));
    _a.set(0, 1, 0).applyQuaternion(this.q);
    const tilt = Math.acos(clamp(_a.dot(this.n), -1, 1));
    _a.set(0, 0, -1).applyQuaternion(this.q);
    _a.addScaledVector(this.n, -_a.dot(this.n));
    let nose = this.yaw;
    if (_a.lengthSq() > 0.02) nose = Math.atan2(_a.x, -_a.z);
    const dir = Math.atan2(v.x, -v.z);
    let e = wrapAngle(dir - nose);
    if (e > Math.PI / 2) e -= Math.PI;
    if (e < -Math.PI / 2) e += Math.PI;

    if (!this.invincible && (tilt > 1.25 || (tilt > 0.85 && impact > 9))) {
      this.tricks.bail();
      this.wipeout('landing', 1.35);
      return;
    }
    const clean = tilt < 0.42 && Math.abs(e) < 0.5;
    const quality: 0 | 1 | 2 = tilt > 0.8 || Math.abs(e) > 1.0 ? 0 : clean ? 2 : 1;
    const trick = this.bigAir ? this.tricks.land(this.spin, this.flip, this.grabTime, this.airT, quality) : null;
    if (trick) this.boost = Math.min(1, this.boost + trick.points / 2400);
    const sp = v.length();
    v.addScaledVector(this.n, -v.dot(this.n));
    const keep = 1 - clamp(impact - 8, 0, 20) * 0.011 - (quality === 0 ? 0.22 : quality === 1 ? 0.05 : 0);
    if (v.lengthSq() > 0.1) v.setLength(Math.max(v.length(), sp * 0.9) * keep);
    this.yaw = nose + e * (Math.abs(e) > 0.5 ? 0.6 : 1);
    this.mode = Mode.Ride;
    this.spinRate = this.flipRate = 0;
    if (this.airT > 0.25) this.events.push({ t: 'land', impact, quality, trick });
    this.airT = 0;
    this.grab = 0;
    this.load = this.jumpHeld ? Math.min(this.load, 0.5) : 0;
  }

  // --- rails ----------------------------------------------------------------
  /** Steering hard away from a rail means the player does not want it. */
  private leaving(side: number): boolean {
    return Math.abs(this.want) > 0.5 && Math.abs(side) > 0.4 && Math.sign(this.want) !== Math.sign(side);
  }
  /**
   * Eases the rider onto a rail they are clearly going for: riding at its ramp,
   * or in the air beside it. It lines them up; `tryRail` makes the connection.
   */
  private railGuide(dt: number) {
    if (this.railCool > 0.1 || !this.controllable || this.yetiT > 0) return;
    const air = this.mode === Mode.Air;
    const d = this.d;
    const v = this.vel;
    const hs = Math.hypot(v.x, v.z);
    if (hs < 5) return;
    for (const r of this.course.rails) {
      const reach = r.d0 - d;
      if (reach > (air ? 12 : 24) || d > (air ? r.d1 - 2 : r.d0 + 1) || r.id === this.railSkip) continue;
      railPoint(r, d, _a);
      const side = _a.x - this.pos.x;
      if (Math.abs(side) > (air ? 4 : 3.2) || this.leaving(side)) continue;
      const above = this.pos.y - _a.y;
      if (air && reach < 0 && (above < -1.2 || above > 4.5)) continue;
      const look = clamp(hs * 0.3, 5, 9);
      railPoint(r, d + look, _b);
      const line = Math.atan2(_b.x - _a.x, _a.z - _b.z); // the rail's own heading
      if (Math.abs(wrapAngle(Math.atan2(v.x, -v.z) - line)) > 0.6) continue;
      if (air) {
        const wish = Math.sin(line) * hs + clamp(side * 5, -7, 7);
        v.x += clamp(wish - v.x, -30 * dt, 30 * dt);
      } else {
        const aim = Math.atan2(_b.x - this.pos.x, this.pos.z - _b.z);
        const turn = clamp(wrapAngle(aim - Math.atan2(v.x, -v.z)) * 9, -1.6, 1.6);
        this.yaw += turn * (1 - 0.5 * Math.abs(this.want)) * dt;
      }
      return;
    }
  }
  private tryRail(): boolean {
    if (this.railCool > 0 || !this.controllable || this.yetiT > 0) return false;
    const d = this.d;
    const list = this.course.railBuckets[clamp(Math.floor((d - D0) / 8), 0, this.course.railBuckets.length - 1)];
    for (const r of list) {
      if (d < r.d0 - 0.4 || d > r.d1 - 1.5) continue;
      const n = r.pts.length / 3 - 1;
      const t = clamp01((d - r.d0) / (r.d1 - r.d0)) * n;
      const i = Math.min(n - 1, Math.floor(t));
      const k = t - i;
      const x = lerp(r.pts[i * 3], r.pts[i * 3 + 3], k);
      const y = lerp(r.pts[i * 3 + 1], r.pts[i * 3 + 4], k);
      const z = lerp(r.pts[i * 3 + 2], r.pts[i * 3 + 5], k);
      const lateral = Math.hypot(this.pos.x - x, this.pos.z - z);
      const vertical = this.pos.y - y;
      const entry = d < r.d0 + 6;
      const air = this.mode === Mode.Air;
      // From the snow you board at the ramp; from the air, anywhere along it, even a little low.
      if (r.id === this.railSkip || (!air && !entry) || this.leaving(x - this.pos.x)) continue;
      if (lateral > 1.8 || vertical < (entry ? -1.2 : -0.9) || vertical > (entry ? 1.1 : 0.7)) continue;
      this.railTangent(r, i, _a);
      const along = this.vel.dot(_a);
      if (Math.abs(along) < this.speed * 0.5 || along < 4) continue;
      // Still on the way up from a jump: wait for the drop onto it.
      if (air && !entry && this.vel.y - _a.y * along > 1.5) continue;
      // Bank whatever was thrown on the way in.
      if (this.mode === Mode.Air && this.bigAir && this.airT > 0.3) {
        const tr = this.tricks.land(this.spin, this.flip, this.grabTime, this.airT, 2);
        if (tr) {
          this.boost = Math.min(1, this.boost + tr.points / 2400);
          this.events.push({ t: 'land', impact: 1, quality: 2, trick: tr });
        }
      }
      this.rail = r;
      this.railS = lerp(r.cum[i], r.cum[i + 1], k);
      this.railDir = 1;
      this.railSpeed = Math.max(along, 13);
      _b.set(0, 0, -1).applyQuaternion(this.q);
      const rel = wrapAngle(Math.atan2(_b.x, -_b.z) - Math.atan2(_a.x, -_a.z));
      this.railBase = Math.abs(rel) > Math.PI / 2 ? Math.PI : 0;
      this.railRel = this.railBase;
      this.railSlide = 0;
      this.railBlend = 0;
      this.grindT = 0;
      this.mode = Mode.Grind;
      this.grab = 0;
      this.events.push({ t: 'grind', on: true });
      return true;
    }
    return false;
  }
  private railTangent(r: Rail, i: number, out: Vector3) {
    const p = r.pts;
    return out.set(p[i * 3 + 3] - p[i * 3], p[i * 3 + 4] - p[i * 3 + 1], p[i * 3 + 5] - p[i * 3 + 2]).normalize();
  }
  private grind(input: RiderInput, dt: number) {
    const r = this.rail!;
    this.grindT += dt;
    this.airT = 0;
    this.railBlend = Math.min(1, this.railBlend + dt * 7);
    const n = r.pts.length / 3 - 1;
    let i = 0;
    while (i < n - 1 && r.cum[i + 1] < this.railS) i++;
    this.railTangent(r, i, _a);
    const a = this.thrust(input, dt) * 0.6;
    this.railSpeed += (-_a.y * G_SLOPE * 0.8 - 0.0032 * this.railSpeed ** 2 + a) * dt;
    this.railSpeed = Math.max(this.railSpeed, 11);
    this.railS += this.railSpeed * this.railDir * dt;
    if (input.jump) this.load = Math.min(1, this.load + dt / 0.5);
    const pop = !input.jump && this.jumpHeld && this.grindT > 0.12;

    // Hold a direction to slide sideways, let go to straighten up.
    const slide = Math.abs(this.steer) > 0.4;
    this.railRel = slide ? Math.sign(this.steer) * (Math.PI / 2) : this.railBase;
    if (slide) this.railSlide += dt;
    this.vel.copy(_a).multiplyScalar(this.railSpeed);
    this.n.set(0, 1, 0).addScaledVector(_a, -_a.y).normalize();

    const k = clamp01((this.railS - r.cum[i]) / Math.max(0.01, r.cum[i + 1] - r.cum[i]));
    _b.set(lerp(r.pts[i * 3], r.pts[i * 3 + 3], k), lerp(r.pts[i * 3 + 1], r.pts[i * 3 + 4], k), lerp(r.pts[i * 3 + 2], r.pts[i * 3 + 5], k));
    this.pos.addScaledVector(this.vel, dt);
    this.pos.lerp(_b, 1 - Math.exp(-(8 + 40 * this.railBlend) * dt));

    this.yaw = Math.atan2(_a.x, -_a.z) + this.railRel;
    this.basis(_q);
    this.q.slerp(_q, 1 - Math.exp(-14 * dt));
    this.edge = damp(this.edge, 0, 8, dt);
    this.tuck = damp(this.tuck, 0.3, 6, dt);
    this.boost = Math.min(1, this.boost + dt * 0.07);

    if (this.railS >= r.length || pop) {
      const res = this.tricks.endGrind(this.grindT, this.railSlide > 0.2, r.kind);
      if (res) {
        this.boost = Math.min(1, this.boost + res.points / 2400);
        this.events.push({ t: 'land', impact: 0, quality: 2, trick: res });
      }
      this.events.push({ t: 'grind', on: false });
      this.rail = null;
      this.railCool = 0.35;
      if (pop && Math.abs(this.want) > 0.4) {
        // Jumping off to one side is a way out; a straight hop lands back on the rail.
        this.railSkip = r.id;
        this.vel.x += Math.cos(Math.atan2(_a.x, -_a.z)) * Math.sign(this.want) * 4.5;
      }
      this.vel.y += pop ? 3.6 + 3.8 * this.load : 1.4;
      if (pop) this.events.push({ t: 'ollie', power: this.load });
      // Board points back down the hill unless the player keeps turning it.
      this.yaw = Math.atan2(_a.x, -_a.z) + (Math.abs(this.railRel) > 2 ? Math.PI : 0);
      this.takeOff(pop);
      this.load = 0;
    }
  }

  // --- trouble ----------------------------------------------------------------
  /** Returns true if the hit landed (false when shielded or invincible). */
  wipeout(cause: CrashCause, time = 1.25): boolean {
    if (this.invincible || this.mode === Mode.Crash) return false;
    if (cause !== 'landing' && cause !== 'obstacle' && this.shieldT > 0) {
      this.shieldT = 0;
      this.invulnT = 0.8;
      return false;
    }
    if (this.mode === Mode.Grind) this.events.push({ t: 'grind', on: false });
    this.tricks.bail();
    this.rail = null;
    this.mode = Mode.Crash;
    this.crashT = time;
    this.crashSpin = 0;
    this.load = 0;
    this.cocoaT = 0;
    this.boosting = false;
    if (cause !== 'landing' && cause !== 'obstacle') this.vel.y += 5;
    this.vel.multiplyScalar(cause === 'obstacle' ? 0.35 : 0.72);
    this.events.push({ t: 'crash', cause });
    return true;
  }
  /** Ice patch: keeps you on your feet but takes your edge and a third of your speed. */
  slipOut(): boolean {
    if (this.invincible || this.mode === Mode.Crash) return false;
    if (this.shieldT > 0) {
      this.shieldT = 0;
      this.invulnT = 0.8;
      return false;
    }
    this.slipT = 1.4;
    this.cocoaT = 0;
    this.load = 0;
    this.tricks.bail();
    this.vel.multiplyScalar(0.62);
    this.events.push({ t: 'crash', cause: 'ice' });
    return true;
  }
  private crash(dt: number) {
    const v = this.vel;
    const c = this.course;
    this.crashT -= dt;
    v.y -= G_AIR * dt;
    this.pos.addScaledVector(v, dt);
    const h = c.heightAt(this.pos.x, this.pos.z);
    if (this.pos.y <= h) {
      this.pos.y = h;
      c.sample(this.pos.x, this.pos.z, _g);
      this.n.set(_g.nx, _g.ny, _g.nz);
      const vn = v.dot(this.n);
      if (vn < 0) v.addScaledVector(this.n, -vn * 1.25);
      v.multiplyScalar(Math.exp(-0.95 * dt));
      if (v.length() < 7) v.addScaledVector(this.forward(_f), 8 * dt);
    }
    this.crashSpin += clamp(v.length() * 0.55, 3, 11) * dt;
    if (this.crashT <= 0) {
      this.mode = Mode.Ride;
      this.pos.y = Math.max(h, this.pos.y);
      this.yaw = c.heading(this.d) + clamp(-this.u / 60, -0.35, 0.35);
      this.basis(this.q);
      this.forward(_f);
      v.copy(_f).multiplyScalar(Math.max(9, Math.hypot(v.x, v.z)));
      this.invulnT = 1.7;
      this.switchStance = false;
      if (this.pos.y > h + 0.3) this.takeOff(false);
    }
  }
  reset() {
    if (this.mode === Mode.Reset) return;
    this.tricks.bail();
    this.rail = null;
    this.stuckD = clamp(this.d, 5, COURSE_LENGTH + 40);
    this.mode = Mode.Reset;
    this.resetT = 0.7;
    this.vel.multiplyScalar(0.2);
    this.events.push({ t: 'reset' });
  }
  private collide() {
    const p = this.pos;
    const v = this.vel;
    const d = this.d;
    const smash = this.yetiT > 0;
    this.course.forObstacles(d - 3, d + 3, (o) => {
      if (this.mode === Mode.Reset || smash) return;
      const dx = p.x - o.x;
      const dz = p.z - o.z;
      const rr = o.r + 0.32;
      const q = dx * dx + dz * dz;
      if (q > rr * rr || p.y > o.y1 || p.y < o.y0) return;
      const l = Math.sqrt(q) || 0.01;
      const nx = dx / l;
      const nz = dz / l;
      const vn = v.x * nx + v.z * nz;
      p.x = o.x + nx * rr;
      p.z = o.z + nz * rr;
      if (vn >= 0) return;
      const hit = -vn;
      v.x -= nx * vn * 1.3;
      v.z -= nz * vn * 1.3;
      if (hit > 10.5 && this.mode !== Mode.Crash && this.wipeout('obstacle', 1.25)) return;
      if (hit > 2 && this.mode !== Mode.Crash) {
        this.vel.multiplyScalar(0.9);
        this.events.push({ t: 'bump', speed: hit });
        this.yaw += clamp(nx * Math.cos(this.yaw) + nz * Math.sin(this.yaw), -1, 1) * 0.12;
      }
    });
  }
  private bounds(dt: number) {
    const d = this.d;
    const u = this.u;
    const e = Math.abs(u) - this.course.halfWidth(d);
    const falls = this.course.wallAt(d, u) < 0;
    if (e > 62 || (falls && e > 24) || Math.abs(u) > 122 || d < D0 + 6) this.reset();
    if (!this.controllable) return;
    this.stuckT += dt;
    if (d > this.stuckD + 5) {
      this.stuckD = d;
      this.stuckT = 0;
    } else if (this.stuckT > 5) this.reset();
  }
}

/** Point on a rail at distance `d` down the run, carried on in a straight line past either end. */
export function railPoint(r: Rail, d: number, out: Vector3): Vector3 {
  const n = r.pts.length / 3 - 1;
  const t = ((d - r.d0) / (r.d1 - r.d0)) * n;
  const i = clamp(Math.floor(t), 0, n - 1);
  const k = t - i;
  const p = r.pts;
  return out.set(lerp(p[i * 3], p[i * 3 + 3], k), lerp(p[i * 3 + 1], p[i * 3 + 4], clamp01(k)), lerp(p[i * 3 + 2], p[i * 3 + 5], k));
}

export function quatFromBasis(q: Quaternion, m11: number, m21: number, m31: number, m12: number, m22: number, m32: number, m13: number, m23: number, m33: number): Quaternion {
  const tr = m11 + m22 + m33;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    q.set((m32 - m23) * s, (m13 - m31) * s, (m21 - m12) * s, 0.25 / s);
  } else if (m11 > m22 && m11 > m33) {
    const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
    q.set(0.25 * s, (m12 + m21) / s, (m13 + m31) / s, (m32 - m23) / s);
  } else if (m22 > m33) {
    const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
    q.set((m12 + m21) / s, 0.25 * s, (m23 + m32) / s, (m13 - m31) / s);
  } else {
    const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
    q.set((m13 + m31) / s, (m23 + m32) / s, 0.25 * s, (m21 - m12) / s);
  }
  return q.normalize();
}
