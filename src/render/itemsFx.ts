import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { SnapAvalanche, SnapBall } from '../net/protocol';
import type { Course } from '../sim/course';
import type { BallKind, Hazard, ItemId } from '../sim/items';
import { fbm } from '../core/math';
import { Bin, U, std } from './atmo';
import { boxMaterials } from './features';
import type { Particles } from './particles';

export const BALL_COLORS: Record<BallKind, [number, number, number]> = { green: [0.25, 0.95, 0.35], red: [1, 0.2, 0.16], blue: [0.2, 0.5, 1] };

function snowballGeometry(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(0.62, 40, 28);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = fbm(v.x * 3 + 3, v.y * 3 + v.z * 2.3, 4, 3);
    v.multiplyScalar(1 + n * 0.17);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}
function ballMaterial(kind: BallKind) {
  const [r, g, b] = BALL_COLORS[kind];
  return std({ roughness: 0.75 }, {
    key: 'ball', uniforms: { uTint: { value: new THREE.Color(r, g, b) } },
    vertexPars: 'varying vec3 vO;', vertexMain: 'vO = position;', fragPars: 'varying vec3 vO; uniform vec3 uTint;',
    color: `{ float n = texture2D(uNoise, vO.xy * 0.55 + vO.z * 0.4).g; float m = smoothstep(0.38, 0.62, n);
      diffuseColor.rgb = mix(uTint * 0.75, mix(uTint, vec3(1.0), 0.62), m); }`,
    normal: '{ vec2 w = texture2D(uDetail, vO.xy * 0.7 + vO.z * 0.5).rg * 2.0 - 1.0; normal = normalize(normal + vec3(w, 0.0) * 0.55); }',
    emissive: 'totalEmissiveRadiance += uTint * (0.35 + 1.3 * pow(1.0 - max(dot(normal, normalize(vViewPosition)), 0.0), 2.5));',
  });
}

interface BallView { mesh: THREE.Group; kind: BallKind; px: number; py: number; pz: number; dx: number; dz: number; seen: boolean; pts: { t: number; x: number; y: number; z: number }[] }

export class ItemsView {
  group = new THREE.Group();
  private balls = new Map<number, BallView>();
  private hazards = new Map<number, THREE.Object3D>();
  private ballGeo: THREE.BufferGeometry;
  private ballMat: Record<BallKind, THREE.Material>;
  private halo: Record<BallKind, THREE.SpriteMaterial>;
  private iceMat: THREE.Material;
  private fake: { shell: THREE.Material; mark: THREE.Material };
  private boxGeo: THREE.BufferGeometry;
  private planeGeo: THREE.BufferGeometry;

