import Peer, { type DataConnection, type PeerOptions } from 'peerjs';
import { BIOME_IDS } from '../sim/biomes';
import { COURSE_VERSION, randomSeed, type Course } from '../sim/course';
import { COUNTDOWN, Director, type RaceEvent, type RosterEntry } from '../sim/director';
import { isStale, stateIsSane, type RiderState } from '../sim/state';
import { clamp } from '../core/math';
import {
  cleanName, decodeSnapshot, decodeState, encodeSnapshot, encodeState, makeCode,
  type ClientMsg, type HostMsg, type LobbyPlayer, type LobbySettings, type LobbyState, type RaceSetup, type Snapshot,
} from './protocol';

const PREFIX = 'surf-alpine-v1-';
const MAX_PLAYERS = 8;
const TIMEOUT = 9;
const BOT_NAMES = ['Kaya', 'Juno', 'Björn', 'Remy', 'Sable', 'Tuuli', 'Ozzy', 'Pike', 'Marlo', 'Frost', 'Inez', 'Dax'];
const now = () => performance.now() / 1000;

export interface LinkEvents {
  lobby: (l: LobbyState) => void;
  race: (s: RaceSetup) => void;
  go: () => void;
  events: (e: RaceEvent[]) => void;
  snapshot: (s: Snapshot) => void;
  closed: (why: string) => void;
}
export interface Link {
  readonly isHost: boolean;
  readonly myId: string;
  readonly online: boolean;
  lobby: LobbyState;
  on: Partial<LinkEvents>;
  raceTime(): number;
  setProfile(name: string, outfit: number): void;
  loaded(course: Course, raceId: number): void;
  sendState(s: RiderState): void;
  useItem(aim: number): void;
  update(): void;
  close(): void;
}

/** `?broker=host:port` points at a self-hosted PeerServer; the default is PeerJS's public one. */
function peerOptions(): PeerOptions {
  const b = new URLSearchParams(location.search).get('broker') ?? (import.meta.env.VITE_PEER_BROKER as string | undefined);
  if (!b) return { debug: 1 };
  const [host, port] = b.split(':');
  const local = host === 'localhost' || host === '127.0.0.1';
  return { host, port: Number(port) || 443, path: '/', secure: !local && location.protocol === 'https:', debug: 1 };
}
function openPeer(id?: string): Promise<Peer> {
  return new Promise((ok, fail) => {
    const p = id ? new Peer(id, peerOptions()) : new Peer(peerOptions());
    const timer = setTimeout(() => {
      p.destroy();
      fail(new Error('The matchmaking server did not answer. Check your connection and try again.'));
    }, 12000);
    p.once('open', () => {
      clearTimeout(timer);
      ok(p);
    });
    p.once('error', (e) => {
      clearTimeout(timer);
      p.destroy();
      fail(e.type === 'unavailable-id' ? new Error('taken') : new Error('Could not reach the matchmaking server.'));
    });
  });
}

interface Guest { player: LobbyPlayer; ev: DataConnection; st: DataConnection | null; silent: number; loaded: number }

/** Time since the last call, capped so our own frozen tab is not mistaken for a silent peer. */
class Pulse {
  private last = now();
  lap() {
    const t = now();
    const dt = Math.min(0.25, t - this.last);
    this.last = t;
    return dt;
  }
}

export class HostLink implements Link {
  readonly isHost = true;
  readonly myId = 'host';
  lobby: LobbyState;
  on: Partial<LinkEvents> = {};
  director: Director | null = null;
  private peer: Peer | null = null;
  private guests = new Map<string, Guest>();
  private setup: RaceSetup | null = null;
  private raceId = 0;
  private course: Course | null = null;
  private selfLoaded = false;
  private loadDeadline = 0;
  private startedAt = 0;
  private lastSnap = 0;
  private lastLobby = 0;
  private slots = new Map<string, number>();
  private pulse = new Pulse();

