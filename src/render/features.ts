import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { COURSE_LENGTH, type Course, type Prop } from '../sim/course';
import { railPoint } from '../sim/rider';
import { clamp01, fbm } from '../core/math';
import { Bin, U, patch, std } from './atmo';
import { canvasTexture } from './textures';
import type { SunMap } from './terrain';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function buildRamps(course: Course, snow: THREE.Material, sun: SunMap, bin: Bin): THREE.Group {
  const group = new THREE.Group();
  const paint = bin.add(std({ color: 0x1e6fe0, roughness: 0.85 }, { key: 'paint' }));
  const paint2 = bin.add(std({ color: 0xe8480c, roughness: 0.85 }, { key: 'paint' }));
  for (const q of course.ramps) {
    const nA = 14;
    const nB = 8;
    const pos: number[] = [];
    const aux: number[] = [];
    const aux2: number[] = [];
    const idx: number[] = [];
    const rx = -q.fz;
    const rz = q.fx;
    const put = (a: number, b: number, h: number, groom: number) => {
      const x = q.x + q.fx * a + rx * b;
      const z = q.z + q.fz * a + rz * b;
      pos.push(x, course.terrainAt(x, z) + h, z);
      aux.push(groom, 0, b, -1);
      aux2.push(0, 1, 0, sun.at(x, z));
    };
    const flare = q.size === 'lead' ? 0.25 : 0.6;
    // Rows run up the ramp; the outer two columns form a packed-snow skirt.
    for (let i = 0; i <= nA; i++) {
      const t = i / nA;
      const a = q.len * t;
      const h = q.height * t * t;
      put(a, -q.width / 2 - h * flare - 0.12, -0.3, 0);
      for (let j = 0; j <= nB; j++) put(a, (j / nB - 0.5) * q.width, h + 0.01, 0.8);
      put(a, q.width / 2 + h * flare + 0.12, -0.3, 0);
    }
    const w = nB + 3;
    // Back face drops away under the lip.
    put(q.len + q.height * 0.16, -q.width / 2 - q.height * flare * 0.8, -0.4, 0);
    for (let j = 0; j <= nB; j++) put(q.len + q.height * 0.16, (j / nB - 0.5) * q.width, -0.4, 0);
    put(q.len + q.height * 0.16, q.width / 2 + q.height * flare * 0.8, -0.4, 0);
    for (let i = 0; i <= nA; i++)
      for (let j = 0; j < w - 1; j++) {
        const a = i * w + j;
        idx.push(a, a + 1, a + w, a + 1, a + w + 1, a + w);
      }
    const g0 = new THREE.BufferGeometry();
    g0.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g0.setAttribute('aux', new THREE.Float32BufferAttribute(aux, 4));
    g0.setAttribute('aux2', new THREE.Float32BufferAttribute(aux2, 4));
    g0.setIndex(idx);
    g0.computeVertexNormals();
    const g = bin.add(g0);
    const m = new THREE.Mesh(g, snow);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
    // Sprayed dye lines mark the lip and edges, as real parks do.
    const strips: THREE.BufferGeometry[] = [];
    const strip = (pts: [number, number][], half: number, across: boolean) => {
      const p: number[] = [];
      const ii: number[] = [];
      pts.forEach(([a, b], k) => {
        for (const s of [-1, 1]) {
          const aa = a + (across ? s * half : 0);
          const bb = b + (across ? 0 : s * half);
          const x = q.x + q.fx * aa + rx * bb;
          const z = q.z + q.fz * aa + rz * bb;
          const t = Math.min(1, Math.max(0, aa / q.len));
          p.push(x, course.terrainAt(x, z) + q.height * t * t + 0.035, z);
        }
        if (k) ii.push(k * 2 - 2, k * 2 - 1, k * 2, k * 2 - 1, k * 2 + 1, k * 2);
      });
      const s = new THREE.BufferGeometry();
      s.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      s.setIndex(ii);
      s.computeVertexNormals();
      strips.push(s);
    };
    const W = q.width / 2 - 0.18;
    strip(Array.from({ length: 9 }, (_, i) => [q.len - 0.22, -W + (2 * W * i) / 8] as [number, number]), 0.13, true);
    for (const s of [-1, 1]) strip(Array.from({ length: 12 }, (_, i) => [q.len * (0.25 + (0.73 * i) / 11), s * W] as [number, number]), 0.09, false);
    const mat = q.size === 'l' ? paint2 : paint;
    mat.side = THREE.DoubleSide;
    const pm = new THREE.Mesh(bin.add(mergeGeometries(strips)), mat);
    pm.receiveShadow = true;
    group.add(pm);
  }
  return group;
}

