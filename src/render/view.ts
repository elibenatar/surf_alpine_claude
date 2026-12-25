import * as THREE from 'three';
import type { SnapAvalanche } from '../net/protocol';
import type { Course } from '../sim/course';
import { startSpot, type RosterEntry } from '../sim/director';
import type { ItemId } from '../sim/items';
import { Mode } from '../sim/rider';
import { F, type RiderState } from '../sim/state';
import { clamp, clamp01, damp, lerp, smoothstep } from '../core/math';
import { Bin, U } from './atmo';
import { ItemBoxes, Props, buildRails, buildRamps } from './features';
import { ItemsView, renderIcons } from './itemsFx';
import { Forest, buildRocks } from './nature';
import { Particles, Snowfall } from './particles';
import { Post, QUALITY, type Quality } from './post';
import { OUTFITS, RiderModel, warmRiders } from './riderModel';
import { Sky } from './sky';
import { SunMap, Terrain, makeMaterials } from './terrain';
import { makeNoiseTextures } from './textures';
import { BALL_TRACKS, Trails } from './trails';

const breathe = () => new Promise<void>((r) => setTimeout(r, 0));
const SHADOW_HALF = 78;

interface World {
  course: Course;
  bin: Bin;
  root: THREE.Group;
  terrain: Terrain;
  forest: Forest;
  props: Props;
  boxes: ItemBoxes;
  items: ItemsView;
  trails: Trails;
  sun: SunMap;
  puffs: Particles;
  billows: Particles;
  snow: Snowfall;
  riders: Map<number, RiderModel>;
}
export interface FrameInput {
  dt: number;
  time: number; // race clock
  renderTime: number; // slightly behind, for interpolated objects
  me: number; // slot the camera follows
  states: RiderState[];
  avalanches: SnapAvalanche[];
  blizzard: number; // 0..1
  lookBack: boolean;
  orbit: boolean; // finish camera
}