  private constructor(name: string, outfit: number) {
    this.lobby = {
      code: '', phase: 'lobby',
      players: [{ id: 'host', name: cleanName(name), outfit, host: true, ping: 0 }],
      settings: { biome: 'alpine', seed: randomSeed(), bots: true, skill: 0.6 },
    };
  }
  get online() { return this.peer !== null; }
  static offline(name: string, outfit: number) {
    return new HostLink(name, outfit);
  }
  static async create(name: string, outfit: number): Promise<HostLink> {
    const h = new HostLink(name, outfit);
    for (let i = 0; ; i++) {
      const code = makeCode();
      try {
        h.peer = await openPeer(PREFIX + code);
        h.lobby.code = code;
        break;
      } catch (e) {
        if ((e as Error).message !== 'taken' || i > 4) throw e;
      }
    }
    h.peer.on('connection', (c) => h.accept(c));
    // The broker is only needed for new joins; races carry on without it.
    h.peer.on('disconnected', () => setTimeout(() => h.peer && !h.peer.destroyed && h.peer.reconnect(), 2000));
    return h;
  }

  private accept(c: DataConnection) {
    if (c.label === 'st') {
      c.on('data', (d) => {
        const g = this.guests.get(c.peer);
        if (!g || !(d instanceof ArrayBuffer)) return;
        g.st = c;
        g.silent = 0;
        const s = decodeState(d);
        const slot = this.slots.get(c.peer);
        if (s && slot !== undefined && stateIsSane(s)) {
          s.slot = slot; // never trust the sender about whose board this is
          this.director?.receive(s);
        }
      });
      c.on('open', () => {
        const g = this.guests.get(c.peer);
        if (g) g.st = c;
      });
      return;
    }
    c.on('data', (d) => this.fromGuest(c, d as ClientMsg));
    c.on('close', () => this.drop(c.peer));
    c.on('error', () => this.drop(c.peer));
  }
  private fromGuest(c: DataConnection, m: ClientMsg) {
    if (!m || typeof m !== 'object') return;
    const g = this.guests.get(c.peer);
    if (m.t === 'hello') {
      if (g) return;
      const refuse = (why: string) => {
        c.send({ t: 'refused', why } satisfies HostMsg);
        setTimeout(() => c.close(), 500);
      };
      if (m.version !== COURSE_VERSION) return refuse('This lobby is running a different version of the game. Refresh the page and try again.');
      if (this.guests.size + 1 >= MAX_PLAYERS) return refuse('This lobby is full.');
      const player: LobbyPlayer = { id: c.peer, name: cleanName(m.name), outfit: clamp(m.outfit | 0, 0, 7), host: false, ping: 0 };
      this.guests.set(c.peer, { player, ev: c, st: null, silent: 0, loaded: 0 });
      this.lobby.players.push(player);
      c.send({ t: 'welcome', id: c.peer, version: COURSE_VERSION } satisfies HostMsg);
      this.pushLobby();
      return;
    }
    if (!g) return;
    g.silent = 0;
    if (m.t === 'profile') {
      g.player.name = cleanName(m.name);
      g.player.outfit = clamp(m.outfit | 0, 0, 7);
      this.pushLobby();
    } else if (m.t === 'loaded') g.loaded = m.raceId;
    else if (m.t === 'use') {
      const slot = this.slots.get(c.peer);
      if (slot !== undefined) this.director?.requestUse(slot, Number(m.aim) || 0);
    } else if (m.t === 'ping') c.send({ t: 'pong', c: m.c, h: this.raceTime() } satisfies HostMsg);
  }
  private drop(id: string) {
    const g = this.guests.get(id);
    if (!g) return;
    this.guests.delete(id);
    this.lobby.players = this.lobby.players.filter((p) => p.id !== id);
    const slot = this.slots.get(id);
    this.slots.delete(id);
    if (slot !== undefined && this.director) this.director.takeOver(slot);
    try { g.ev.close(); g.st?.close(); } catch { /* already gone */ }
    this.pushLobby();
  }
  private broadcast(m: HostMsg) {
    for (const g of this.guests.values()) if (g.ev.open) g.ev.send(m);
  }
  private pushLobby() {
    this.lastLobby = now();
    this.broadcast({ t: 'lobby', lobby: this.lobby });
    this.on.lobby?.(this.lobby);
  }