/** Lit arrows on the snow leading to each rail, and a marker over its start that reads from far up the hill. */
function railGuides(course: Course, bin: Bin): THREE.Mesh {
  const pos: number[] = [];
  const phase: number[] = [];
  const idx: number[] = [];
  const p = new THREE.Vector3();
  const vert = (x: number, y: number, z: number, f: number) => {
    pos.push(x, y, z);
    phase.push(f);
    return pos.length / 3 - 1;
  };
  for (const r of course.rails) {
    railPoint(r, r.d0, p);
    const q = railPoint(r, r.d0 + 5, new THREE.Vector3());
    const fx = q.x - p.x;
    const fz = q.z - p.z;
    const l = Math.hypot(fx, fz);
    const f = [fx / l, fz / l];
    const s = [-f[1], f[0]];
    // Chevrons, draped over the snow. Each is two arms of a few quads.
    for (let k = 0; k < 4; k++) {
      const back = 10.5 + (3 - k) * 2.6;
      for (const side of [-1, 1]) {
        let prev: number[] | null = null;
        for (let j = 0; j <= 4; j++) {
          const out = (j / 4) * 1.15 * side;
          const row = [0, 0.75].map((along) => {
            const a = -back - Math.abs(out) * 0.8 + along;
            const x = p.x + f[0] * a + s[0] * out;
            const z = p.z + f[1] * a + s[1] * out;
            return vert(x, course.heightAt(x, z) + 0.09, z, k * 0.25);
          });
          if (prev) idx.push(prev[0], row[0], prev[1], row[0], row[1], prev[1]);
          prev = row;
        }
      }
    }
    // Downward-pointing marker above the start.
    const top = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([a, b]) => vert(p.x + a * 0.42, p.y + 3.5, p.z + b * 0.42, 2));
    const tip = vert(p.x, p.y + 2.6, p.z, 2);
    const cap = vert(p.x, p.y + 3.7, p.z, 2);
    for (let i = 0; i < 4; i++) idx.push(top[i], top[(i + 1) % 4], tip, top[(i + 1) % 4], top[i], cap);
  }
  const g = bin.add(new THREE.BufferGeometry());
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('phase', new THREE.Float32BufferAttribute(phase, 1));
  g.setIndex(idx);
  const m = bin.add(patch(new THREE.MeshBasicMaterial({ color: course.biome.look.stars > 0.5 ? new THREE.Color(0.05, 1.15, 1.5) : new THREE.Color(0, 0.13, 1), transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3 }), {
    key: 'railguide', vertexPars: 'attribute float phase; varying float vF;', vertexTransform: 'if (phase > 1.5) transformed.y += 0.22 * sin(uTime * 3.2);', vertexMain: 'vF = phase;',
    fragPars: 'varying float vF;',
    // The chevrons light in turn, running towards the rail.
    color: `{ float near = distance(vAtmoPos, cameraPosition);
      float run = fract(uTime * 1.5 - vF);
      diffuseColor.a = vF > 1.5 ? 0.9 * smoothstep(5.0, 11.0, near) : (0.42 + 0.53 * smoothstep(0.55, 1.0, 1.0 - run)) * smoothstep(1.5, 5.0, near);
      diffuseColor.a *= smoothstep(230.0, 150.0, near); }`,
  }));
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 15;
  return mesh;
}