  constructor(readonly course: Course, private bin: Bin, private puffs: Particles, private billows: Particles) {
    this.ballGeo = bin.add(snowballGeometry());
    this.ballMat = { green: bin.add(ballMaterial('green')), red: bin.add(ballMaterial('red')), blue: bin.add(ballMaterial('blue')) };
    const tex = puffs.uniforms.uTex.value!;
    const h = (k: BallKind) => bin.add(new THREE.SpriteMaterial({ map: tex, color: new THREE.Color(...BALL_COLORS[k]).multiplyScalar(1.4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.8 }));
    this.halo = { green: h('green'), red: h('red'), blue: h('blue') };
    this.iceMat = bin.add(std({ transparent: true, roughness: 0.05, metalness: 0.1, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }, {
      key: 'icepatch', vertexPars: 'attribute vec2 loc; varying vec2 vL;', vertexMain: 'vL = loc;', fragPars: 'varying vec2 vL;',
      color: `{ float r = length(vL) + (texture2D(uNoise, vL * 0.35 + vAtmoPos.xz * 0.01).r - 0.5) * 0.7;
        float a = smoothstep(1.0, 0.86, r); float c = smoothstep(0.12, 0.0, texture2D(uNoise, vAtmoPos.xz * 0.09).b);
        diffuseColor = vec4(mix(vec3(0.08, 0.38, 0.62), vec3(0.85, 0.97, 1.0), max(c, smoothstep(0.7, 0.98, r))), a * 0.88); if (a < 0.02) discard; }`,
    }));
    this.fake = boxMaterials(bin, true);
    this.boxGeo = bin.add(new RoundedBoxGeometry(1.25, 1.25, 1.25, 3, 0.16));
    this.planeGeo = bin.add(new THREE.PlaneGeometry(0.95, 0.95));
  }

  addHazard(h: Hazard) {
    if (this.hazards.has(h.id)) return;
    let o: THREE.Object3D;
    if (h.kind === 'ice') {
      const n = 14;
      const R = 2.3;
      const pos: number[] = [];
      const loc: number[] = [];
      const idx: number[] = [];
      for (let j = 0; j <= n; j++)
        for (let i = 0; i <= n; i++) {
          const a = (i / n) * 2 - 1;
          const b = (j / n) * 2 - 1;
          pos.push(h.x + a * R, this.course.heightAt(h.x + a * R, h.z + b * R) + 0.04, h.z + b * R);
          loc.push(a, b);
          if (i < n && j < n) {
            const k = j * (n + 1) + i;
            idx.push(k, k + n + 1, k + 1, k + 1, k + n + 1, k + n + 2);
          }
        }
      const g = this.bin.add(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('loc', new THREE.Float32BufferAttribute(loc, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      o = new THREE.Mesh(g, this.iceMat);
      o.receiveShadow = true;
    } else {
      o = new THREE.Group();
      const a = new THREE.Mesh(this.boxGeo, this.fake.shell);
      const b = new THREE.Mesh(this.planeGeo, this.fake.mark);
      a.renderOrder = 21;
      b.renderOrder = 20;
      o.add(a, b);
      o.position.set(h.x, h.y + 1.25, h.z);
    }
    this.hazards.set(h.id, o);
    this.group.add(o);
  }
  removeHazard(id: number) {
    const o = this.hazards.get(id);
    if (!o) return;
    if (o.position.y !== 0) this.puffs.burst(o.position, 24, 7, 0.5, 0.7, null, 1, 0.5, 0.45);
    this.group.remove(o);
    this.hazards.delete(id);
  }
  pop(id: number, kind: BallKind, at: THREE.Vector3) {
    const [r, g, b] = BALL_COLORS[kind];
    const big = kind === 'blue';
    this.puffs.burst(at, big ? 130 : 46, big ? 17 : 9, big ? 1.5 : 0.7, big ? 1.4 : 0.9, null, 0.55 + r * 0.45, 0.55 + g * 0.45, 0.55 + b * 0.45);
    const v = this.balls.get(id);
    if (v) {
      this.group.remove(v.mesh);
      this.balls.delete(id);
    }
  }
  /** Snapshots arrive in bursts; positions are replayed slightly late for smooth motion. */
  snapshot(t: number, balls: SnapBall[]) {
    const live = new Set<number>();
    for (const b of balls) {
      live.add(b.id);
      let v = this.balls.get(b.id);
      if (!v) {
        const m = new THREE.Group();
        const s = new THREE.Mesh(this.ballGeo, this.ballMat[b.kind]);
        s.castShadow = true;
        if (b.kind === 'blue') s.scale.setScalar(1.35);
        const halo = new THREE.Sprite(this.halo[b.kind]);
        halo.scale.setScalar(b.kind === 'blue' ? 5 : 2.9);
        m.add(s, halo);
        this.group.add(m);
        v = { mesh: m, kind: b.kind, px: b.x, py: b.y, pz: b.z, dx: 0, dz: 0, seen: true, pts: [] };
        this.balls.set(b.id, v);
      }
      v.pts.push({ t, x: b.x, y: b.y, z: b.z });
      if (v.pts.length > 12) v.pts.shift();
    }
    for (const [id, v] of this.balls)
      if (!live.has(id)) {
        this.group.remove(v.mesh);
        this.balls.delete(id);
      }
  }
  /** Where each rolling snowball touches the snow, so it can press a track. */
  tracks(add: (id: number, x: number, z: number, vx: number, vz: number, on: boolean) => void) {
    for (const [id, v] of this.balls)
      if (v.kind !== 'blue' && v.dx * v.dx + v.dz * v.dz > 1e-6) add(id, v.px, v.pz, v.dx, v.dz, v.py - this.course.heightAt(v.px, v.pz) < 0.85);
  }
  update(time: number, dt: number, cam: THREE.PerspectiveCamera, avalanches: SnapAvalanche[]) {
    for (const v of this.balls.values()) {
      const a = v.pts;
      let i = a.length - 1;
      while (i > 0 && a[i - 1].t > time) i--;
      const q = a[i];
      const p = a[Math.max(0, i - 1)];
      const k = q.t > p.t ? Math.min(1.5, Math.max(0, (time - p.t) / (q.t - p.t))) : 1;
      const x = p.x + (q.x - p.x) * k;
      const y = p.y + (q.y - p.y) * k;
      const z = p.z + (q.z - p.z) * k;
      const dx = x - v.px;
      const dz = z - v.pz;
      const l = Math.hypot(dx, dz);
      v.mesh.position.set(x, y, z);
      if (l > 1e-4) v.mesh.children[0].rotateOnWorldAxis(new THREE.Vector3(dz / l, 0, -dx / l), l / 0.62);
      const [r, g, b] = BALL_COLORS[v.kind];
      const n = Math.min(6, Math.ceil(l * 2.4));
      for (let j = 0; j < n; j++) {
        const f = Math.random();
        this.puffs.emit(v.px + dx * f + (Math.random() - 0.5) * 0.4, v.py + (y - v.py) * f - (v.kind === 'blue' ? 0 : 0.35), v.pz + dz * f + (Math.random() - 0.5) * 0.4,
          dx / dt * 0.2 + (Math.random() - 0.5) * 2, Math.random() * 2.4, dz / dt * 0.2 + (Math.random() - 0.5) * 2, 0.45 + Math.random() * 0.4, 0.22, 0.85, 0.5, 2, 2, 0.5 + r * 0.5, 0.5 + g * 0.5, 0.5 + b * 0.5);
      }
      v.dx = dx;
      v.dz = dz;
      v.px = x;
      v.py = y;
      v.pz = z;
    }
    for (const o of this.hazards.values())
      if (o instanceof THREE.Group) {
        o.children[0].rotation.set(0.35 * Math.sin(time * 0.9), time * 1.1, 0.2);
        o.children[1].quaternion.copy(cam.quaternion);
      }
    for (const a of avalanches) this.billow(a, dt);
  }
  private billow(a: SnapAvalanche, dt: number) {
    const c = this.course;
    const fade = Math.min(1, a.age * 1.5, (a.life - a.age) * 1.2);
    if (fade <= 0) return;
    const n = Math.ceil(dt * 620 * fade);
    for (let i = 0; i < n; i++) {
      const back = Math.random() ** 1.6 * 24;
      const d = a.d - back + 2;
      const w = c.halfWidth(d) + 13;
      const u = (Math.random() * 2 - 1) * w;
      const x = c.centerX(d) + u;
      const y = c.terrainAt(x, -d);
      const s = 2.2 + Math.random() * 4.2;
      const v = a.speed * (0.75 + Math.random() * 0.45);
      const g = 0.86 + Math.random() * 0.16;
      this.billows.emit(x, y + Math.random() * (2 + back * 0.35), -d, (Math.random() - 0.5) * 9 + Math.sin(c.heading(d)) * v, 2 + Math.random() * 9 - v * 0.3, -v, 0.8 + Math.random() * 1.1, s * 0.5, s * 1.5, 0.85 * fade, 3, 0.9, g, g, g);
    }
  }
}

// --- icons --------------------------------------------------------------------
/** Renders each item's 3D model once so the HUD icons match what appears on the snow. */
export function renderIcons(gl: THREE.WebGLRenderer, env: THREE.Texture | null): Record<ItemId, string> {
  const bin = new Bin();
  const size = 192;
  const rt = new THREE.WebGLRenderTarget(size, size, { samples: 4, colorSpace: THREE.SRGBColorSpace });
  const out = {} as Record<ItemId, string>;
  const cam = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
  const saved = { t: U.uFogDensity.value, w: U.uWhiteout.value, sun: U.uSunDir.value.clone() };
  U.uFogDensity.value = 0;
  U.uWhiteout.value = 0;
  const M = (c: number, o: THREE.MeshStandardMaterialParameters = {}) => bin.add(new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, ...o }));
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => {
    const q = new THREE.Mesh(bin.add(g), m);
    q.position.set(x, y, z);
    return q;
  };
  const mug = () => {
    const g = new THREE.Group();
    const red = M(0xd4372a, { roughness: 0.3 });
    g.add(mesh(new THREE.CylinderGeometry(0.42, 0.36, 0.78, 40, 1, true), Object.assign(red, { side: THREE.DoubleSide })), mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.04, 40), red, 0, -0.38));
    g.add(mesh(new THREE.TorusGeometry(0.21, 0.06, 14, 30, Math.PI * 1.25).rotateZ(-Math.PI * 0.62), red, 0.45, 0));
    g.add(mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.05, 40), M(0x4b2412, { roughness: 0.35 }), 0, 0.29));
    for (const [x, z, r] of [[-0.14, 0.08, 0.3], [0.12, 0.12, 1.2], [0.02, -0.14, 2.1]]) {
      const m = mesh(new RoundedBoxGeometry(0.2, 0.16, 0.2, 3, 0.05), M(0xfff6ec, { roughness: 0.8 }), x, 0.37, z);
      m.rotation.set(0.2, r, 0.15);
      g.add(m);
    }
    const band = mesh(new THREE.CylinderGeometry(0.405, 0.385, 0.2, 40, 1, true), M(0xfaf3e6, { roughness: 0.5 }));
    g.add(band);
    return g;
  };
  const build: Record<Exclude<ItemId, 'none'>, () => THREE.Object3D> = {
    green: () => mesh(snowballGeometry(), bin.add(ballMaterial('green'))),
    red: () => mesh(snowballGeometry(), bin.add(ballMaterial('red'))),
    blue: () => mesh(snowballGeometry(), bin.add(ballMaterial('blue'))),
    cocoa: mug,
    cocoa3: () => {
      const g = new THREE.Group();
      [[-0.42, -0.18, 0], [0.42, -0.18, 0.1], [0, 0.36, -0.3]].forEach(([x, y, z]) => {
        const m = mug();
        m.position.set(x, y, z);
        m.scale.setScalar(0.72);
        g.add(m);
      });
      return g;
    },
    shield: () => {
      const g = new THREE.Group();
      const s = new THREE.Shape();
      s.moveTo(0, 0.72);
      s.bezierCurveTo(0.2, 0.6, 0.42, 0.54, 0.6, 0.54);
      s.bezierCurveTo(0.62, 0.0, 0.45, -0.45, 0, -0.75);
      s.bezierCurveTo(-0.45, -0.45, -0.62, 0.0, -0.6, 0.54);
      s.bezierCurveTo(-0.42, 0.54, -0.2, 0.6, 0, 0.72);
      const ex = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: true, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 4 }).translate(0, 0, -0.06);
      g.add(mesh(ex, M(0x4fb4ee, { roughness: 0.1, metalness: 0.25, emissive: 0x0b4c86, emissiveIntensity: 0.8 })));
      const flake = [0, 1, 2].map((i) => new THREE.BoxGeometry(0.075, 0.72, 0.06).rotateZ((i * Math.PI) / 3));
      g.add(mesh(mergeGeometries(flake), M(0xffffff, { emissive: 0xffffff, emissiveIntensity: 0.5 }), 0, 0.02, 0.17));
      return g;
    },
    ice: () => {
      const g = new THREE.Group();
      const a = new THREE.CylinderGeometry(0.78, 0.86, 0.13, 9).scale(1, 1, 0.72);
      g.add(mesh(a, M(0x59c2f0, { roughness: 0.06, metalness: 0.2, emissive: 0x0a4a78, emissiveIntensity: 0.6 })));
      for (const [x, z, h] of [[-0.35, -0.12, 0.5], [0.12, -0.24, 0.75], [0.42, 0.02, 0.42]]) g.add(mesh(new THREE.ConeGeometry(0.15, h, 5), M(0xbdeaff, { roughness: 0.08, flatShading: true, emissive: 0x2a86bd, emissiveIntensity: 0.4 }), x, h / 2, z));
      g.rotation.x = 0.35;
      return g;
    },
    fake: () => {
      const g = new THREE.Group();
      const m = boxMaterials(bin, true);
      const a = mesh(new RoundedBoxGeometry(1, 1, 1, 3, 0.13), M(0xe0402e, { transparent: true, opacity: 0.55, roughness: 0.1, emissive: 0x7a1408, emissiveIntensity: 0.7 }));
      a.rotation.set(0.4, 0.7, 0);
      const b = mesh(new THREE.PlaneGeometry(0.85, 0.85), m.mark, 0, 0, 0.75);
      g.add(a, b);
      return g;
    },
    blizzard: () => {
      const g = new THREE.Group();
      const cl = M(0x8fa3bb, { roughness: 0.95 });
      for (const [x, y, r] of [[-0.4, 0.22, 0.3], [0, 0.36, 0.42], [0.42, 0.24, 0.32], [0.1, 0.14, 0.32], [-0.18, 0.12, 0.28]]) g.add(mesh(new THREE.SphereGeometry(r, 24, 18), cl, x, y));
      const arm = [0, 1, 2].map((i) => new THREE.CylinderGeometry(0.022, 0.022, 0.3, 6).rotateZ((i * Math.PI) / 3));
      const f = mergeGeometries(arm);
      const w = M(0xffffff, { emissive: 0xcfeaff, emissiveIntensity: 0.7 });
      for (const [x, y] of [[-0.42, -0.34], [0.02, -0.5], [0.42, -0.3]]) g.add(mesh(f.clone(), w, x, y, 0.2));
      return g;
    },
    avalanche: () => {
      const g = new THREE.Group();
      const rock = mesh(new THREE.ConeGeometry(0.95, 1.35, 5), M(0x55606e, { roughness: 0.9, flatShading: true }), 0.18, 0.06, -0.35);
      g.add(rock);
      const w = M(0xf4f9ff, { roughness: 0.9 });
      for (let i = 0; i < 15; i++) {
        const t = i / 14;
        g.add(mesh(new THREE.SphereGeometry(0.17 + 0.2 * t, 18, 14), w, 0.3 - t * 0.75 + 0.22 * Math.sin(i * 2.4), 0.55 - t * 1.05 + 0.1 * Math.cos(i * 1.7), 0.05 + t * 0.35));
      }
      return g;
    },
    yeti: () => {
      const g = new THREE.Group();
      const furM = M(0xf2f7ff, { roughness: 1 });
      const fg = new THREE.SphereGeometry(0.72, 70, 50);
      const p = fg.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        v.multiplyScalar(1 + 0.16 * Math.max(0, fbm(v.x * 9, v.y * 7 + v.z * 9, 3, 2) + 0.25));
        p.setXYZ(i, v.x, v.y, v.z);
      }
      fg.computeVertexNormals();
      g.add(mesh(fg, furM));
      g.add(mesh(new THREE.SphereGeometry(0.5, 32, 24).scale(1, 1.02, 0.6), M(0x4a7fae, { roughness: 0.7 }), 0, -0.04, 0.47));
      for (const s of [-1, 1]) {
        g.add(mesh(new THREE.SphereGeometry(0.115, 20, 16), M(0xffffff, { roughness: 0.2 }), s * 0.19, 0.12, 0.72), mesh(new THREE.SphereGeometry(0.055, 14, 12), M(0x101418), s * 0.17, 0.1, 0.81));
        const horn = mesh(new THREE.ConeGeometry(0.13, 0.42, 14), M(0x9a7d56, { roughness: 0.6 }), s * 0.5, 0.66, 0);
        horn.rotation.z = -s * 0.6;
        g.add(horn);
        const brow = mesh(new RoundedBoxGeometry(0.28, 0.09, 0.16, 2, 0.04), furM, s * 0.2, 0.27, 0.74);
        brow.rotation.z = s * -0.25;
        g.add(brow, mesh(new THREE.ConeGeometry(0.045, 0.13, 8).rotateX(Math.PI), M(0xffffff), s * 0.11, -0.25, 0.77));
      }
      g.add(mesh(new RoundedBoxGeometry(0.36, 0.09, 0.05, 2, 0.02), M(0x1a0d14), 0, -0.2, 0.74));
      return g;
    },
  };
  const px = new Uint8Array(size * size * 4);
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d')!;
  const prev = gl.getRenderTarget();
  const prevTone = gl.toneMapping;
  const clear = gl.getClearColor(new THREE.Color());
  const ca = gl.getClearAlpha();
  gl.toneMapping = THREE.NoToneMapping;
  gl.setClearColor(0, 0);
  U.uSunDir.value.set(0.4, 0.7, 0.6).normalize();
  for (const [id, fn] of Object.entries(build)) {
    const s = new THREE.Scene();
    s.environment = env;
    s.environmentIntensity = 0.55;
    const key = new THREE.DirectionalLight(0xfff4e4, 2.6);
    key.position.set(2, 4, 4);
    const rim = new THREE.DirectionalLight(0x9fd0ff, 1.8);
    rim.position.set(-4, 2, -3);
    const o = fn();
    s.add(o, key, rim, new THREE.HemisphereLight(0xdcebff, 0x8a92a0, 1.1));
    const b = new THREE.Box3().setFromObject(o);
    const c = b.getCenter(new THREE.Vector3());
    const r = b.getSize(new THREE.Vector3()).length() * 0.5;
    cam.position.set(c.x + r * 0.7, c.y + r * 1.15, c.z + r * 3.75);
    cam.lookAt(c);
    gl.setRenderTarget(rt);
    gl.clear();
    gl.render(s, cam);
    gl.readRenderTargetPixels(rt, 0, 0, size, size, px);
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) img.data.set(px.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
    ctx.putImageData(img, 0, 0);
    out[id as ItemId] = cv.toDataURL();
  }
  gl.setRenderTarget(prev);
  gl.toneMapping = prevTone;
  gl.setClearColor(clear, ca);
  U.uFogDensity.value = saved.t;
  U.uWhiteout.value = saved.w;
  U.uSunDir.value.copy(saved.sun);
  rt.dispose();
  bin.dispose();
  out.none = '';
  return out;
}