  setProfile(name: string, outfit: number) {
    Object.assign(this.lobby.players[0], { name: cleanName(name), outfit });
    this.pushLobby();
  }
  setSettings(s: Partial<LobbySettings>) {
    Object.assign(this.lobby.settings, s);
    this.pushLobby();
  }
  start() {
    if (this.lobby.phase === 'loading' || this.lobby.phase === 'racing') return;
    const st = this.lobby.settings;
    const seed = st.seed >>> 0 || randomSeed();
    const roster: RosterEntry[] = this.lobby.players.slice(0, MAX_PLAYERS).map((p) => ({ slot: 0, id: p.id, name: p.name, bot: false, outfit: p.outfit, skill: 0 }));
    if (st.bots) {
      const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
      const used = new Set(roster.map((r) => r.outfit));
      while (roster.length < MAX_PLAYERS) {
        const outfit = [0, 1, 2, 3, 4, 5, 6, 7].find((o) => !used.has(o)) ?? roster.length;
        used.add(outfit);
        roster.push({ slot: 0, id: `bot${roster.length}`, name: names.pop()!, bot: true, outfit, skill: clamp(st.skill + (Math.random() - 0.5) * 0.35, 0.05, 1) });
      }
    }
    // Shuffled grid so the host is not always on pole.
    const slots = roster.map((_, i) => i).sort(() => Math.random() - 0.5);
    roster.forEach((r, i) => (r.slot = slots[i]));
    roster.sort((a, b) => a.slot - b.slot);
    this.slots = new Map(roster.filter((r) => !r.bot).map((r) => [r.id, r.slot]));
    this.setup = { biome: st.biome === 'random' ? BIOME_IDS[Math.floor(Math.random() * BIOME_IDS.length)] : st.biome, seed, roster, raceId: ++this.raceId };
    this.lobby.phase = 'loading';
    this.director = null;
    this.selfLoaded = false;
    this.loadDeadline = now() + 40;
    this.pushLobby();
    this.broadcast({ t: 'race', setup: this.setup });
    this.on.race?.(this.setup);
  }
  loaded(course: Course) {
    this.course = course;
    this.selfLoaded = true;
  }
  toLobby(newSeed = true) {
    this.director = null;
    this.setup = null;
    this.slots.clear();
    this.lobby.phase = 'lobby';
    if (newSeed) this.lobby.settings.seed = randomSeed();
    this.pushLobby();
  }

  raceTime() {
    return this.director ? now() - this.startedAt - COUNTDOWN : -COUNTDOWN;
  }
  sendState(s: RiderState) {
    this.director?.receive(s);
  }
  useItem(aim: number) {
    const slot = this.slots.get('host');
    if (slot !== undefined) this.director?.requestUse(slot, aim);
  }

  update() {
    const t = now();
    const dt = this.pulse.lap();
    for (const [id, g] of this.guests) if ((g.silent += dt) > (this.lobby.phase === 'loading' ? 45 : TIMEOUT)) this.drop(id);
    if (this.lobby.phase === 'loading' && this.selfLoaded && this.setup) {
      const waiting = [...this.guests].some(([id, g]) => this.slots.has(id) && g.loaded !== this.setup!.raceId);
      if (!waiting || t > this.loadDeadline) {
        this.director = new Director(this.course!, this.setup.roster, (Math.random() * 2 ** 31) | 0);
        this.startedAt = t;
        this.lobby.phase = 'racing';
        this.broadcast({ t: 'go' });
        this.on.go?.();
        this.pushLobby();
      }
    }
    const D = this.director;
    if (!D) {
      if (t - this.lastLobby > 2 && this.guests.size) this.pushLobby();
      return;
    }
    let budget = 600; // catch up ten seconds at most; past that, slip the clock rather than freeze
    while (D.time < this.raceTime() && budget-- > 0) D.tick();
    if (budget <= 0) this.startedAt = t - COUNTDOWN - D.time;
    if (D.events.length) {
      const events = D.events.splice(0);
      this.broadcast({ t: 'ev', events });
      this.on.events?.(events);
      if (events.some((e) => e.t === 'results')) {
        this.lobby.phase = 'results';
        this.pushLobby();
      }
    }
    if (t - this.lastSnap >= 1 / 31) {
      this.lastSnap = t;
      const snap: Snapshot = { time: D.time, order: D.order, riders: D.entries.map((e) => e.st), balls: D.world.balls, avalanches: D.world.avalanches };
      const buf = encodeSnapshot(snap);
      for (const g of this.guests.values()) if (g.st?.open) g.st.send(buf);
      this.on.snapshot?.(decodeSnapshot(buf)!);
    }
  }
  close() {
    this.peer?.destroy();
    this.peer = null;
    this.guests.clear();
    this.director = null;
  }
}

export class ClientLink implements Link {
  readonly isHost = false;
  readonly online = true;
  myId = '';
  lobby!: LobbyState;
  on: Partial<LinkEvents> = {};
  private offset = 0;
  private bestRtt = Infinity;
  private samples = 0;
  private silent = 0;
  private pulse = new Pulse();
  private lastPing = 0;
  private lastSnapT = -1e9;
  private dead = false;