export function buildRails(course: Course, bin: Bin): THREE.Group {
  const group = new THREE.Group();
  const steel = bin.add(std({ color: 0xc9ced6, metalness: 0.95, roughness: 0.27, envMapIntensity: 1.3 }, { key: 'steel' }));
  const paints = [0xe03a2e, 0x1f7ae0, 0xf2b01e, 0x20a36b].map((c) => bin.add(std({ color: c, metalness: 0.3, roughness: 0.4 }, { key: 'railpaint' })));
  const top = bin.add(std({ color: 0xf1f3f6, roughness: 0.3, metalness: 0.05 }, { key: 'railtop' }));
  const legs = bin.add(std({ color: 0x3a3f47, metalness: 0.8, roughness: 0.5 }, { key: 'steel' }));
  const bark = bin.add(std({ color: 0x5a4434, roughness: 0.95 }, {
    key: 'log', fragPars: 'varying vec3 vWN;', vertexPars: 'varying vec3 vWN;', vertexMain: 'vWN = normalize(mat3(modelMatrix) * normal);',
    color: `diffuseColor.rgb *= 0.45 + 1.1 * texture2D(uNoise, vec2(vAtmoPos.x * 0.9 + vAtmoPos.y, vAtmoPos.z * 0.09)).g;
      float sn = smoothstep(0.62, 0.8, vWN.y + (texture2D(uNoise, vAtmoPos.xz * 0.4).r - 0.5) * 0.9);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 1.0), sn * 0.8);`,
  }));
  for (const r of course.rails) {
    const n = r.pts.length / 3;
    const at = (i: number) => V(r.pts[i * 3], r.pts[i * 3 + 1], r.pts[i * 3 + 2]);
    const pts = Array.from({ length: n }, (_, i) => at(i));
    const add = (g: THREE.BufferGeometry, m: THREE.Material) => {
      const mesh = new THREE.Mesh(bin.add(g), m);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    };
    const tube = (offset: number, radius: number, m: THREE.Material, seg = 10, wobble = 0) => {
      const path = new THREE.CatmullRomCurve3(pts.map((p, i) => V(p.x + (wobble ? Math.sin(i * 1.7) * wobble : 0), p.y - offset, p.z)), false, 'centripetal');
      add(new THREE.TubeGeometry(path, n * 3, radius, seg), m);
      const caps = [0, 1].map((e) => {
        const c = new THREE.CircleGeometry(radius, seg);
        const t = path.getTangentAt(e).multiplyScalar(e ? 1 : -1);
        c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), t));
        const p = path.getPointAt(e);
        c.translate(p.x, p.y, p.z);
        return c;
      });
      add(mergeGeometries(caps), m);
    };
    const paintM = paints[r.id % paints.length];
    if (r.kind === 'rail') {
      tube(0.05, 0.05, steel);
      tube(0.34, 0.032, paintM, 8);
    } else if (r.kind === 'tube') {
      tube(0.36, 0.36, paintM, 20);
    } else if (r.kind === 'log') {
      tube(0.34, 0.34, bark, 14, 0.06);
    } else {
      // Box: a flat sheet over a painted plywood frame.
      const pos: number[] = [];
      const idx: number[] = [];
      const sidePos: number[] = [];
      const sideIdx: number[] = [];
      for (let i = 0; i < n; i++) {
        const t = at(Math.min(n - 1, i + 1)).sub(at(Math.max(0, i - 1))).setY(0).normalize();
        const s = V(-t.z, 0, t.x).multiplyScalar(0.48);
        const p = pts[i];
        pos.push(p.x - s.x, p.y, p.z - s.z, p.x + s.x, p.y, p.z + s.z);
        sidePos.push(p.x - s.x, p.y - 0.01, p.z - s.z, p.x - s.x, p.y - 0.45, p.z - s.z, p.x + s.x, p.y - 0.01, p.z + s.z, p.x + s.x, p.y - 0.45, p.z + s.z);
        if (i) {
          const a = i * 2 - 2;
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          const b = i * 4 - 4;
          sideIdx.push(b, b + 4, b + 1, b + 1, b + 4, b + 5, b + 2, b + 3, b + 6, b + 3, b + 7, b + 6);
        }
      }
      const e = (n - 1) * 4;
      sideIdx.push(0, 1, 2, 1, 3, 2, e, e + 2, e + 1, e + 1, e + 2, e + 3);
      for (const [p, i, m] of [[pos, idx, top], [sidePos, sideIdx, paintM]] as const) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
        g.setIndex(i as number[]);
        g.computeVertexNormals();
        (m as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
        add(g, m);
      }
    }
    // Posts.
    const posts: THREE.BufferGeometry[] = [];
    const under = r.kind === 'box' ? 0.4 : r.kind === 'rail' ? 0.05 : 0.5;
    for (let s = 1; s < r.length - 0.5; s += r.kind === 'log' ? 5.5 : 3.6) {
      let i = 0;
      while (i < n - 2 && r.cum[i + 1] < s) i++;
      const p = at(i).lerp(at(i + 1), (s - r.cum[i]) / (r.cum[i + 1] - r.cum[i]));
      const gy = course.terrainAt(p.x, p.z) - 0.3;
      const hgt = p.y - under - gy;
      if (hgt < 0.1) continue;
      const g = r.kind === 'log' ? new THREE.CylinderGeometry(0.16, 0.19, hgt + 0.2, 8) : new THREE.CylinderGeometry(0.035, 0.035, hgt, 6);
      g.translate(p.x, gy + hgt / 2, p.z);
      posts.push(g);
    }
    if (posts.length) add(mergeGeometries(posts), r.kind === 'log' ? bark : legs);
  }
  group.add(railGuides(course, bin));
  return group;
}

