import { Bot } from './bot';
import { COURSE_LENGTH, type Course } from './course';
import { ITEMS, ItemWorld, ROLL_TIME, rollItem, type ItemEvent, type ItemId, type Target } from './items';
import { Mode, Rider, STEP } from './rider';
import { isStale, F, blankState, readRider, type RiderState } from './state';
import { Rng, clamp, hashInt } from '../core/math';

export interface RosterEntry { slot: number; id: string; name: string; bot: boolean; outfit: number; skill: number }
export interface ResultRow {
  slot: number; name: string; bot: boolean; place: number; time: number | null;
  tricks: number; placement: number; total: number;
}
export type RaceEvent =
  | ItemEvent
  | { t: 'grant'; slot: number; item: ItemId; count: number }
  | { t: 'use'; slot: number; item: ItemId; left: number }
  | { t: 'finish'; slot: number; place: number; time: number }
  | { t: 'closing'; at: number }
  | { t: 'takeover'; slot: number }
  | { t: 'results'; rows: ResultRow[] };

export const PLACE_POINTS = [15000, 12500, 10500, 8800, 7300, 6000, 4800, 3800];
export const COUNTDOWN = 5;
const CLOSE_AFTER = 45;
export const startSpot = (slot: number) => ({ d: 6 - Math.floor(slot / 4) * 3.2, u: ((slot % 4) - 1.5) * 4.2 + (slot >= 4 ? 1.4 : -1.4) });

interface Entry {
  info: RosterEntry;
  st: RiderState;
  target: Target;
  rider: Rider | null;
  bot: Bot | null;
  item: ItemId;
  count: number;
  readyAt: number;
  botUseAt: number;
  finish: number | null;
  finalTricks: number;
  blindT: number;
  lastHitT: number;
}

/**
 * The host's referee. Clients own their own movement; the director owns items,
 * hits, ranking and the result, and drives the bots.
 */
export class Director {
  time = -COUNTDOWN;
  entries: Entry[];
  world: ItemWorld;
  events: RaceEvent[] = [];
  order: number[] = [];
  done = false;
  closingAt = Infinity;
  private rng: Rng;
  private odd = false;

  constructor(readonly course: Course, roster: RosterEntry[], seed: number) {
    this.rng = new Rng(seed);
    this.world = new ItemWorld(course);
    this.entries = roster.map((info) => {
      const e: Entry = {
        info, st: blankState(info.slot), rider: null, bot: null, item: 'none', count: 0, readyAt: 0, botUseAt: 0,
        finish: null, finalTricks: 0, blindT: 0, lastHitT: -9,
        target: { slot: info.slot, x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, vx: 0, vz: 0, yaw: 0, live: 0, untouchable: false, yeti: false, racing: true, rank: info.slot },
      };
      const p = startSpot(info.slot);
      const w = course.toWorld(p.d, p.u);
      e.st.x = w.x; e.st.z = w.z; e.st.y = course.heightAt(w.x, w.z);
      if (info.bot) this.makeBot(e);
      return e;
    });
    this.order = roster.map((r) => r.slot);
  }
  private makeBot(e: Entry) {
    const p = startSpot(e.info.slot);
    e.rider = new Rider(this.course);
    e.rider.place(p.d, p.u, 0);
    e.bot = new Bot(e.rider, e.info.skill, hashInt(e.info.slot, this.course.seed, 7));
  }
  private entry(slot: number) {
    return this.entries.find((e) => e.info.slot === slot);
  }

  receive(s: RiderState) {
    const e = this.entry(s.slot);
    if (!e || e.bot || isStale(s.t, e.st.t)) return;
    Object.assign(e.st, s);
  }
  /** A player left: a bot picks up their board where they were. */
  takeOver(slot: number) {
    const e = this.entry(slot);
    if (!e || e.bot) return;
    e.info = { ...e.info, bot: true, skill: 0.5 };
    this.makeBot(e);
    e.rider!.place(clamp(-e.st.z, 0, COURSE_LENGTH + 50), clamp(e.st.x - this.course.centerX(-e.st.z), -10, 10), 12);
    e.rider!.tricks.total = e.st.score;
    this.events.push({ t: 'takeover', slot });
  }

  requestUse(slot: number, aim: number) {
    const e = this.entry(slot);
    if (!e || e.item === 'none' || this.time < e.readyAt || e.finish !== null || this.time < 0 || e.st.mode === Mode.Crash || e.st.mode === Mode.Reset) return;
    const item = e.item;
    e.count--;
    if (e.count <= 0) e.item = 'none';
    this.events.push({ t: 'use', slot, item, left: e.count });
    if (e.rider) applySelf(e.rider, item);
    this.world.use(item, e.target, clamp(aim, -1, 1), this.entries.map((x) => x.target));
  }