  private constructor(private peer: Peer, private ev: DataConnection, private st: DataConnection) {}

  static async join(code: string, name: string, outfit: number): Promise<ClientLink> {
    const peer = await openPeer();
    const target = PREFIX + code;
    const ev = peer.connect(target, { label: 'ev', serialization: 'json', reliable: true });
    const st = peer.connect(target, { label: 'st', serialization: 'raw', reliable: false });
    const link = new ClientLink(peer, ev, st);
    return new Promise((ok, fail) => {
      let settled = false;
      const bad = (why: string) => {
        if (settled) return link.fail(why);
        settled = true;
        link.dead = true;
        clearTimeout(timer);
        peer.destroy();
        fail(new Error(why));
      };
      const timer = setTimeout(() => bad('Found the lobby but could not connect to the host. One of your networks may be blocking peer-to-peer traffic.'), 20000);
      peer.on('error', (e) => {
        if (e.type === 'peer-unavailable') bad(`No lobby with the code ${code}. Check it with your host.`);
        else if (!settled) bad('Could not connect to that lobby.');
      });
      ev.on('open', () => ev.send({ t: 'hello', name, outfit, version: COURSE_VERSION } satisfies ClientMsg));
      ev.on('close', () => bad('The host closed the lobby.'));
      ev.on('data', (d) => {
        const m = d as HostMsg;
        link.silent = 0;
        if (m.t === 'refused') bad(m.why);
        else if (m.t === 'welcome') link.myId = m.id;
        else if (m.t === 'lobby') {
          link.lobby = m.lobby;
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            ok(link);
          } else link.on.lobby?.(m.lobby);
        } else if (m.t === 'race') {
          link.lastSnapT = -1e9;
          link.on.race?.(m.setup);
        } else if (m.t === 'go') {
          link.resetClock();
          link.offset = -COUNTDOWN - now();
          link.ping();
          link.on.go?.();
        } else if (m.t === 'ev') link.on.events?.(m.events);
        else if (m.t === 'pong') link.pong(m.c, m.h);
      });
      st.on('data', (d) => {
        if (!(d instanceof ArrayBuffer)) return;
        link.silent = 0;
        const s = decodeSnapshot(d);
        if (!s || isStale(s.time, link.lastSnapT)) return;
        link.lastSnapT = s.time;
        link.on.snapshot?.(s);
      });
    });
  }
  private fail(why: string) {
    if (this.dead) return;
    this.dead = true;
    this.peer.destroy();
    this.on.closed?.(why);
  }
  private send(m: ClientMsg) {
    if (this.ev.open) this.ev.send(m);
  }
  private resetClock() {
    this.bestRtt = Infinity;
    this.samples = 0;
  }
  private ping() {
    this.lastPing = now();
    this.send({ t: 'ping', c: now() });
  }
  private pong(c: number, h: number) {
    const rtt = now() - c;
    // Trust the quickest round trip seen; let the estimate age so drift is corrected.
    this.bestRtt *= 1.05;
    const target = h + rtt / 2 - now();
    if (rtt < 0.5 && Math.abs(target - this.offset) > 0.75) this.offset = target; // the host's clock slipped
    else if (rtt <= this.bestRtt) {
      this.bestRtt = rtt;
      this.offset = this.samples++ < 3 ? target : this.offset + (target - this.offset) * 0.3;
    }
  }
  raceTime() {
    return now() + this.offset;
  }
  setProfile(name: string, outfit: number) {
    this.send({ t: 'profile', name, outfit });
  }
  loaded(_c: Course, raceId: number) {
    this.send({ t: 'loaded', raceId });
  }
  sendState(s: RiderState) {
    if (this.st.open) this.st.send(encodeState(s));
  }
  useItem(aim: number) {
    this.send({ t: 'use', aim });
  }
  update() {
    if (this.dead) return;
    const t = now();
    if (t - this.lastPing > (this.samples < 6 ? 0.25 : 1)) this.ping();
    this.silent += this.pulse.lap();
    if (this.silent > (this.lobby?.phase === 'loading' ? 45 : TIMEOUT)) this.fail('Lost the connection to the host.');
  }
  close() {
    this.dead = true;
    this.peer.destroy();
  }
}