/** Frosted cubes with a glowing question mark; the shader does iridescence cheaply. */
export function boxMaterials(bin: Bin, fake: boolean) {
  const shell = bin.add(new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uTime: U.uTime, uSunDir: U.uSunDir, uFake: { value: fake ? 1 : 0 } },
    vertexShader: `varying vec3 vN, vP; varying float vId;
      void main(){ mat4 m = modelMatrix;
      #ifdef USE_INSTANCING
        m = modelMatrix * instanceMatrix;
      #endif
      vec4 w = m * vec4(position, 1.0); vP = w.xyz; vN = mat3(m) * normal; vId = m[3].x; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `varying vec3 vN, vP; varying float vId; uniform float uTime, uFake; uniform vec3 uSunDir;
      void main(){ vec3 n = normalize(vN); vec3 v = normalize(cameraPosition - vP); float nv = abs(dot(n, v));
      float close = smoothstep(2.0, 6.0, distance(cameraPosition, vP)); float f = pow(1.0 - nv, 2.6); float hue = f * 1.6 + vP.y * 0.35 + uTime * 0.35 + vId;
      vec3 c = 0.55 + 0.45 * cos(6.283 * (hue + vec3(0.0, 0.33, 0.67)));
      c = mix(c, vec3(1.0, 0.25, 0.2) * (0.6 + 0.4 * c.g), uFake * 0.55);
      float spec = pow(max(dot(reflect(-uSunDir, n), v), 0.0), 50.0);
      gl_FragColor = vec4(c * (0.5 + 1.8 * f) + spec * 3.0, (0.16 + 0.62 * f + spec) * close); }`,
  }));
  const qt = bin.add(canvasTexture(256, 256, (g) => {
    g.font = '900 230px "Sofia Sans Extra Condensed Variable", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (fake) {
      g.translate(256, 256);
      g.rotate(Math.PI);
    }
    g.lineWidth = 16;
    g.strokeStyle = 'rgba(20,40,80,0.9)';
    g.strokeText('?', 128, 140);
    g.fillStyle = '#fff';
    g.fillText('?', 128, 140);
  }));
  const mark = bin.add(patch(new THREE.MeshBasicMaterial({ map: qt, transparent: true, depthWrite: false, side: THREE.DoubleSide, color: new THREE.Color(1.7, 1.75, 1.9) }), { key: 'mark' }));
  return { shell, mark };
}

export class ItemBoxes {
  group = new THREE.Group();
  private shell: THREE.InstancedMesh;
  private mark: THREE.InstancedMesh;
  gone: Float32Array;
  private o = new THREE.Object3D();
  constructor(readonly course: Course, bin: Bin) {
    const n = course.boxes.length;
    this.gone = new Float32Array(n);
    const m = boxMaterials(bin, false);
    this.shell = new THREE.InstancedMesh(bin.add(new RoundedBoxGeometry(1.25, 1.25, 1.25, 3, 0.16)), m.shell, n);
    this.mark = new THREE.InstancedMesh(bin.add(new THREE.PlaneGeometry(0.95, 0.95)), m.mark, n);
    for (const x of [this.shell, this.mark]) {
      x.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      x.frustumCulled = false;
      this.group.add(x);
    }
    this.shell.renderOrder = 21;
    this.mark.renderOrder = 20;
  }
  update(t: number, dt: number, cam: THREE.PerspectiveCamera) {
    let k = 0;
    for (const b of this.course.boxes) {
      const back = this.gone[b.id];
      if (back > 0) this.gone[b.id] = Math.max(0, back - dt);
      const dz = cam.position.z - b.z;
      if (dz < -15 || dz > 420 || back > 0.35) continue;
      const s = back > 0 ? 1 - back / 0.35 : 1;
      const o = this.o;
      o.position.set(b.x, b.y + 0.12 * Math.sin(t * 2.2 + b.id), b.z);
      o.scale.setScalar(s);
      o.rotation.set(0.35 * Math.sin(t * 0.9 + b.id), t * 1.1 + b.id, 0.3 * Math.cos(t * 0.8 + b.id));
      o.updateMatrix();
      this.shell.setMatrixAt(k, o.matrix);
      o.quaternion.copy(cam.quaternion);
      o.updateMatrix();
      if (dz < 6) o.scale.setScalar(s * clamp01((dz - 2.5) / 3.5));
      o.updateMatrix();
      this.mark.setMatrixAt(k++, o.matrix);
    }
    this.shell.count = this.mark.count = k;
    this.shell.instanceMatrix.needsUpdate = this.mark.instanceMatrix.needsUpdate = true;
  }
}

function banner(text: string, bg: string, w = 1024, h = 160) {
  return canvasTexture(w, h, (g) => {
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.13)';
    for (let i = -2; i < 14; i++) {
      g.beginPath();
      g.moveTo(i * 100, h);
      g.lineTo(i * 100 + 60, 0);
      g.lineTo(i * 100 + 90, 0);
      g.lineTo(i * 100 + 30, h);
      g.fill();
    }
    g.font = `italic 900 ${h * 0.82}px "Sofia Sans Extra Condensed Variable", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#fff';
    g.fillText(text, w / 2, h * 0.55);
  });
}
/** Aluminium truss arch with a printed banner on both faces. */
function gantry(text: string, color: string, half: number, height: number, bin: Bin): THREE.Group {
  const g = new THREE.Group();
  const metal = bin.add(std({ color: 0xb9bec6, metalness: 0.9, roughness: 0.35 }, { key: 'steel' }));
  const bars: THREE.BufferGeometry[] = [];
  const bar = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const d = b.clone().sub(a);
    const c = new THREE.CylinderGeometry(r, r, d.length(), 6);
    c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d.clone().normalize()));
    const m = a.clone().add(b).multiplyScalar(0.5);
    c.translate(m.x, m.y, m.z);
    bars.push(c);
  };
  const s = 0.32;
  const truss = (a: THREE.Vector3, b: THREE.Vector3, n1: THREE.Vector3, n2: THREE.Vector3) => {
    const off = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([p, q]) => n1.clone().multiplyScalar(p * s).addScaledVector(n2, q * s));
    for (const o of off) bar(a.clone().add(o), b.clone().add(o), 0.045);
    const n = Math.round(a.distanceTo(b) / 0.9);
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 4; k++) {
        const p = a.clone().lerp(b, i / n).add(off[k]);
        bar(p, a.clone().lerp(b, (i + 1) / n).add(off[(k + 1) % 4]), 0.02);
      }
  };
  const Z = V(0, 0, 1);
  truss(V(-half, -3, 0), V(-half, height, 0), V(1, 0, 0), Z);
  truss(V(half, -3, 0), V(half, height, 0), V(1, 0, 0), Z);
  truss(V(-half - s, height, 0), V(half + s, height, 0), V(0, 1, 0), Z);
  const tm = new THREE.Mesh(bin.add(mergeGeometries(bars)), metal);
  tm.castShadow = true;
  g.add(tm);
  const tex = bin.add(banner(text, color));
  const cloth = bin.add(std({ map: tex, roughness: 0.7, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.12 }, { key: 'cloth' }));
  for (const f of [1, -1]) {
    const p = new THREE.Mesh(bin.add(new THREE.PlaneGeometry(half * 1.7, half * 0.265)), cloth);
    p.position.set(0, height - 0.1, f * (s + 0.1));
    if (f < 0) p.rotation.y = Math.PI;
    p.castShadow = true;
    g.add(p);
  }
  return g;
}