  /** Advances one 60 Hz tick. */
  tick() {
    const dt = STEP * 2;
    this.time += dt;
    this.odd = !this.odd;
    if (this.done) {
      this.runBots(dt);
      return;
    }
    this.runBots(dt);
    for (const e of this.entries) {
      const s = e.st;
      const t = e.target;
      t.px = t.x || s.x; t.py = t.y || s.y; t.pz = t.z || s.z;
      const lag = e.bot ? 0 : clamp(this.time - s.t, 0, 0.25);
      t.x = s.x + s.vx * lag; t.y = s.y + (s.mode === Mode.Ride ? s.vy * lag : 0); t.z = s.z + s.vz * lag;
      t.vx = s.vx; t.vz = s.vz; t.yaw = s.yaw; t.live = s.live;
      t.yeti = (s.flags & F.Yeti) !== 0;
      t.untouchable = (s.flags & (F.Yeti | F.Surf | F.Invuln)) !== 0 || s.mode === Mode.Crash || s.mode === Mode.Reset || this.time - e.lastHitT < 0.7;
      t.racing = e.finish === null;
      if (this.time > 0 && e.finish === null && -s.z >= COURSE_LENGTH) {
        const over = (-s.z - COURSE_LENGTH) / Math.max(5, -s.vz);
        e.finish = Math.max(0.01, (e.bot ? this.time : s.t) - Math.min(over, 0.3));
        e.finalTricks = s.score;
        const place = this.entries.filter((x) => x.finish !== null).length;
        this.events.push({ t: 'finish', slot: e.info.slot, place, time: e.finish });
        if (this.closingAt === Infinity) {
          this.closingAt = this.time + CLOSE_AFTER;
          this.events.push({ t: 'closing', at: this.closingAt });
        }
      }
    }
    const sorted = [...this.entries].sort((a, b) =>
      a.finish !== null || b.finish !== null ? (a.finish ?? 1e9) - (b.finish ?? 1e9) || a.st.z - b.st.z : a.st.z - b.st.z || a.info.slot - b.info.slot);
    this.order = sorted.map((e) => e.info.slot);
    sorted.forEach((e, i) => (e.target.rank = i));

    if (this.time > 0) {
      const targets: Target[] = [];
      for (const e of this.entries) targets[e.info.slot] = e.target;
      const list = this.entries.map((e) => e.target);
      this.world.step(dt, list.length === targets.length ? targets : list, (slot) => {
        const e = this.entry(slot)!;
        if (e.item !== 'none') return true; // box still pops
        const n = this.entries.length;
        e.item = rollItem(this.rng, n > 1 ? e.target.rank / (n - 1) : 0.5, !this.world.blueActive && this.time > 20);
        e.count = e.item === 'cocoa3' ? 3 : 1;
        e.readyAt = this.time + ROLL_TIME;
        e.botUseAt = e.readyAt + this.rng.range(0.5, 5);
        this.events.push({ t: 'grant', slot, item: e.item, count: e.count });
        return true;
      });
      this.flushWorld();
    }

    const humans = this.entries.filter((e) => !e.bot);
    const waiting = (humans.length ? humans : this.entries).some((e) => e.finish === null);
    if (!waiting && this.closingAt > this.time + 4) this.closingAt = this.time + 4;
    if (this.time >= this.closingAt) this.finishRace();
  }

  private flushWorld() {
    for (const ev of this.world.events) {
      if (ev.t === 'hit' || ev.t === 'slip') {
        const e = this.entry(ev.slot)!;
        if (this.time - e.lastHitT < 0.7) continue;
        e.lastHitT = this.time;
        if (e.rider) {
          if (ev.t === 'hit') e.rider.wipeout(ev.cause);
          else e.rider.slipOut();
        }
      } else if (ev.t === 'dodged') {
        const e = this.entry(ev.slot)!;
        if (e.rider) e.rider.boost = 1;
      } else if (ev.t === 'blizzard') for (const s of ev.slots) this.entry(s)!.blindT = 6;
      this.events.push(ev);
    }
    this.world.events.length = 0;
  }