export class View {
  gl: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(62, 1, 0.25, 17000);
  sky = new Sky();
  world: World | null = null;
  icons: Record<ItemId, string> | null = null;
  quality: Quality = 'high';
  autoScale = true;
  private post: Post | null = null;
  private sunLight = new THREE.DirectionalLight(0xffffff, 1);
  private noise: ReturnType<typeof makeNoiseTextures>;
  private scale = 1;
  private slow = 0;
  private fast = 0;
  private shake = 0;
  private flash = 0;
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camVel = new THREE.Vector3();
  private camReady = false;
  private dirS = new THREE.Vector3(0, 0, -1);
  private pull = 0;
  private roll = 0;
  private emitAcc = new Map<number, number>();
  private clock = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false, depth: false });
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFShadowMap;
    this.gl.toneMapping = THREE.NoToneMapping;
    this.gl.info.autoReset = false;
    this.noise = makeNoiseTextures();
    U.uNoise.value = this.noise.noise;
    U.uDetail.value = this.noise.detail;
    this.scene.add(this.sky.mesh, this.sunLight, this.sunLight.target);
    this.sunLight.castShadow = true;
    const c = this.sunLight.shadow.camera;
    c.left = c.bottom = -SHADOW_HALF;
    c.right = c.top = SHADOW_HALF;
    c.near = 1;
    c.far = 420;
    U.uShadowFar.value = SHADOW_HALF;
    addEventListener('resize', () => this.resize());
  }

  setQuality(q: Quality) {
    this.quality = q;
    const s = QUALITY[q];
    this.sunLight.shadow.mapSize.set(s.shadow, s.shadow);
    this.sunLight.shadow.map?.dispose();
    this.sunLight.shadow.map = null;
    this.sunLight.shadow.normalBias = 0.035 + 20 / s.shadow;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.radius = s.shadow > 2000 ? 2.2 : 1.4;
    this.post?.dispose();
    this.post = new Post(this.gl, this.scene, this.camera, q, this.noise.noise);
    if (this.world) this.post.look(this.world.course.biome.look);
    this.scale = 1;
    this.resize();
  }
  resize() {
    const w = Math.max(2, innerWidth);
    const h = Math.max(2, innerHeight);
    this.gl.setPixelRatio(Math.min(devicePixelRatio, QUALITY[this.quality].scale) * this.scale);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post?.setSize(w, h);
  }
  /** Trades resolution for frame rate when a machine cannot keep up. */
  private adapt(dt: number) {
    if (!this.autoScale || document.hidden || dt > 0.4) return;
    this.slow = dt > 1 / 48 ? this.slow + dt : Math.max(0, this.slow - dt * 1.5);
    this.fast = dt < 1 / 57 ? this.fast + dt : 0;
    if (this.slow > 1.6 && this.scale > 0.55) {
      this.scale = Math.max(0.55, this.scale - 0.12);
      this.slow = 0;
      this.resize();
    } else if (this.fast > 14 && this.scale < 1) {
      this.scale = Math.min(1, this.scale + 0.08);
      this.fast = 0;
      this.resize();
    }
  }

  async load(course: Course, roster: RosterEntry[], progress: (p: number, what: string) => void) {
    this.unload();
    const q = QUALITY[this.quality];
    const look = course.biome.look;
    const bin = new Bin();
    const root = new THREE.Group();
    this.sky.apply(look);
    progress(0.35, 'Lighting the sky');
    await breathe();
    this.scene.environment = this.sky.environment(this.gl);
    this.scene.add(this.sky.mesh);
    this.scene.environmentIntensity = look.ambient;
    this.sunLight.color.set(look.sunColor);
    this.sunLight.intensity = look.sunPower;
    this.icons ??= renderIcons(this.gl, this.scene.environment);
    this.gl.toneMappingExposure = look.exposure;
    this.post?.look(look);

    progress(0.45, 'Grooming the piste');
    await breathe();
    const trails = bin.add(new Trails(8 + BALL_TRACKS, q.trail));
    const sun = new SunMap(course);
    const mats = makeMaterials(course, trails.uniforms, bin);
    const terrain = new Terrain(course, mats.near, mats.far, sun, bin);
    root.add(terrain.group);
    progress(0.65, 'Planting trees');
    await breathe();
    const forest = new Forest(course, sun, this.gl, bin, q.trees);
    root.add(forest.group, buildRocks(course, mats.boulder, sun, bin));
    progress(0.78, 'Setting rails');
    await breathe();
    root.add(buildRamps(course, mats.near, sun, bin), buildRails(course, bin));
    const props = new Props(course, mats.boulder, sun, bin);
    const boxes = new ItemBoxes(course, bin);
    const puffs = new Particles(5000, bin);
    const billows = new Particles(1800, bin);
    const snow = new Snowfall(q.flakes, bin);
    const night = look.stars > 0.5;
    const amb = new THREE.Color(look.zenith).lerp(new THREE.Color(look.horizon), 0.6).multiplyScalar(night ? 2.4 : 0.62);
    amb.lerp(new THREE.Color(1, 1, 1).multiplyScalar((amb.r + amb.g + amb.b) / 3), 0.45);
    puffs.uniforms.uAmb.value.copy(amb);
    billows.uniforms.uAmb.value.copy(amb);
    snow.uniforms.uEmber.value = look.embers;
    snow.uniforms.uLight.value.copy(amb).multiplyScalar(1.5).addScalar(night ? 0.12 : 0.15);
    if (look.embers) snow.uniforms.uWind.value.set(1.2, 1.1, 0.6);
    const items = new ItemsView(course, bin, puffs, billows);
    root.add(props.group, boxes.group, items.group, puffs.mesh, billows.mesh, snow.points);
    progress(0.86, 'Waxing boards');
    await breathe();
    warmRiders();
    const riders = new Map<number, RiderModel>();
    for (const r of roster) {
      const m = new RiderModel(OUTFITS[r.outfit % OUTFITS.length]);
      riders.set(r.slot, m);
      root.add(m.root);
      const p = startSpot(r.slot);
      const w = course.toWorld(p.d, p.u);
      m.root.position.set(w.x, course.heightAt(w.x, w.z), w.z);
    }
    this.scene.add(root);
    this.world = { course, bin, root, terrain, forest, props, boxes, items, trails, sun, puffs, billows, snow, riders };
    this.camReady = false;
    progress(0.92, 'Compiling shaders');
    await breathe();
    this.camera.position.set(course.centerX(0), course.heightAt(course.centerX(0), 8) + 3, 12);
    this.camera.lookAt(course.centerX(60), course.heightAt(course.centerX(60), -60), -60);
    this.camera.updateMatrixWorld();
    forest.update(this.camera, true);
    await this.gl.compileAsync(this.scene, this.camera).catch(() => undefined);
    progress(1, 'Ready');
  }
  unload() {
    if (!this.world) return;
    this.scene.remove(this.world.root);
    for (const r of this.world.riders.values()) r.dispose();
    this.world.bin.dispose();
    this.world = null;
  }

  // --- event feedback -------------------------------------------------------
  kick(v: number) {
    this.shake = Math.min(1.4, this.shake + v);
  }
  flashScreen(v: number, color = 0xffffff) {
    this.flash = Math.max(this.flash, v);
    this.post?.lens.get<THREE.Color>('uFlashColor').set(color);
  }
  splash(s: RiderState, power: number) {
    const w = this.world;
    if (!w) return;
    const p = new THREE.Vector3(s.x, s.y + 0.1, s.z);
    w.puffs.burst(p, Math.round(16 + power * 60), 3 + power * 7, 0.55 + power * 0.7, 0.8 + power * 0.5, new THREE.Vector3(s.vx * 0.45, 0, s.vz * 0.45));
  }

  private riderFx(w: World, s: RiderState, dt: number, near: number) {
    const c = w.course;
    const h = c.heightAt(s.x, s.z);
    const contact = s.mode === Mode.Ride && s.y - h < 0.4;
    const speed = Math.hypot(s.vx, s.vz);
    const nose = Math.atan2(-(2 * (s.qx * s.qz + s.qw * s.qy)), 1 - 2 * (s.qx * s.qx + s.qy * s.qy));
    const dir = Math.atan2(s.vx, -s.vz);
    const slide = Math.abs(Math.sin(dir - nose));
    w.trails.add(s.slot, s.x, s.z, s.vx, s.vz, 0.2 + 0.32 * slide + (s.mode === Mode.Crash ? 0.5 : 0) + (s.flags & F.Yeti ? 0.5 : 0), (contact || (s.mode === Mode.Crash && s.y - h < 0.3)) && speed > 1);
    if (near > 150) return;
    const u = s.x - c.centerX(-s.z);
    const powder = clamp01((1 - c.groom[Math.round(clamp(-s.z + 60, 0, c.rows - 1))]) * 0.7 + (Math.abs(u) > c.halfWidth(-s.z) ? 0.5 : 0));
    let rate = 0;
    if (contact) rate = (Math.abs(s.edge) * 0.9 + slide * 1.6 + powder * 0.55 + 0.05) * clamp01((speed - 4) / 22);
    else if (s.mode === Mode.Crash) rate = 1.6 * clamp01(speed / 12);
    const LOD = near > 60 ? 0.35 : 1;
    let acc = (this.emitAcc.get(s.slot) ?? 0) + rate * 230 * dt * LOD;
    if (acc > 60) acc = 60;
    const side = Math.sign(s.edge) || 1;
    const rx = Math.cos(dir);
    const rz = Math.sin(dir);
    while (acc >= 1) {
      acc--;
      // Snow leaves from under the loaded edge, thrown to the outside of the turn.
      const along = (Math.random() - 0.7) * 1.3;
      const f = Math.random();
      const out = -side * (1.5 + 5.5 * Math.random()) * (0.25 + Math.abs(s.edge) + slide * 0.8);
      const px = s.x + Math.sin(dir) * along - s.vx * dt * f + rx * side * 0.12;
      const pz = s.z - Math.cos(dir) * along - s.vz * dt * f + rz * side * 0.12;
      const big = Math.random() < 0.3 + powder * 0.35;
      w.puffs.emit(px, h + 0.06, pz, s.vx * (0.38 + 0.3 * Math.random()) + rx * out, s.vy * 0.4 + 0.8 + Math.random() * (1.4 + 3.4 * Math.abs(s.edge) + 2 * slide) , s.vz * (0.38 + 0.3 * Math.random()) + rz * out,
        big ? 0.55 + Math.random() * 0.6 : 0.3 + Math.random() * 0.35, big ? 0.16 : 0.04, big ? 0.75 + powder * 0.6 : 0.13, big ? 0.34 : 0.95, big ? 3.2 : 8, big ? 2.4 : 1.1);
    }
    this.emitAcc.set(s.slot, acc);
    if ((s.flags & (F.Boosting | F.Cocoa | F.Yeti)) !== 0 && Math.random() < dt * 70) {
      const warm = (s.flags & F.Cocoa) !== 0;
      w.puffs.emit(s.x, s.y + 0.25 + Math.random() * 0.5, s.z, s.vx * 0.55, 1 + Math.random() * 1.5, s.vz * 0.55, 0.4 + Math.random() * 0.3, 0.12, 0.9, 0.5, -1, 1.5, warm ? 1.25 : 0.8, warm ? 0.85 : 0.98, warm ? 0.6 : 1.3);
    }
    if (s.mode === Mode.Grind && Math.random() < dt * 90) w.puffs.emit(s.x, s.y + 0.02, s.z, s.vx * 0.6 + (Math.random() - 0.5) * 3, 1 + Math.random() * 2, s.vz * 0.6 + (Math.random() - 0.5) * 3, 0.25, 0.03, 0.05, 1, 9, 0.5, 3.2, 2.2, 1.1);
  }

  frame(f: FrameInput) {
    const w = this.world;
    if (!w || !this.post) return;
    const dt = Math.min(f.dt, 0.1);
    this.clock += dt;
    U.uTime.value = this.clock;
    this.adapt(f.dt);
    const look = w.course.biome.look;
    const q = new THREE.Quaternion();
    let mine: RiderState | null = null;
    for (const s of f.states) {
      const m = w.riders.get(s.slot);
      if (!m) continue;
      if (s.slot === f.me) mine = s;
      m.update(s, dt);
      m.root.position.set(s.x, s.y, s.z);
      q.set(s.qx, s.qy, s.qz, s.qw);
      m.root.quaternion.copy(q);
      // Anyone between the lens and your rider would fill the screen.
      m.root.visible = s.slot === f.me || this.camera.position.distanceToSquared(m.root.position) > 10;
      if (s.mode === Mode.Crash) {
        // Tumble about the shoulder rather than the board.
        const pivot = new THREE.Vector3(0, 0.75, 0);
        const spin = new THREE.Quaternion().setFromEuler(new THREE.Euler(-s.crashSpin * 1.1, s.crashSpin * 0.45, s.crashSpin * 0.7));
        m.root.quaternion.multiply(spin);
        m.root.position.add(new THREE.Vector3(0, 0.55, 0)).sub(pivot.applyQuaternion(m.root.quaternion).multiplyScalar(0.8));
      } else if (s.flags & F.Slip) m.root.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.sin(this.clock * 7) * 0.9));
      m.setSun(w.sun.at(s.x, s.z));
      this.riderFx(w, s, dt, Math.hypot(s.x - this.camera.position.x, s.z - this.camera.position.z));
    }
    if (mine) this.chase(w, mine, dt, f);
    const cam = this.camera;

    U.uWhiteout.value = damp(U.uWhiteout.value, f.blizzard, 3, dt);
    const su = w.snow.uniforms;
    su.uAmount.value = Math.max(look.snowfall * 0.5, look.embers * 0.05, U.uWhiteout.value);
    su.uStorm.value = U.uWhiteout.value;
    w.snow.update(dt, this.camVel);

    w.terrain.update(cam.position, QUALITY[this.quality].trees);
    w.forest.update(cam);
    w.props.update(this.clock, cam.position);
    w.boxes.update(this.clock, dt, cam);
    w.items.update(f.renderTime, dt, cam, f.avalanches);
    w.items.tracks((id, x, z, vx, vz, on) => w.trails.add(8 + (id % BALL_TRACKS), x, z, vx, vz, 0.42, on));
    w.puffs.update(dt);
    w.billows.update(dt);
    // Avalanches shake the ground as they close in.
    if (mine) for (const a of f.avalanches) this.shake = Math.max(this.shake, 0.55 * smoothstep(90, 5, Math.abs(-mine.z - a.d)));

    // Shadow frustum rides ahead of the camera, snapped to texels to stop crawling.
    const fw = cam.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
    const focus = new THREE.Vector3(cam.position.x, mine?.y ?? cam.position.y, cam.position.z).addScaledVector(fw, SHADOW_HALF * 0.62);
    const lb = new THREE.Matrix4().lookAt(new THREE.Vector3(), U.uSunDir.value.clone().negate(), new THREE.Vector3(0, 1, 0));
    const inv = lb.clone().invert();
    const texel = (SHADOW_HALF * 2) / this.sunLight.shadow.mapSize.x;
    focus.applyMatrix4(inv);
    focus.x = Math.round(focus.x / texel) * texel;
    focus.y = Math.round(focus.y / texel) * texel;
    focus.applyMatrix4(lb);
    this.sunLight.target.position.copy(focus);
    this.sunLight.position.copy(focus).addScaledVector(U.uSunDir.value, 210);
    this.sunLight.target.updateMatrixWorld();
    U.uFocus.value.copy(focus);

    if (mine) w.trails.render(this.gl, new THREE.Vector3(mine.x, 0, mine.z));
    this.lens(mine, dt, f);
    this.gl.info.reset();
    this.post.composer.render(dt);
  }

  private lens(s: RiderState | null, dt: number, f: FrameInput) {
    const L = this.post!.lens;
    const speed = s ? Math.hypot(s.vx, s.vy, s.vz) : 0;
    const boost = s && s.flags & (F.Boosting | F.Yeti | F.Surf) ? 1 : 0;
    const prev = L.get<number>('uBlur');
    L.set('uBlur', damp(prev, f.orbit ? 0 : 0.03 * smoothstep(26, 58, speed) + 0.04 * boost, 5, dt));
    L.set('uFrost', damp(L.get<number>('uFrost'), f.blizzard * 0.8, 2.5, dt));
    this.flash = Math.max(0, this.flash - dt * 2.4);
    L.set('uFlash', this.flash * 0.7);
    const p = this.camera.position.clone().addScaledVector(U.uSunDir.value, 5000).project(this.camera);
    const front = this.camera.getWorldDirection(new THREE.Vector3()).dot(U.uSunDir.value) > 0.05;
    const inside = front ? smoothstep(1.35, 0.9, Math.max(Math.abs(p.x), Math.abs(p.y))) : 0;
    const vis = this.world ? this.world.sun.at(this.camera.position.x, this.camera.position.z) : 1;
    L.get<THREE.Vector3>('uSunScreen').set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5, inside * vis * (this.world!.course.biome.look.stars > 0.5 ? 0.4 : 1) * (1 - U.uWhiteout.value) * (1 - 0.7 * this.world!.course.biome.look.clouds ** 4));
  }

  private chase(w: World, s: RiderState, dt: number, f: FrameInput) {
    const c = w.course;
    const pos = new THREE.Vector3(s.x, s.y, s.z);
    const v = new THREE.Vector3(s.vx, s.vy, s.vz);
    const speed = v.length();
    const air = s.mode === Mode.Air;
    if (speed > 2) {
      const d = v.clone().normalize();
      // Follow the hill's pitch in the air rather than staring at the ground on the way down.
      const slope = (c.heightAt(s.x + d.x * 14, s.z + d.z * 14) - c.heightAt(s.x, s.z)) / 14;
      d.y = lerp(d.y, slope, air ? 0.75 : 0.5);
      d.normalize();
      const k = 1 - Math.exp(-(air ? 2.2 : 4.6) * dt);
      this.dirS.lerp(d, k).normalize();
    }
    const boost = s.flags & (F.Boosting | F.Yeti | F.Surf) ? 1 : 0;
    this.pull = damp(this.pull, (air && s.flags & F.BigAir ? 1 : 0) + boost * 0.35 + (s.flags & F.Yeti ? 0.8 : 0), 2.4, dt);
    const back = 4.7 + this.pull * 1.7 + smoothstep(10, 55, speed) * 0.7;
    const up = 2.05 + this.pull * 0.75;
    const flat = new THREE.Vector3(this.dirS.x, this.dirS.y * 0.8, this.dirS.z).normalize();
    let want: THREE.Vector3;
    let look: THREE.Vector3;
    if (f.orbit) {
      const a = this.clock * 0.35;
      want = pos.clone().add(new THREE.Vector3(Math.sin(a) * 6.5, 2.3, Math.cos(a) * 6.5));
      look = pos.clone().add(new THREE.Vector3(0, 0.95, 0));
    } else if (f.lookBack) {
      want = pos.clone().addScaledVector(flat, back).add(new THREE.Vector3(0, up, 0));
      look = pos.clone().addScaledVector(flat, -8).add(new THREE.Vector3(0, 1.4, 0));
    } else {
      want = pos.clone().addScaledVector(flat, -back).add(new THREE.Vector3(0, up, 0));
      look = pos.clone().addScaledVector(flat, 9).add(new THREE.Vector3(0, 0.9, 0));
    }
    const floor = Math.max(c.heightAt(want.x, want.z), c.terrainAt(want.x, want.z + 1.5)) + (f.orbit ? 0.8 : 1.15);
    if (want.y < floor) want.y = floor;
    const prev = this.camPos.clone();
    if (!this.camReady || this.camPos.distanceToSquared(want) > 1600) {
      this.camPos.copy(want);
      this.camLook.copy(look);
      this.camReady = true;
      prev.copy(want);
    } else {
      // Move with the rider, then ease out the difference, so speed never opens a gap.
      this.camPos.addScaledVector(v, f.orbit ? 0 : dt);
      this.camLook.addScaledVector(v, f.orbit ? 0 : dt);
      const r = f.orbit ? 3 : 9;
      this.camPos.x = damp(this.camPos.x, want.x, r, dt);
      this.camPos.z = damp(this.camPos.z, want.z, r, dt);
      this.camPos.y = damp(this.camPos.y, want.y, r * 0.75, dt);
      this.camLook.lerp(look, 1 - Math.exp(-r * 1.2 * dt));
      this.camPos.y = Math.max(this.camPos.y, c.heightAt(this.camPos.x, this.camPos.z) + 0.6);
    }
    if (dt > 0) this.camVel.lerp(this.camPos.clone().sub(prev).divideScalar(dt), 0.3);
    const cam = this.camera;
    this.shake = Math.max(0, this.shake - dt * 2.4);
    const rumble = this.shake + 0.03 * smoothstep(30, 60, speed) * (air ? 0 : 1);
    const t = this.clock * 31;
    cam.position.copy(this.camPos).add(new THREE.Vector3(Math.sin(t * 1.3), Math.cos(t * 1.7), Math.sin(t * 0.9)).multiplyScalar(rumble * 0.1));
    cam.up.set(0, 1, 0);
    cam.lookAt(this.camLook);
    this.roll = damp(this.roll, f.orbit || f.lookBack ? 0 : -s.edge * 0.075 * smoothstep(6, 26, speed), 5, dt);
    cam.rotateZ(this.roll + Math.sin(t * 1.1) * rumble * 0.012);
    const fov = f.orbit ? 48 : 60 + 17 * smoothstep(8, 58, speed) + boost * 7;
    cam.fov = damp(cam.fov, fov, 4, dt);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }
}
