import * as THREE from 'three';
import { Sound } from './audio/audio';
import { clamp, lerp, wrapAngle } from './core/math';
import { Input } from './input';
import { ClientLink, HostLink, type Link } from './net/link';
import { cleanCode, type RaceSetup, type SnapAvalanche, type Snapshot } from './net/protocol';
import { View } from './render/view';
import { OUTFITS } from './render/riderModel';
import { BIOME_IDS, type BiomeId } from './sim/biomes';
import { COURSE_LENGTH, Course } from './sim/course';
import { Director, applySelf, startSpot, type RaceEvent, type RosterEntry } from './sim/director';
import { BLUE_DODGE_POINTS, BLUE_LOCK_TIME, ITEM_INFO, ITEMS, ROLL_TIME, type ItemId } from './sim/items';
import { Mode, Rider, STEP } from './sim/rider';
import { F, blankState, isStale, readRider, type RiderState } from './sim/state';
import { Hud } from './ui/hud';
import { Menus, type Prefs } from './ui/menus';

const now = () => performance.now() / 1000;
const PREF_KEY = 'surf-alpine-prefs';

function setHash(hash: string) {
  try {
    history.replaceState(null, '', location.pathname + location.search + hash);
  } catch { /* sandboxed frame */ }
}
function loadPrefs(): Prefs {
  const d: Prefs = { name: '', outfit: Math.floor(Math.random() * OUTFITS.length), quality: 'high', volume: 0.7, autoScale: true };
  try {
    Object.assign(d, JSON.parse(localStorage.getItem(PREF_KEY) ?? '{}'));
  } catch { /* private browsing */ }
  d.outfit = clamp(d.outfit | 0, 0, OUTFITS.length - 1);
  return d;
}

/** Buffers another rider's snapshots and plays them back smoothly. */
class Track {
  buf: RiderState[] = [];
  out: RiderState;
  constructor(slot: number) {
    this.out = blankState(slot);
  }
  push(s: RiderState) {
    const l = this.buf[this.buf.length - 1];
    if (l && (s.t === l.t || isStale(s.t, l.t))) return;
    if (l && s.t < l.t) this.buf.length = 0;
    this.buf.push(s);
    if (this.buf.length > 24) this.buf.shift();
  }
  at(t: number): RiderState {
    const b = this.buf;
    if (!b.length) return this.out;
    let i = b.length - 1;
    while (i > 0 && b[i - 1].t > t) i--;
    const q = b[i];
    const p = b[Math.max(0, i - 1)];
    const o = this.out;
    const span = q.t - p.t;
    if (span <= 0 || t >= q.t) {
      // Ran dry: coast briefly on the last known velocity.
      Object.assign(o, q);
      const x = clamp(t - q.t, 0, 0.25);
      o.x += q.vx * x;
      o.z += q.vz * x;
      o.y += q.vy * x;
      return o;
    }
    const k = clamp((t - p.t) / span, 0, 1);
    Object.assign(o, k > 0.5 ? q : p);
    const jump = Math.hypot(q.x - p.x, q.z - p.z) > 20 + 60 * span;
    if (jump) return Object.assign(o, q);
    const k2 = k * k;
    const k3 = k2 * k;
    const h = (a: number, va: number, c: number, vc: number) =>
      (2 * k3 - 3 * k2 + 1) * a + (k3 - 2 * k2 + k) * span * va + (-2 * k3 + 3 * k2) * c + (k3 - k2) * span * vc;
    o.x = h(p.x, p.vx, q.x, q.vx);
    o.y = h(p.y, p.vy, q.y, q.vy);
    o.z = h(p.z, p.vz, q.z, q.vz);
    for (const c of ['vx', 'vy', 'vz', 'edge', 'load', 'tuck', 'brake', 'crashSpin'] as const) o[c] = lerp(p[c], q[c], k);
    const s = p.qx * q.qx + p.qy * q.qy + p.qz * q.qz + p.qw * q.qw < 0 ? -1 : 1;
    for (const c of ['qx', 'qy', 'qz', 'qw'] as const) o[c] = lerp(p[c], q[c] * s, k);
    const l = Math.hypot(o.qx, o.qy, o.qz, o.qw) || 1;
    for (const c of ['qx', 'qy', 'qz', 'qw'] as const) o[c] /= l;
    return o;
  }
}