  private runBots(dt: number) {
    const lead = Math.max(...this.entries.filter((e) => !e.bot).map((e) => -e.st.z), -1e9);
    for (const e of this.entries) {
      if (!e.bot || !e.rider) continue;
      const r = e.rider;
      if (this.time > 0) {
        e.blindT = Math.max(0, e.blindT - dt);
        // Gentle elastic so bots stay in the fight without teleporting past anyone.
        const gap = lead > -1e8 ? -e.st.z - lead : 0;
        r.speedMul = 0.955 + e.info.skill * 0.05 - clamp(gap / 260, -0.45, 0.5) * 0.11;
        if (r.d > COURSE_LENGTH + 5) {
          r.controllable = false;
          r.vel.multiplyScalar(Math.exp(-0.9 * dt));
          const c = this.course;
          r.yaw += clamp((c.centerX(r.d + 20) - r.pos.x) / 40, -0.5, 0.5) * dt;
          if (r.d < COURSE_LENGTH + 130) for (let i = 0; i < 2; i++) r.step(e.bot.input);
        } else {
          e.bot.update(dt, e.item !== 'none', this.world.hazards.filter((h) => h.kind === 'ice' || e.info.skill > 0.6).map((h) => ({ x: h.x, z: h.z, r: 1.6 })));
          if (e.blindT > 0) e.bot.input.steer = clamp(e.bot.input.steer * 0.6 + Math.sin(this.time * 3 + e.info.slot) * 0.35, -1, 1);
          for (let i = 0; i < 2; i++) r.step(e.bot.input);
          this.botItem(e);
        }
        r.events.length = 0;
      }
      const item = ITEMS.indexOf(e.item);
      readRider(r, e.st, this.time, e.finish !== null);
      e.st.item = item;
    }
    for (const e of this.entries) if (!e.bot) e.st.item = ITEMS.indexOf(e.item);
    // Shoulder room: bots shove off whoever they are overlapping.
    for (const e of this.entries) {
      if (!e.rider || e.st.mode !== Mode.Ride) continue;
      for (const o of this.entries) {
        const dx = e.st.x - o.st.x;
        const dz = e.st.z - o.st.z;
        const q = dx * dx + dz * dz;
        if (o === e || q > 1.3 || Math.abs(e.st.y - o.st.y) > 1.2) continue;
        e.rider.vel.x += (Math.sign(dx) || (e.info.slot > o.info.slot ? 1 : -1)) * 14 * dt;
      }
    }
  }
  private botItem(e: Entry) {
    if (e.item === 'none' || this.time < e.botUseAt || e.st.mode !== Mode.Ride) return;
    const me = e.target;
    const near = (from: number, to: number, width: number) =>
      this.entries.some((o) => o !== e && o.target.racing && me.z - o.st.z > from && me.z - o.st.z < to && Math.abs(o.st.x - me.x) < width);
    let go = false;
    let aim = 1;
    switch (e.item) {
      case 'green':
        if (near(4, 45, 5)) go = true;
        else if (near(-22, -4, 4)) { go = true; aim = -1; }
        break;
      case 'red': go = me.rank > 0 && near(8, 170, 60); break;
      case 'ice': case 'fake': go = near(-40, -5, 9); aim = -1; break;
      case 'cocoa': case 'cocoa3': go = Math.abs(e.bot!.input.steer) < 0.25; break;
      default: go = true;
    }
    if (go || this.time > e.botUseAt + 14) {
      if (e.item === 'ice' || e.item === 'fake') aim = -1;
      this.requestUse(e.info.slot, aim);
      e.botUseAt = this.time + this.rng.range(1.2, 3);
    }
  }

  results(): ResultRow[] {
    const rows = this.order.map((slot, i): ResultRow => {
      const e = this.entry(slot)!;
      const tricks = e.finish !== null ? e.finalTricks : e.st.score;
      const placement = PLACE_POINTS[i] ?? 0;
      return { slot, name: e.info.name, bot: e.info.bot, place: i + 1, time: e.finish, tricks, placement, total: placement + tricks };
    });
    return rows.sort((a, b) => b.total - a.total || a.place - b.place);
  }
  private finishRace() {
    this.done = true;
    this.events.push({ t: 'results', rows: this.results() });
  }
}

/** Items that act on their user. Shared by bots (host) and the local player (client). */
export function applySelf(r: Rider, item: ItemId) {
  if (item === 'cocoa' || item === 'cocoa3') r.cocoaT = 1.7;
  else if (item === 'shield') r.shieldT = 12;
  else if (item === 'yeti') {
    r.yetiT = 7;
    r.slipT = 0;
  } else if (item === 'avalanche') r.surfT = 5.5;
}