export class Props {
  group = new THREE.Group();
  private chairs: THREE.InstancedMesh | null = null;
  private cable: THREE.CatmullRomCurve3 | null = null;
  private cableLen = 0;

  constructor(course: Course, boulder: THREE.Material, sun: SunMap, bin: Bin) {
    const of = (k: Prop['kind']) => course.props.filter((p) => p.kind === k);
    const inst = (g: THREE.BufferGeometry, m: THREE.Material, list: Prop[], fn: (p: Prop, o: THREE.Object3D) => void, shadow = true) => {
      const im = new THREE.InstancedMesh(bin.add(g), m, list.length);
      const o = new THREE.Object3D();
      list.forEach((p, i) => {
        o.position.set(p.x, p.y, p.z);
        o.rotation.set(0, p.rot, 0);
        o.scale.setScalar(1);
        fn(p, o);
        o.updateMatrix();
        im.setMatrixAt(i, o.matrix);
      });
      im.castShadow = im.receiveShadow = shadow;
      im.computeBoundingSphere();
      im.frustumCulled = false;
      bin.add(im);
      this.group.add(im);
      return im;
    };
    // Piste poles: orange on the rider's left, blue on the right.
    const markers = of('marker');
    const night = course.biome.look.stars > 0.5;
    for (const [side, color] of [[-1, 0xff5a14], [1, 0x1a66ff]] as const) {
      const pole = new THREE.CylinderGeometry(0.035, 0.035, 1.9, 6);
      pole.translate(0, 0.85, 0);
      const disc = new THREE.CylinderGeometry(0.17, 0.17, 0.03, 16);
      disc.rotateX(Math.PI / 2);
      disc.translate(0, 1.8, 0);
      const m = bin.add(std({ color, roughness: 0.5, emissive: color, emissiveIntensity: night ? 1.4 : 0.18 }, { key: 'pole' }));
      inst(mergeGeometries([pole, disc]), m, markers.filter((p) => p.side === side), () => {});
    }
    const start = gantry('SURF ALPINE', '#12356b', 11.5, 6.6, bin);
    place(start, course, 12);
    const finish = gantry('FINISH', '#c8281e', 15, 7.8, bin);
    place(finish, course, COURSE_LENGTH);
    this.group.add(start, finish);
    this.finishLine(course, bin);
    this.buildFlags(course, bin);

    if (of('torii').length) {
      const red = bin.add(std({ color: 0xb8301c, roughness: 0.62 }, { key: 'torii', color: 'diffuseColor.rgb *= 0.75 + 0.5 * texture2D(uNoise, vec2(vAtmoPos.x + vAtmoPos.z, vAtmoPos.y * 0.2) * 0.5).g;' }));
      const cap = bin.add(std({ color: 0xf3f6fb, roughness: 0.9 }, { key: 'snowcap' }));
      const dark = bin.add(std({ color: 0x1c1a1a, roughness: 0.7 }, { key: 'torii2' }));
      for (const p of of('torii')) {
        const g = new THREE.Group();
        const h = Math.min(13, 5.5 + p.span * 0.32);
        const parts: THREE.BufferGeometry[] = [];
        for (const s of [-1, 1]) {
          const c = new THREE.CylinderGeometry(0.42, 0.52, h + 6, 18);
          const x = p.x + Math.cos(p.rot) * s * p.span;
          const z = p.z - Math.sin(p.rot) * s * p.span;
          const gy = course.terrainAt(x, z) - p.y;
          c.translate(s * p.span, h / 2 - 3, 0);
          parts.push(c);
          const foot = new THREE.Mesh(bin.add(new THREE.CylinderGeometry(0.62, 0.7, 1.2, 18)), dark);
          foot.position.set(s * p.span, gy + 0.3, 0);
          g.add(foot);
        }
        const beam = (w: number, y: number, hh: number, dd: number, curve: number) => {
          const b = new THREE.BoxGeometry(w, hh, dd, 24, 1, 1);
          const q = b.attributes.position;
          for (let i = 0; i < q.count; i++) q.setY(i, q.getY(i) + y + curve * (q.getX(i) / (w / 2)) ** 2);
          return b;
        };
        const W = p.span * 2;
        parts.push(beam(W + 1.5, h * 0.78, 0.62, 0.5, 0));
        parts.push(beam(W + 4.4, h, 0.7, 0.8, 0.8));
        parts.push(new THREE.BoxGeometry(0.6, h * 0.2, 0.4).translate(0, h * 0.89, 0));
        g.add(new THREE.Mesh(bin.add(mergeGeometries(parts.map((q) => q.toNonIndexed()))), red));
        g.add(new THREE.Mesh(bin.add(beam(W + 5, h + 0.45, 0.28, 1.1, 0.86)), dark), new THREE.Mesh(bin.add(beam(W + 4.9, h + 0.7, 0.26, 1.15, 0.86)), cap));
        g.position.set(p.x, p.y, p.z);
        g.rotation.y = p.rot;
        g.traverse((o) => ((o.castShadow = o.receiveShadow = true)));
        this.group.add(g);
      }
    }
    if (of('lamp').length) {
      const metal = bin.add(std({ color: 0x5a6069, metalness: 0.7, roughness: 0.45 }, { key: 'steel' }));
      const parts = [new THREE.CylinderGeometry(0.07, 0.13, 9, 8).translate(0, 4, 0), new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6).rotateZ(Math.PI / 2 - 0.12).translate(1, 8.45, 0)];
      const flip = (p: Prop, o: THREE.Object3D) => (o.rotation.y = p.rot + (p.side > 0 ? Math.PI : 0));
      inst(mergeGeometries(parts), metal, of('lamp'), flip);
      const glow = bin.add(patch(new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 7.2, 4.8) }), { key: 'glow' }));
      inst(new THREE.BoxGeometry(0.75, 0.1, 0.4).rotateZ(-0.35).translate(2.1, 8.5, 0), glow, of('lamp'), flip, false);
    }
    if (of('lantern').length) {
      const stone = bin.add(std({ color: 0x8b8a86, roughness: 0.95 }, { key: 'stone', color: 'diffuseColor.rgb *= 0.7 + 0.6 * texture2D(uNoise, vAtmoPos.xy * 0.6).g;' }));
      const cap = bin.add(std({ color: 0xf6f8fc, roughness: 0.9 }, { key: 'snowcap' }));
      const warm = bin.add(patch(new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 2.5, 0.8) }), { key: 'glow' }));
      const post = [new THREE.CylinderGeometry(0.42, 0.5, 0.5, 6).translate(0, 0.1, 0), new THREE.CylinderGeometry(0.17, 0.22, 1.1, 8).translate(0, 0.85, 0), new THREE.CylinderGeometry(0.46, 0.26, 0.2, 6).translate(0, 1.45, 0), new THREE.ConeGeometry(0.72, 0.42, 6).translate(0, 2.2, 0)];
      inst(mergeGeometries(post), stone, of('lantern'), () => {});
      inst(new THREE.CylinderGeometry(0.24, 0.24, 0.46, 6).translate(0, 1.77, 0), warm, of('lantern'), () => {}, false);
      inst(new THREE.SphereGeometry(0.62, 12, 6, 0, 6.3, 0, 1.4).scale(1, 0.42, 1).translate(0, 2.2, 0), cap, of('lantern'), () => {});
    }
    for (const p of of('arch')) this.arch(p, course, boulder, sun, bin);
    if (of('lift').length > 2) this.lift(of('lift'), bin, inst);
  }

  private finishLine(course: Course, bin: Bin) {
    const tex = bin.add(canvasTexture(1024, 64, (g) => {
      for (let i = 0; i < 64; i++) for (let j = 0; j < 4; j++) {
        g.fillStyle = (i + j) % 2 ? '#101418' : '#f4f6fa';
        g.fillRect(i * 16, j * 16, 16, 16);
      }
    }));
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= 28; i++)
      for (const k of [0, 1]) {
        const u = (i / 28 - 0.5) * 29;
        const d = COURSE_LENGTH + k * 1.8;
        const x = course.centerX(d) + u;
        pos.push(x, course.terrainAt(x, -d) + 0.04, -d);
        uv.push(i / 28, k);
        if (i && k) {
          const a = i * 2 - 2;
          idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
    const g = bin.add(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, bin.add(std({ map: tex, roughness: 0.85, side: THREE.DoubleSide }, { key: 'finishline' })));
    m.receiveShadow = true;
    this.group.add(m);
  }

  private buildFlags(course: Course, bin: Bin) {
    // Feather banners lining the start and the finish straight.
    const spots: { d: number; s: number }[] = [];
    for (let d = 2; d < 60; d += 14) for (const s of [-1, 1]) spots.push({ d, s });
    for (let d = COURSE_LENGTH - 70; d < COURSE_LENGTH + 50; d += 10) for (const s of [-1, 1]) spots.push({ d, s });
    const cloth = new THREE.PlaneGeometry(0.95, 3.6, 6, 12);
    const p = cloth.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i) / 3.6 + 0.5;
      p.setX(i, (p.getX(i) + 0.475) * (1 - Math.max(0, y - 0.72) ** 2 * 9));
      p.setY(i, y * 3.6 + 0.9);
    }
    cloth.computeVertexNormals();
    const tex = bin.add(canvasTexture(128, 512, (g) => {
      const q = g.createLinearGradient(0, 0, 0, 512);
      q.addColorStop(0, '#ff5a1f');
      q.addColorStop(1, '#c3172b');
      g.fillStyle = q;
      g.fillRect(0, 0, 128, 512);
      g.translate(64, 270);
      g.rotate(-Math.PI / 2);
      g.font = 'italic 900 104px "Sofia Sans Extra Condensed Variable", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#fff';
      g.fillText('SURF ALPINE', 0, 6);
    }));
    const m = bin.add(std({ map: tex, side: THREE.DoubleSide, roughness: 0.75 }, {
      key: 'flag', vertexTransform: 'transformed.z += sin(uTime * 5.0 + position.y * 2.0 + position.x * 3.0) * 0.14 * position.x * 1.4;',
    }));
    const pole = bin.add(std({ color: 0x20242a, roughness: 0.5 }, { key: 'pole2' }));
    const im = new THREE.InstancedMesh(bin.add(cloth), m, spots.length);
    const pm = new THREE.InstancedMesh(bin.add(new THREE.CylinderGeometry(0.025, 0.035, 4.8, 6).translate(0, 2.2, 0)), pole, spots.length);
    const o = new THREE.Object3D();
    spots.forEach((s, i) => {
      const x = course.centerX(s.d) + s.s * (course.halfWidth(s.d) * 0.86);
      o.position.set(x, course.terrainAt(x, -s.d), -s.d);
      o.rotation.set(0, 0.35, 0);
      o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
      pm.setMatrixAt(i, o.matrix);
    });
    for (const q of [im, pm]) {
      q.castShadow = true;
      q.frustumCulled = false;
      bin.add(q);
      this.group.add(q);
    }
  }

  /** Natural arch of rock or ice spanning the run. */
  private arch(p: Prop, course: Course, mat: THREE.Material, sun: SunMap, bin: Bin) {
    const g = new THREE.TorusGeometry(1, 0.24, 22, 72, Math.PI * 1.16);
    g.rotateZ(-Math.PI * 0.08);
    const q = g.attributes.position;
    const v = V(0, 0, 0);
    const seed = Math.round(p.z);
    for (let i = 0; i < q.count; i++) {
      v.fromBufferAttribute(q, i);
      const a = Math.atan2(v.y, v.x);
      const ring = V(Math.cos(a), Math.sin(a), 0);
      const off = v.clone().sub(ring);
      const thick = 0.75 + 0.75 * Math.abs(Math.cos(a)) + 0.5 * fbm(Math.cos(a) * 3 + seed, off.y * 6 + off.z * 5, 12, 3);
      off.multiplyScalar(thick);
      off.z *= 1.5;
      v.copy(ring).add(off);
      const n = 1 + 0.16 * fbm(v.x * 4 + seed, v.y * 4 + v.z * 5, 19, 4);
      q.setXYZ(i, v.x * p.span * n, v.y * (9 + p.span * 0.42) * p.s * n, v.z * p.span * 0.85);
    }
    g.computeVertexNormals();
    g.setAttribute('iSun', new THREE.InstancedBufferAttribute(new Float32Array([sun.at(p.x, p.z) * 0.5 + 0.5]), 1));
    const im = new THREE.InstancedMesh(bin.add(g), mat, 1);
    const o = new THREE.Object3D();
    o.position.set(p.x, course.terrainAt(p.x, p.z) - 1.2, p.z);
    o.rotation.y = p.rot;
    o.updateMatrix();
    im.setMatrixAt(0, o.matrix);
    im.computeBoundingSphere();
    im.castShadow = im.receiveShadow = true;
    bin.add(im);
    this.group.add(im);
  }

  private lift(list: Prop[], bin: Bin, inst: (g: THREE.BufferGeometry, m: THREE.Material, l: Prop[], f: (p: Prop, o: THREE.Object3D) => void) => THREE.InstancedMesh) {
    const H = 13;
    const metal = bin.add(std({ color: 0x7d858f, metalness: 0.6, roughness: 0.5 }, { key: 'steel' }));
    const tower = mergeGeometries([
      new THREE.CylinderGeometry(0.28, 0.46, H + 4, 12).translate(0, H / 2 - 2, 0),
      new THREE.BoxGeometry(5.6, 0.32, 0.4).translate(0, H, 0),
      new THREE.BoxGeometry(0.22, 0.3, 3).translate(-2.6, H - 0.25, 0),
      new THREE.BoxGeometry(0.22, 0.3, 3).translate(2.6, H - 0.25, 0),
    ]);
    inst(tower, metal, list, () => {});
    const line = (off: number) => {
      const pts: THREE.Vector3[] = [];
      list.forEach((p, i) => {
        const a = V(p.x + off, p.y + H - 0.4, p.z);
        if (i) {
          const b = pts[pts.length - 1];
          const n = 6;
          for (let k = 1; k < n; k++) {
            const t = k / n;
            const m = b.clone().lerp(a, t);
            m.y -= 4 * t * (1 - t) * 1.8;
            pts.push(m);
          }
        }
        pts.push(a);
      });
      return new THREE.CatmullRomCurve3(pts);
    };
    const wire = bin.add(std({ color: 0x23272c, metalness: 0.6, roughness: 0.5 }, { key: 'steel' }));
    const curves = [line(-2.6), line(2.6)];
    for (const c of curves) this.group.add(new THREE.Mesh(bin.add(new THREE.TubeGeometry(c, list.length * 10, 0.05, 5)), wire));
    this.cable = curves[0];
    this.cableLen = curves[0].getLength();
    const chair = mergeGeometries([
      new THREE.CylinderGeometry(0.035, 0.035, 3, 6).translate(0, -1.5, 0),
      new THREE.BoxGeometry(2.3, 0.1, 0.62).translate(0, -3.0, 0.1),
      new THREE.BoxGeometry(2.3, 0.65, 0.08).translate(0, -2.65, 0.42),
      new THREE.CylinderGeometry(0.03, 0.03, 2.3, 6).rotateZ(Math.PI / 2).translate(0, -2.45, -0.35),
    ]);
    const cm = bin.add(std({ color: 0x263444, roughness: 0.55, metalness: 0.3 }, { key: 'chair' }));
    const n = Math.floor(this.cableLen / 24);
    this.chairs = new THREE.InstancedMesh(bin.add(chair), cm, n);
    this.chairs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chairs.frustumCulled = false;
    this.chairs.castShadow = true;
    bin.add(this.chairs);
    this.group.add(this.chairs);
  }

  private o = new THREE.Object3D();
  private frame = 0;
  update(t: number, cam: THREE.Vector3) {
    if (!this.chairs || !this.cable || this.frame++ % 2) return;
    let k = 0;
    const n = this.chairs.instanceMatrix.count;
    for (let i = 0; i < n; i++) {
      const s = (((i * 24 - t * 2.4) % this.cableLen) + this.cableLen) % this.cableLen;
      const z = this.cable.points[0].z - (s / this.cableLen) * COURSE_LENGTH;
      if (Math.abs(cam.z - z) > 520) continue;
      const p = this.cable.getPointAt(s / this.cableLen);
      this.o.position.copy(p);
      this.o.rotation.set(0, 0, Math.sin(t * 0.8 + i) * 0.03);
      this.o.updateMatrix();
      this.chairs.setMatrixAt(k++, this.o.matrix);
    }
    this.chairs.count = k;
    this.chairs.instanceMatrix.needsUpdate = true;
  }
}
function place(g: THREE.Group, course: Course, d: number) {
  const x = course.centerX(d);
  g.position.set(x, course.terrainAt(x, -d), -d);
  g.rotation.y = -course.heading(d);
}