interface Race {
  setup: RaceSetup;
  course: Course;
  me: number;
  rider: Rider | null;
  state: RiderState;
  simT: number;
  tracks: Map<number, Track>;
  snap: Snapshot | null;
  avalanches: SnapAvalanche[];
  item: ItemId;
  count: number;
  readyAt: number;
  blindUntil: number;
  finishedAt: number | null;
  closing: number;
  lastCount: number;
  goHeld: number;
  sent: number;
  tags: Map<number, HTMLElement>;
  warned: Set<number>;
  over: boolean;
  going: boolean;
}

export class Game {
  view: View;
  hud: Hud;
  menus: Menus;
  input = new Input();
  sound = new Sound();
  prefs = loadPrefs();
  link: Link | null = null;
  race: Race | null = null;
  private attract: { director: Director; states: RiderState[]; focus: number; until: number } | null = null;
  private last = now();
  private shownTips = 0;
  private railTips = 0;
  private grindTips = 0;
  private tipUntil = 0;
  private loadToken = 0;
  /** The single-file build is for previews inside sandboxed frames, where WebRTC is blocked. */
  readonly canHost = import.meta.env.MODE !== 'single' && typeof RTCPeerConnection !== 'undefined';

  constructor(canvas: HTMLCanvasElement) {
    this.view = new View(canvas);
    this.view.autoScale = this.prefs.autoScale;
    this.sound.volume = this.prefs.volume;
    this.hud = new Hud(() => this.view.icons);
    this.hud.onTick = () => this.sound.tick();
    this.hud.el.hidden = true;
    this.menus = new Menus({
      profile: (name, outfit) => {
        Object.assign(this.prefs, { name, outfit });
        this.save();
      },
      create: () => void this.create(),
      join: (c) => void this.join(c),
      solo: () => this.solo(),
      leave: () => this.leave(),
      start: () => (this.link as HostLink).start(),
      settings: (s) => (this.link as HostLink).setSettings(s),
      again: () => (this.link as HostLink).toLobby(),
      resume: () => {
        if (this.race) this.input.enabled = true;
      },
      prefs: (p) => {
        Object.assign(this.prefs, p);
        this.save();
        if (p.volume !== undefined) this.sound.setVolume(p.volume);
        if (p.autoScale !== undefined) this.view.autoScale = p.autoScale;
        if (p.quality) this.view.setQuality(p.quality);
      },
    }, this.prefs, this.canHost);
    document.body.append(this.hud.el, this.menus.el);
    addEventListener('pointerdown', () => this.sound.unlock());
    addEventListener('keydown', () => this.sound.unlock());
    addEventListener('beforeunload', () => this.link?.close());
    this.keepAlive();
  }
  private save() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(this.prefs));
    } catch { /* private browsing */ }
  }

  async boot() {
    this.menus.home(this.canHost ? cleanCode(location.hash.slice(1)) : '');
    this.view.setQuality(this.prefs.quality);
    requestAnimationFrame(this.loop);
    await this.startAttract();
  }

  /** Bots race behind the menus. */
  private async startAttract() {
    const token = ++this.loadToken;
    await new Promise((r) => setTimeout(r, 30));
    const biome = BIOME_IDS[Math.floor(Math.random() * BIOME_IDS.length)];
    const seed = 1 + Math.floor(Math.random() * 9999);
    const course = new Course(biome, seed);
    const roster: RosterEntry[] = OUTFITS.map((_, i) => ({ slot: i, id: `a${i}`, name: '', bot: true, outfit: i, skill: 0.5 + i * 0.06 }));
    if (token !== this.loadToken) return;
    await this.view.load(course, roster, () => {});
    if (token !== this.loadToken) return;
    const director = new Director(course, roster, seed);
    director.time = -0.2;
    this.attract = { director, states: director.entries.map((e) => e.st), focus: 0, until: 0 };
  }
  private stepAttract(dt: number) {
    const a = this.attract!;
    const D = a.director;
    let n = Math.min(6, Math.round(dt * 60));
    while (n-- > 0) D.tick();
    if (D.time > 90 || D.done) {
      const again = new Director(D.course, D.entries.map((e) => e.info), Math.floor(Math.random() * 1e6));
      a.director = again;
      a.states = again.entries.map((e) => e.st);
    }
    if (D.time > a.until) {
      a.until = D.time + 9;
      a.focus = D.order[Math.floor(Math.random() * 3)];
    }
    for (const e of D.events) if (e.t === 'box') this.view.world!.boxes.gone[e.id] = 4;
    D.events.length = 0;
    this.view.frame({ dt, time: D.time, renderTime: D.time, me: a.focus, states: a.states, avalanches: [], blizzard: 0, lookBack: false, orbit: false });
  }

  // --- lobby ----------------------------------------------------------------
  private name() {
    return this.prefs.name.trim() || 'Rider';
  }
  private attach(l: Link) {
    this.link = l;
    const relobby = () => {
      if (this.race || this.menus.current === 'loading') return;
      this.menus.lobby(l.lobby, l.isHost, l.myId, l.online);
    };
    l.on = {
      lobby: (s) => {
        if (l instanceof ClientLink) l.lobby = s;
        if (this.race?.over && s.phase === 'lobby') this.endRace();
        else relobby();
      },
      race: (s) => void this.loadRace(s),
      go: () => this.begin(),
      events: (e) => e.forEach((x) => this.event(x)),
      snapshot: (s) => this.snapshot(s),
      closed: (why) => {
        this.leave(why);
      },
    };
    if (l.online) setHash(`#${l.lobby.code}`);
    relobby();
  }
  async create() {
    this.menus.busy('Opening a lobby');
    try {
      this.attach(await HostLink.create(this.name(), this.prefs.outfit));
    } catch (e) {
      this.menus.home('', (e as Error).message);
    }
  }
  async join(raw: string) {
    const code = cleanCode(raw);
    if (code.length !== 5) return this.menus.home(code, 'Lobby codes have five characters.');
    this.menus.busy(`Joining ${code}`);
    try {
      this.attach(await ClientLink.join(code, this.name(), this.prefs.outfit));
    } catch (e) {
      this.menus.home(code, (e as Error).message);
    }
  }
  solo() {
    this.attach(HostLink.offline(this.name(), this.prefs.outfit));
  }
  leave(error = '') {
    this.link?.close();
    this.link = null;
    this.menus.closePause();
    this.sound.silence();
    this.race = null;
    this.input.enabled = false;
    this.hud.el.hidden = true;
    this.loadToken++;
    setHash('');
    this.menus.home('', error);
    if (!this.attract) void this.startAttract();
  }

  // --- race lifecycle ---------------------------------------------------------
  private async loadRace(setup: RaceSetup) {
    const link = this.link!;
    const token = ++this.loadToken;
    this.attract = null;
    this.race = null;
    this.menus.closePause();
    this.hud.el.hidden = true;
    const progress = this.menus.loading(setup.biome as BiomeId, setup.seed);
    await new Promise((r) => setTimeout(r, 40));
    progress(0.08, 'Raising the mountain');
    await new Promise((r) => setTimeout(r, 40));
    const course = new Course(setup.biome, setup.seed);
    await this.view.load(course, setup.roster, progress);
    if (token !== this.loadToken || this.link !== link) return;
    const mine = setup.roster.find((r) => r.id === link.myId);
    const me = mine?.slot ?? setup.roster[0].slot;
    const spot = startSpot(me);
    let rider: Rider | null = null;
    if (mine) {
      rider = new Rider(course);
      rider.place(spot.d, spot.u);
    }
    this.race = {
      setup, course, me, rider, state: blankState(me), simT: 0, tracks: new Map(), snap: null, avalanches: [], item: 'none', count: 0, readyAt: 0,
      blindUntil: -1e9, finishedAt: null, closing: Infinity, lastCount: 9, goHeld: 0, sent: 0, tags: new Map(), warned: new Set(), over: false, going: false,
    };
    this.hud.clearTags();
    for (const r of setup.roster) {
      const t = new Track(r.slot);
      const p = startSpot(r.slot);
      const dummy = new Rider(course);
      dummy.place(p.d, p.u);
      readRider(dummy, t.out, -99, false);
      t.push({ ...t.out });
      this.race.tracks.set(r.slot, t);
      if (r.slot !== me) this.race.tags.set(r.slot, this.hud.tag(r.slot, r.name, r.outfit));
    }
    if (rider) readRider(rider, this.race.state, 0, false);
    this.hud.begin(setup.roster, me);
    link.loaded(course, setup.raceId);
    progress(1, 'Waiting for the other riders');
  }
  private begin() {
    const r = this.race;
    if (!r) return;
    r.going = true;
    this.menus.hide();
    this.hud.el.hidden = false;
    this.input.reset();
    this.input.enabled = true;
    if (this.shownTips === 0) this.hud.tip('Tuck with W just before the start for a launch boost');
  }
  private endRace() {
    this.race = null;
    this.hud.el.hidden = true;
    this.input.enabled = false;
    this.sound.silence();
    const l = this.link!;
    this.menus.lobby(l.lobby, l.isHost, l.myId, l.online);
  }
  private who(slot: number) {
    const r = this.race!.setup.roster.find((x) => x.slot === slot)!;
    return { name: slot === this.race!.me ? 'You' : r.name, outfit: r.outfit };
  }

  private snapshot(s: Snapshot) {
    const r = this.race;
    if (!r) return;
    r.snap = s;
    for (const q of s.riders) r.tracks.get(q.slot)?.push(q);
    r.avalanches = s.avalanches;
    this.view.world?.items.snapshot(s.time, s.balls);
    for (const b of s.balls)
      if (b.kind === 'red' && b.target === r.me && r.rider && !r.warned.has(b.id) && Math.hypot(b.x - r.rider.pos.x, b.z - r.rider.pos.z) < 75) {
        r.warned.add(b.id);
        this.hud.warn('Red snowball behind you', 'Drop something or cut behind a tree', 'red', 1.7);
        this.sound.warn();
      }
  }

  private event(e: RaceEvent) {
    const r = this.race;
    const w = this.view.world;
    if (!r || !w) return;
    const mine = 'slot' in e && e.slot === r.me && !!r.rider;
    const near = (slot: number) => {
      const s = r.tracks.get(slot)?.out;
      return s ? Math.hypot(s.x - this.view.camera.position.x, s.z - this.view.camera.position.z) < 45 : false;
    };
    switch (e.t) {
      case 'grant':
        if (!mine) break;
        r.item = e.item;
        r.count = e.count;
        r.readyAt = r.simT + ROLL_TIME;
        this.hud.roll(e.item, e.count, now() + ROLL_TIME);
        setTimeout(() => {
          if (this.race !== r || r.item !== e.item) return;
          this.sound.got();
          if (this.shownTips < 4) {
            this.shownTips++;
            this.hud.tip(`${ITEM_INFO[e.item].hint}. Press ${this.input.usingPad ? 'LB' : 'E'} to use it`);
            setTimeout(() => this.hud.tip(''), 3200);
          }
        }, ROLL_TIME * 1000);
        break;
      case 'use':
        if (mine) {
          r.count = e.left;
          if (e.left <= 0) r.item = 'none';
          this.hud.setItem(r.item, r.count);
        } else {
          if (near(e.slot)) e.item === 'yeti' ? this.sound.roar() : e.item === 'red' || e.item === 'green' ? this.sound.throwBall() : undefined;
          if (e.item === 'blue' || e.item === 'avalanche' || e.item === 'yeti') this.hud.feed(this.who(e.slot), 'used', { item: e.item });
        }
        break;
      case 'box':
        w.boxes.gone[e.id] = 4;
        if (mine) this.sound.box();
        break;
      case 'pop': {
        w.items.pop(e.id, e.kind, new THREE.Vector3(e.x, e.y, e.z));
        const d = Math.hypot(e.x - this.view.camera.position.x, e.z - this.view.camera.position.z);
        if (e.kind === 'blue') {
          if (d < 160) this.sound.boom();
          if (d < 60) this.view.kick(0.9);
        } else if (d < 40) this.sound.land(12);
        break;
      }
      case 'hazard': w.items.addHazard(e.h); break;
      case 'hazardGone': w.items.removeHazard(e.id); break;
      case 'hit': {
        const item: ItemId = e.cause === 'landing' || e.cause === 'obstacle' ? 'none' : e.cause;
        if (mine) {
          const shielded = r.rider!.shieldT > 0;
          if (r.rider!.wipeout(e.cause, e.cause === 'blue' ? 1.6 : 1.25)) {
            const by = this.who(e.by);
            this.hud.warn(e.by === r.me ? 'Hit by your own snowball' : `${by.name} got you`, '', 'ice', 1.3);
          } else if (shielded) {
            this.sound.shatter();
            this.hud.warn('Blocked', '', 'good', 0.9);
          }
        } else {
          const s = r.tracks.get(e.slot)?.out;
          if (s) this.view.splash(s, 1);
          if (e.by === r.me) this.sound.trick(1);
        }
        if (item !== 'none') this.hud.feed(this.who(e.by), { item }, this.who(e.slot));
        break;
      }
      case 'slip':
        if (mine && !r.rider!.slipOut()) this.sound.shatter();
        this.hud.feed(this.who(e.by), { item: 'ice' }, this.who(e.slot));
        break;
      case 'lock':
        if (mine) {
          this.hud.warn('Blue snowball overhead', `Be mid-trick worth ${BLUE_DODGE_POINTS}+ when it drops`, 'blue', BLUE_LOCK_TIME);
          for (let i = 0; i < 4; i++) setTimeout(() => this.sound.warn(), i * 560);
        }
        break;
      case 'dodged':
        if (mine) {
          r.rider!.boost = 1;
          this.hud.warn('Dodged the blue', 'Boost refilled', 'good', 1.6);
          this.sound.finish();
        }
        this.hud.feed(this.who(e.slot), 'dodged', { item: 'blue' });
        break;
      case 'avalanche': {
        this.sound.boom();
        const ahead = r.rider && r.rider.d > e.a.d;
        if (e.a.owner !== r.me && ahead) this.hud.warn('Avalanche', 'Get airborne or outrun it', 'red', 2);
        break;
      }
      case 'blizzard':
        if (e.slots.includes(r.me)) {
          r.blindUntil = r.simT + 6;
          this.hud.warn('Blizzard', `Sent by ${this.who(e.by).name}`, 'ice', 1.6);
        }
        break;
      case 'finish':
        this.hud.feed(this.who(e.slot), `finished ${['first', 'second', 'third'][e.place - 1] ?? `in place ${e.place}`}`);
        break;
      case 'closing': r.closing = e.at; break;
      case 'takeover': this.hud.feed(this.who(e.slot), 'left; a bot took their board'); break;
      case 'results': {
        r.over = true;
        this.input.enabled = false;
        this.menus.closePause();
        this.hud.el.hidden = true;
        const host = this.link!.isHost;
        this.menus.results(e.rows, r.rider ? r.me : -1, new Map(r.setup.roster.map((x) => [x.slot, x.outfit])), host);
        break;
      }
    }
  }

  // --- simulation ---------------------------------------------------------------
  private useItem(aim: number) {
    const r = this.race!;
    const rd = r.rider!;
    if (r.item === 'none' || r.simT < r.readyAt || r.simT < 0 || r.finishedAt !== null || rd.mode === Mode.Crash || rd.mode === Mode.Reset) return;
    // Feel is instant: effects on yourself apply now, the host confirms the rest.
    applySelf(rd, r.item);
    if (r.item === 'cocoa' || r.item === 'cocoa3') this.sound.boost();
    else if (r.item === 'yeti') {
      this.sound.roar();
      this.view.kick(0.6);
    } else if (r.item === 'shield') this.sound.shieldUp();
    else if (r.item === 'green' || r.item === 'red' || r.item === 'blue') this.sound.throwBall();
    const drop = r.item === 'ice' || r.item === 'fake';
    this.link!.useItem(drop ? (aim > 0 ? 1 : -1) : aim < 0 ? -1 : 1);
    r.readyAt = r.simT + 0.35;
  }

  private railTip(text: string, secs: number) {
    this.hud.tip(text);
    this.tipUntil = now() + secs;
  }

  private simulate(target: number) {
    const r = this.race!;
    const rd = r.rider;
    const { rider: inp, act } = this.input.read();
    if (act.menu) {
      this.menus.pause(true);
      this.input.enabled = !this.menus.paused;
    }
    if (rd) {
      if (act.reset && r.simT > 0 && rd.controllable) rd.reset();
      if (act.use !== null) this.useItem(act.use);
      if (r.simT < 0 && target >= 0 && r.goHeld > 0.02 && r.goHeld < 0.75) {
        rd.cocoaT = 0.9;
        this.sound.boost();
        this.hud.warn('Perfect launch', '', 'good', 1);
      }
      if (target < 0) r.goHeld = inp.pitch > 0.3 ? r.goHeld + Math.max(0, target - r.simT) : 0;
    }
    if (r.simT < 0 && target >= 0) this.hud.tip('');
    let steps = 0;
    while (r.simT + STEP <= target) {
      if (steps++ > 60) {
        r.simT = target;
        break;
      }
      r.simT += STEP;
      if (rd && r.simT > 0) {
        this.contact(rd);
        rd.step(inp);
      }
    }
    if (rd) {
      if (r.finishedAt === null && rd.d >= COURSE_LENGTH) {
        r.finishedAt = r.simT;
        rd.controllable = false;
        this.sound.finish();
        this.hud.setItem('none', 0);
      }
      if (r.finishedAt !== null) {
        const dt = Math.max(0, steps * STEP);
        rd.vel.multiplyScalar(Math.exp(-0.9 * dt));
        rd.yaw += clamp((r.course.centerX(rd.d + 20) - rd.pos.x) / 40, -0.5, 0.5) * dt;
      }
      readRider(rd, r.state, r.simT, r.finishedAt !== null);
      r.state.item = ITEMS.indexOf(r.item);
      for (const e of rd.events) {
        if (e.t === 'ollie') this.sound.ollie(e.power);
        else if (e.t === 'land') {
          if (e.impact > 1) {
            this.sound.land(e.impact);
            this.view.splash(r.state, clamp(e.impact / 22, 0.05, 1));
            this.view.kick(clamp((e.impact - 7) / 26, 0, 0.55));
          }
          if (e.trick) {
            this.hud.trick(e.trick);
            this.sound.trick(e.trick.combo - 1 + (e.trick.points > 900 ? 1 : 0));
          }
        } else if (e.t === 'crash') {
          if (e.cause !== 'ice') this.sound.crash();
          this.view.kick(1);
          this.view.splash(r.state, 1);
          if (e.cause !== 'landing' && e.cause !== 'obstacle') this.view.flashScreen(0.55, e.cause === 'blue' ? 0x9cc4ff : 0xffffff);
        } else if (e.t === 'grind') {
          if (e.on) {
            this.sound.clank();
            this.view.kick(0.16);
            if (this.grindTips++ < 3) this.railTip(`Grinding. Steer to slide, ${this.input.usingPad ? 'A' : 'Space'} to jump off`, 2.4);
          }
        } else if (e.t === 'bump') this.sound.land(e.speed);
        else if (e.t === 'reset') this.view.flashScreen(1);
      }
      rd.events.length = 0;
      const t = now();
      if (t - r.sent > 1 / 31 && r.simT > 0) {
        r.sent = t;
        this.link!.sendState(r.state);
      }
    }
    return act;
  }
  /** Shoulder contact with whoever is alongside. Each player resolves their own side. */
  private contact(rd: Rider) {
    if (rd.mode === Mode.Crash || rd.mode === Mode.Reset) return;
    for (const [slot, t] of this.race!.tracks) {
      if (slot === this.race!.me) continue;
      const o = t.out;
      if (o.mode === Mode.Reset || o.mode === Mode.Crash) continue;
      const dx = rd.pos.x - o.x;
      const dz = rd.pos.z - o.z;
      const q = dx * dx + dz * dz;
      if (q > 1.21 || q < 1e-5 || Math.abs(rd.pos.y - o.y) > 1.3) continue;
      const l = Math.sqrt(q);
      const push = (1.1 - l) * 26 * STEP;
      rd.vel.x += (dx / l) * push * 4;
      rd.vel.z += (dz / l) * push;
      if (rd.mode === Mode.Ride) rd.yaw += wrapAngle(Math.atan2(rd.vel.x, -rd.vel.z) - rd.yaw) * 0.02;
    }
  }

  private loop = () => {
    requestAnimationFrame(this.loop);
    if (!document.hidden) this.tick(true);
  };
  /** Browsers pause animation frames in background tabs; a worker keeps a hidden host refereeing. */
  private keepAlive() {
    try {
      const w = new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),33)'], { type: 'text/javascript' })));
      w.onmessage = () => {
        if (document.hidden) this.tick(false);
      };
    } catch { /* no workers: hidden tabs simply pause */ }
  }

  private tick(draw: boolean) {
    const t = now();
    const dt = Math.min(1, t - this.last);
    this.last = t;
    this.link?.update();
    const r = this.race;
    if (!r) {
      if (this.attract && draw && this.view.world) this.stepAttract(Math.min(dt, 0.1));
      return;
    }
    const time = r.going ? this.link!.raceTime() : -5;
    if (r.simT === 0 && !r.going) r.simT = time;
    if (r.going && r.simT > time + 1) r.simT = time;
    const act = r.going ? this.simulate(time) : null;
    if (draw) this.draw(r, dt, time, act?.lookBack ?? false);
  }

  private draw(r: Race, dt: number, time: number, lookBack: boolean) {
    const delay = this.link!.isHost ? 0.055 : 0.11;
    const states: RiderState[] = [];
    for (const [slot, tr] of r.tracks) states.push(slot === r.me && r.rider ? r.state : tr.at(time - delay));
    const blind = r.simT < r.blindUntil ? Math.min(1, (r.blindUntil - r.simT) * 1.4, (r.simT - r.blindUntil + 6) * 2) : 0;
    const done = r.finishedAt !== null && r.simT - r.finishedAt > 1.1;
    this.view.frame({ dt, time, renderTime: time - delay, me: r.me, states, avalanches: r.avalanches, blizzard: blind, lookBack, orbit: done || r.over });
    const me = states.find((s) => s.slot === r.me)!;
    if (r.over) {
      this.sound.silence();
      return;
    }
    let roar = 0;
    for (const a of r.avalanches) roar = Math.max(roar, clamp(1 - Math.abs(-me.z - a.d) / 120, 0, 1));
    this.sound.ride(me, blind, roar);

    // Countdown.
    if (r.going) {
      const c = Math.ceil(-time);
      if (c !== r.lastCount && c <= 3 && c >= 0) {
        this.hud.count(c === 0 ? 'GO' : String(c));
        this.sound.beep(c === 0);
      }
      r.lastCount = c;
    }
    const order = r.snap?.order ?? r.setup.roster.map((x) => x.slot);
    const progress = new Map(states.map((s) => [s.slot, -s.z] as const));
    const rd = r.rider;
    let live: { text: string; points: number } | null = null;
    if (rd && rd.livePoints > 60) live = { text: rd.mode === Mode.Grind ? 'Grinding' : spinText(rd), points: rd.livePoints };
    this.hud.frame({
      time: r.finishedAt ?? Math.max(0, time), place: Math.max(1, order.indexOf(r.me) + 1), total: order.length, speed: Math.hypot(me.vx, me.vy, me.vz),
      boost: rd?.boost ?? me.boost, boosting: (me.flags & F.Boosting) !== 0, score: me.score, order, progress, live,
    }, now());
    if (r.finishedAt !== null && r.closing < Infinity) this.hud.tip(`Results in ${Math.max(0, Math.ceil(r.closing - time))}`);

    // Teach rails the first few times one is coming up.
    if (rd && r.finishedAt === null && rd.mode === Mode.Ride && this.railTips < 3 && now() > this.tipUntil + 6 && r.simT > r.readyAt + 3.5) {
      const near = r.course.rails.find((q) => q.d0 - rd.d > 12 && q.d0 - rd.d < 45 && Math.abs(q.pts[0] - rd.pos.x) < 9);
      if (near) {
        this.railTips++;
        this.railTip('Rail ahead: ride up its ramp, or jump beside it, and you lock on', 3);
      }
    }
    if (this.tipUntil && now() > this.tipUntil && r.finishedAt === null) {
      this.hud.tip('');
      this.tipUntil = 0;
    }
    // Who a red would chase, or is chasing.
    const prey = new Set<number>();
    if (rd && r.finishedAt === null) {
      if (r.item === 'red' && r.simT > r.readyAt) prey.add(order[order.indexOf(r.me) - 1]);
      for (const b of r.snap?.balls ?? []) if (b.kind === 'red' && b.owner === r.me) prey.add(b.target);
    }
    // Name tags.
    const cam = this.view.camera;
    const v = new THREE.Vector3();
    for (const [slot, el] of r.tags) {
      const s = states.find((q) => q.slot === slot)!;
      v.set(s.x, s.y + (s.flags & F.Yeti ? 3.3 : 2.25), s.z);
      const dist = v.distanceTo(cam.position);
      v.project(cam);
      const hunted = prey.has(slot);
      el.classList.toggle('prey', hunted);
      const on = v.z < 1 && dist < (hunted ? 320 : 85) && Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && s.mode !== Mode.Reset && blind < 0.4;
      el.style.display = on ? '' : 'none';
      if (on) {
        const k = hunted ? 1 : clamp(1.15 - dist / 95, 0.5, 1);
        el.style.transform = `translate(${((v.x * 0.5 + 0.5) * innerWidth).toFixed(1)}px,${((0.5 - v.y * 0.5) * innerHeight).toFixed(1)}px) translate(-50%,-100%) scale(${k.toFixed(2)})`;
      }
    }
  }
}
function spinText(r: Rider): string {
  const deg = Math.round(Math.abs(r.spin) / (Math.PI / 2)) * 90;
  const fl = Math.abs(r.flip) / (Math.PI * 2);
  const a: string[] = [];
  if (fl > 0.3) a.push(fl > 1.2 ? `${Math.round(fl)}× flip` : 'Flip');
  if (deg >= 180) a.push(String(deg));
  if (r.grab) a.push('Grab');
  return a.join(' ') || 'Air';
}
