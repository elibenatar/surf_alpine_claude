import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TreeKind } from '../sim/biomes';
import type { Course, Tree } from '../sim/course';
import { Rng, fbm, hash01 } from '../core/math';
import { Bin, patch, std } from './atmo';
import { canvasTexture } from './textures';
import type { SunMap } from './terrain';

// --- branch textures --------------------------------------------------------
/** A conifer bough seen from above: twigs, needles, then clumps of settled snow. */
function boughTexture(foliage: number, snow: number): THREE.CanvasTexture {
  const col = new THREE.Color(foliage);
  return canvasTexture(512, 512, (g) => {
    const rng = new Rng(9);
    const shade = (k: number) => {
      const c = col.clone();
      c.offsetHSL(rng.range(-0.02, 0.02), rng.range(-0.05, 0.08), 0);
      c.multiplyScalar(k);
      return `rgb(${(Math.min(1, c.r) ** 0.4545) * 255 | 0},${(Math.min(1, c.g) ** 0.4545) * 255 | 0},${(Math.min(1, c.b) ** 0.4545) * 255 | 0})`;
    };
    g.lineCap = 'round';
    const needles = (x0: number, y0: number, x1: number, y1: number, len: number, k: number) => {
      const n = Math.hypot(x1 - x0, y1 - y0) / 2.1;
      const a = Math.atan2(y1 - y0, x1 - x0);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const x = x0 + (x1 - x0) * t;
        const y = y0 + (y1 - y0) * t;
        const l = len * (1 - 0.45 * t) * rng.range(0.7, 1.1);
        for (const s of [-1, 1]) {
          const b = a + s * rng.range(0.55, 0.95);
          g.strokeStyle = shade(k * rng.range(0.5, 1.45));
          g.lineWidth = rng.range(1.6, 2.9);
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x + Math.cos(b) * l, y + Math.sin(b) * l);
          g.stroke();
        }
      }
    };
    // Root at the bottom centre, tip at the top.
    const twigs: number[][] = [];
    for (let i = 0; i < 19; i++) {
      const t = i / 19;
      const y = 500 - t * 440;
      const l = (1 - t * 0.86) * 210 * (0.75 + 0.35 * rng.next()) * Math.min(1, t * 5 + 0.35);
      for (const s of [-1, 1]) twigs.push([256, y, 256 + s * l, y - l * rng.range(0.42, 0.62)]);
    }
    for (const w of twigs) needles(w[0], w[1], w[2], w[3], 26, 0.62);
    g.strokeStyle = '#33261c';
    g.lineWidth = 7;
    g.beginPath();
    g.moveTo(256, 512);
    g.lineTo(256, 70);
    g.stroke();
    needles(256, 505, 256, 26, 30, 0.8);
    for (const w of twigs) needles(w[0], w[1], w[2], w[3], 17, 1.0);
    for (const w of [...twigs, [256, 470, 256, 40]]) {
      if (rng.next() > snow * 1.15 + 0.1) continue;
      const n = Math.hypot(w[2] - w[0], w[3] - w[1]) / 7;
      const a0 = rng.range(0, 0.35);
      const a1 = rng.range(0.6, 1);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        if (t < a0 || t > a1) continue;
        const x = w[0] + (w[2] - w[0]) * t + rng.range(-4, 4);
        const y = w[1] + (w[3] - w[1]) * t + rng.range(-5, 3);
        const r = rng.range(5, 12) * (0.55 + snow * 0.6) * (1.1 - t * 0.5);
        const v = rng.int(222, 252);
        g.fillStyle = `rgba(${v - 7},${v - 2},${v},0.93)`;
        g.beginPath();
        g.ellipse(x, y, r, r * 0.72, rng.range(0, 3), 0, 7);
        g.fill();
      }
    }
  });
}
/** Bare hardwood twigs, rimed with snow along the upper edge. */
function twigTexture(dark: boolean, snow: number): THREE.CanvasTexture {
  return canvasTexture(512, 512, (g) => {
    const rng = new Rng(23);
    g.lineCap = 'round';
    const rec = (x: number, y: number, a: number, l: number, w: number, depth: number) => {
      let px = x;
      let py = y;
      for (let i = 0; i < 6; i++) {
        a += rng.range(-0.16, 0.16);
        const nx = px + Math.cos(a) * l;
        const ny = py + Math.sin(a) * l;
        g.strokeStyle = dark ? '#2a2422' : depth < 1 ? '#7a6f66' : '#54473f';
        g.lineWidth = Math.max(1.5, w * (1 - i * 0.13));
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(nx, ny);
        g.stroke();
        if (rng.next() < snow) {
          g.strokeStyle = 'rgba(244,247,252,0.95)';
          g.lineWidth = Math.max(1.4, w * 0.62);
          g.beginPath();
          g.moveTo(px, py - w * 0.42);
          g.lineTo(nx, ny - w * 0.42);
          g.stroke();
        }
        if (depth < 3) for (const s of [-1, 1]) if (rng.next() < 0.75) rec(nx, ny, a + s * rng.range(0.4, 0.8), l * 0.62, w * 0.55, depth + 1);
        px = nx;
        py = ny;
      }
    };
    rec(256, 508, -Math.PI / 2, 74, 10, 0);
  });
}
function barkTexture(kind: TreeKind): THREE.CanvasTexture {
  return canvasTexture(128, 256, (g) => {
    const rng = new Rng(31);
    g.fillStyle = kind === 'birch' ? '#d9d5cd' : kind === 'dead' ? '#4a423d' : '#4b392d';
    g.fillRect(0, 0, 128, 256);
    for (let i = 0; i < 260; i++) {
      const y = rng.range(0, 256);
      if (kind === 'birch') {
        g.fillStyle = `rgba(40,34,30,${rng.range(0.15, 0.85)})`;
        g.fillRect(rng.range(-10, 128), y, rng.range(4, rng.next() < 0.12 ? 60 : 20), rng.range(1, 4));
      } else {
        g.fillStyle = `rgba(${rng.next() < 0.5 ? '20,15,12' : '125,104,88'},${rng.range(0.1, 0.45)})`;
        g.fillRect(rng.range(0, 128), y, rng.range(2, 5), rng.range(10, 50));
      }
    }
  });
}

// --- geometry ---------------------------------------------------------------
class Cards {
  p: number[] = [];
  n: number[] = [];
  t: number[] = [];
  i: number[] = [];
  /** A drooping strip from `o` along `dir`; normals lean outward and up so foliage shades as a volume. */
  strip(o: THREE.Vector3, dir: THREE.Vector3, side: THREE.Vector3, len: number, width: number, droop: number, seg: number, vol: THREE.Vector3) {
    const base = this.p.length / 3;
    for (let k = 0; k <= seg; k++) {
      const t = k / seg;
      const c = o.clone().addScaledVector(dir, len * t);
      c.y -= droop * len * t * t;
      for (const s of [-1, 1]) {
        const q = c.clone().addScaledVector(side, s * width * 0.5);
        this.p.push(q.x, q.y, q.z);
        const nn = q.clone().sub(vol);
        nn.y = nn.y * 0.35 + 0.55 * Math.hypot(nn.x, nn.z) + 0.25;
        nn.normalize();
        this.n.push(nn.x, nn.y, nn.z);
        this.t.push(s * 0.5 + 0.5, t);
      }
      if (k < seg) {
        const a = base + k * 2;
        this.i.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    g.setIndex(this.i);
    return g;
  }
}
function spruce(v: number, detail: number): { leaf: THREE.BufferGeometry; wood: THREE.BufferGeometry; h: number; r: number } {
  const rng = new Rng(100 + v);
  const H = 9.5 + v * 1.4;
  const R = 2.0 + 0.25 * v;
  const c = new Cards();
  const whorls = detail === 0 ? 19 : 12;
  for (let k = 0; k < whorls; k++) {
    const t = k / (whorls - 1);
    const y = 0.9 + (H - 1.2) * Math.pow(t, 0.92);
    const len = R * (1 - t) ** 0.82 * rng.range(0.85, 1.12) + 0.28;
    const n = detail === 0 ? Math.round(7 - t * 3) : t < 0.6 ? 5 : 4;
    const a0 = rng.range(0, 6.28);
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 2 + rng.range(-0.25, 0.25);
      const lift = 0.35 * t - 0.12 + rng.range(-0.08, 0.08);
      const dir = new THREE.Vector3(Math.cos(a), lift, Math.sin(a)).normalize();
      const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
      const o = new THREE.Vector3(0, y, 0);
      const vol = new THREE.Vector3(0, y - 0.7, 0);
      const l = len * rng.range(0.85, 1.1);
      const w = l * (detail === 0 ? 0.95 : 1.3);
      const roll = rng.range(-0.35, 0.35);
      const s1 = side.clone().multiplyScalar(Math.cos(roll)).add(new THREE.Vector3(0, Math.sin(roll), 0));
      c.strip(o, dir, s1, l, w, 0.34 - 0.2 * t, detail === 0 ? 3 : 1, vol);
      if (detail === 0) {
        const s2 = side.clone().multiplyScalar(0.35).add(new THREE.Vector3(0, 0.94, 0));
        c.strip(o.clone().setY(y - 0.08), dir, s2, l * 0.9, w * 0.62, 0.34 - 0.2 * t, 2, vol);
      } else {
        // Seen from afar a bough is mostly its hanging edge, so give it one.
        const s2 = side.clone().multiplyScalar(0.45).add(new THREE.Vector3(0, 0.89, 0));
        c.strip(o.clone().setY(y - 0.12), dir, s2, l * 0.95, Math.max(0.75, w * 0.6), 0.34 - 0.2 * t, 1, vol);
      }
    }
  }
  for (const a of [0, 1.57]) c.strip(new THREE.Vector3(0, H - 1.1, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), 1.25, 0.55, 0, 1, new THREE.Vector3(0, H - 2, 0));
  const wood = new THREE.CylinderGeometry(0.03, 0.2 + 0.03 * v, H * 0.95, detail === 0 ? 8 : 5, 1);
  wood.translate(0, H * 0.475 - 0.4, 0);
  return { leaf: c.build(), wood, h: H + 0.3, r: R + 0.45 };
}
function hardwood(v: number, detail: number): ReturnType<typeof spruce> {
  const rng = new Rng(300 + v);
  const H = 9 + v * 1.2;
  const parts: THREE.BufferGeometry[] = [];
  const c = new Cards();
  const lean = rng.range(-0.06, 0.06);
  const trunk = new THREE.CylinderGeometry(0.04, 0.17 + 0.02 * v, H, detail === 0 ? 9 : 5, 6);
  trunk.translate(0, H / 2 - 0.4, 0);
  const tp = trunk.attributes.position;
  const bend = (y: number) => lean * y + 0.12 * Math.sin(y * 0.7 + v * 2);
  for (let i = 0; i < tp.count; i++) tp.setX(i, tp.getX(i) + bend(tp.getY(i)));
  parts.push(trunk);
  const n = detail === 0 ? 20 : 9;
  for (let i = 0; i < n; i++) {
    const t = 0.3 + 0.68 * (i / n);
    const y = H * t - 0.4;
    const a = i * 2.4 + rng.range(-0.3, 0.3);
    const up = rng.range(0.55, 1.1);
    const dir = new THREE.Vector3(Math.cos(a), up, Math.sin(a)).normalize();
    const len = (1.15 - t * 0.62) * 3.1 * rng.range(0.8, 1.1);
    const o = new THREE.Vector3(bend(y), y, 0);
    const vol = o.clone().setY(y - 1);
    const s1 = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
    const s2 = new THREE.Vector3().crossVectors(dir, s1);
    c.strip(o, dir, s1, len, len * 0.9, 0.08, detail === 0 ? 2 : 1, vol);
    c.strip(o, dir, s2, len, len * 0.9, 0.08, detail === 0 ? 2 : 1, vol);
  }
  return { leaf: c.build(), wood: parts[0], h: H + 0.8, r: 2.6 };
}

const LOD0 = 62;
const LOD1 = 165;

interface Species {
  kind: TreeKind;
  leaf: THREE.InstancedMesh[]; // [lod0, lod1] per variant
  wood: THREE.InstancedMesh[];
  card: THREE.InstancedMesh;
}

/** The whole forest. Trees are re-sorted into detail buckets as the camera moves. */
export class Forest {
  group = new THREE.Group();
  private species: Species[][] = [];
  private trees: { m: Float32Array; t: Tree; sun: number; sp: number; v: number }[] = [];
  private last = new THREE.Vector3(1e9, 0, 0);
  private cullCos = 0;
  private lastDir = new THREE.Vector3();

  constructor(course: Course, sun: SunMap, gl: THREE.WebGLRenderer, bin: Bin, private bias: number) {
    const L = course.biome.look;
    const kinds = Object.keys(course.biome.gen.trees) as TreeKind[];
    const count = (k: TreeKind, v: number) => course.trees.filter((t) => t.kind === k && t.v === v).length;
    const sunU = 'attribute float iSun; varying float vSun; varying float vH; uniform float uTree;';
    kinds.forEach((kind) => {
      const tex = bin.add(kind === 'spruce' ? boughTexture(L.foliage, L.foliageSnow) : twigTexture(kind === 'dead', kind === 'dead' ? 0.12 : 0.7));
      const bark = bin.add(barkTexture(kind));
      bark.wrapS = bark.wrapT = THREE.RepeatWrapping;
      bark.repeat.set(1, 4);
      const sway = `
        #ifdef USE_INSTANCING
        { float ph = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.17;
          float k = max(transformed.y, 0.0); k = k * k * 0.0011;
          transformed.x += k * sin(uTime * 1.3 + ph); transformed.z += k * 0.7 * cos(uTime * 1.05 + ph * 1.7); }
        #endif`;
      const leafMat = bin.add(std({ map: tex, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.82 }, {
        key: `leaf${kind}`,
        vertexPars: `${sunU} varying float vR;`, vertexTransform: sway, vertexMain: 'vSun = iSun; vH = position.y; vR = length(position.xz);',
        uniforms: { uTree: { value: 0 } },
        fragPars: 'varying float vSun; varying float vH; varying float vR;',
        color: `
          // Mip-mapped alpha thins out with distance; widen it back so crowns stay full.
          vec2 tp = vMapUv * 512.0; float lod = max(0.0, 0.5 * log2(max(dot(dFdx(tp), dFdx(tp)), dot(dFdy(tp), dFdy(tp)))));
          diffuseColor.a *= 1.0 + lod * 0.32;
          diffuseColor.rgb *= 0.5 + 0.5 * smoothstep(0.0, 1.35, vR);
          diffuseColor.rgb *= 0.92 + 0.16 * texture2D(uNoise, vAtmoPos.xz * 0.05 + vAtmoPos.y * 0.04).r;`,
        emissive: `
          // Low sun glowing through the needles.
          float back = pow(max(dot(normalize(vAtmoPos - cameraPosition), uSunDir), 0.0), 3.0);
          totalEmissiveRadiance += diffuseColor.rgb * uSunColor * back * 0.14 * vSun;`,
        sunVis: 'vSun', flatBackfaces: true,
      }));
      const woodMat = bin.add(std({ map: bark, roughness: 0.92 }, {
        key: `wood${kind}`, vertexPars: sunU, vertexTransform: sway, vertexMain: 'vSun = iSun; vH = position.y;', uniforms: { uTree: { value: 0 } },
        fragPars: 'varying float vSun; varying float vH;', sunVis: 'vSun',
        color: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.95, 1.0), smoothstep(0.55, 0.62, texture2D(uNoise, vAtmoPos.xy * 0.3).g + 0.3 * smoothstep(0.7, 0.0, vH)) * 0.75);',
      }));
      const depthMat = bin.add(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: tex, alphaTest: 0.35, side: THREE.DoubleSide }));
      const row: Species[] = [];
      for (let v = 0; v < 3; v++) {
        const n = count(kind, v);
        const s: Species = { kind, leaf: [], wood: [], card: null! };
        const mk = (g: THREE.BufferGeometry, m: THREE.Material, cap: number, shadow: boolean) => {
          g.setAttribute('iSun', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage));
          const im = new THREE.InstancedMesh(bin.add(g), m, cap);
          im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          im.frustumCulled = false;
          im.castShadow = shadow;
          im.receiveShadow = shadow;
          im.count = 0;
          this.group.add(im);
          bin.add(im);
          return im;
        };
        let full: ReturnType<typeof spruce> | null = null;
        for (const det of [0, 1]) {
          const g = kind === 'spruce' ? spruce(v, det) : hardwood(v, det);
          full ??= g;
          const cap = Math.min(n, det === 0 ? 420 : 1400) + 1;
          const lm = mk(g.leaf, leafMat, cap, det === 0);
          lm.customDepthMaterial = depthMat;
          s.leaf.push(lm);
          s.wood.push(mk(g.wood, woodMat, cap, det === 0));
        }
        s.card = mk(cardGeometry(full!.h, full!.r), bin.add(this.impostor(gl, full!, tex, bark, bin, kind, v)), n + 1, false);
        row.push(s);
      }
      this.species.push(row);
    });
    const o = new THREE.Object3D();
    for (const t of course.trees) {
      o.position.set(t.x, t.y - 0.15, t.z);
      const tilt = (hash01(t.x * 10, t.z * 10, 3) - 0.5) * 0.08;
      o.rotation.set(tilt, t.rot, tilt * 0.6);
      o.scale.set(t.s * (0.9 + 0.2 * hash01(t.x * 7, t.z * 3, 4)), t.s, t.s);
      o.updateMatrix();
      this.trees.push({ m: new Float32Array(o.matrix.elements), t, sun: t.far ? 1 : sun.at(t.x, t.z), sp: kinds.indexOf(t.kind), v: t.v });
    }
  }

  /** Photographs a full-detail tree once and pastes it on crossed cards for the far forest. */
  private impostor(gl: THREE.WebGLRenderer, g: ReturnType<typeof spruce>, leaf: THREE.Texture, bark: THREE.Texture, bin: Bin, kind: string, v: number) {
    const rt = bin.add(new THREE.WebGLRenderTarget(256, 512, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, type: THREE.HalfFloatType }));
    rt.texture.anisotropy = 4;
    const scene = new THREE.Scene();
    const a = new THREE.MeshBasicMaterial({ map: leaf, alphaTest: 0.4, side: THREE.DoubleSide });
    const b = new THREE.MeshBasicMaterial({ map: bark });
    // Darken the interior so depth survives being flattened.
    patch(a, { key: 'imp', fog: false, vertexPars: 'varying float vR;', vertexMain: 'vR = length(position.xz);', fragPars: 'varying float vR;', color: `diffuseColor.rgb *= 0.45 + 0.55 * smoothstep(0.1, ${(g.r * 0.62).toFixed(2)}, vR);` });
    scene.add(new THREE.Mesh(g.leaf, a), new THREE.Mesh(g.wood, b));
    const cam = new THREE.OrthographicCamera(-g.r, g.r, g.h, -0.4, -10, 10);
    const prev = gl.getRenderTarget();
    const cc = gl.getClearColor(new THREE.Color());
    const ca = gl.getClearAlpha();
    gl.setRenderTarget(rt);
    gl.setClearColor(new THREE.Color(0x223022), 0);
    gl.clear();
    gl.render(scene, cam);
    gl.setRenderTarget(prev);
    gl.setClearColor(cc, ca);
    a.dispose();
    b.dispose();
    return std({ map: rt.texture, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.9 }, {
      key: `card${kind}${v}`, flatBackfaces: true,
      vertexPars: 'attribute float iSun; varying float vSun;', vertexMain: 'vSun = iSun;', fragPars: 'varying float vSun;',
      color: 'diffuseColor.a *= 1.35; diffuseColor.rgb *= 1.15;', sunVis: 'vSun',
    });
  }

  update(cam: THREE.PerspectiveCamera, force = false) {
    const p = cam.position;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    if (!force && p.distanceToSquared(this.last) < 9 && dir.dot(this.lastDir) > 0.996) return;
    this.last.copy(p);
    this.lastDir.copy(dir);
    this.cullCos = Math.cos(Math.min(1.5, ((cam.fov * Math.PI) / 360) * Math.max(1, cam.aspect) * 1.12 + 0.12));
    const all = this.species.flat();
    const cnt = all.map(() => [0, 0, 0]);
    const l0 = LOD0 * this.bias;
    const l1 = LOD1 * this.bias;
    for (const t of this.trees) {
      const dx = t.t.x - p.x;
      const dy = t.t.y - p.y;
      const dz = t.t.z - p.z;
      const q = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const si = t.sp * 3 + t.v;
      // Near trees stay in regardless of view so their shadows do not pop.
      if (q > 34 && dx * dir.x + dy * dir.y + dz * dir.z < q * this.cullCos) continue;
      const s = all[si];
      const c = cnt[si];
      let lod = t.t.far ? 2 : q < l0 ? 0 : q < l1 ? 1 : 2;
      if (lod < 2 && c[lod] >= s.leaf[lod].instanceMatrix.count) lod = lod === 0 && c[1] < s.leaf[1].instanceMatrix.count ? 1 : 2;
      const i = c[lod]++;
      const list = lod === 2 ? [s.card] : [s.leaf[lod], s.wood[lod]];
      for (const im of list) {
        (im.instanceMatrix.array as Float32Array).set(t.m, i * 16);
        (im.geometry.attributes.iSun.array as Float32Array)[i] = t.sun;
      }
    }
    all.forEach((s, si) => {
      [s.leaf[0], s.leaf[1], s.card].forEach((im, lod) => {
        const n = cnt[si][lod];
        for (const m of lod === 2 ? [im] : [im, s.wood[lod]]) {
          m.count = n;
          m.visible = n > 0;
          m.instanceMatrix.clearUpdateRanges();
          m.instanceMatrix.addUpdateRange(0, n * 16);
          m.instanceMatrix.needsUpdate = true;
          (m.geometry.attributes.iSun as THREE.BufferAttribute).needsUpdate = true;
        }
      });
    });
  }
}
function cardGeometry(h: number, r: number): THREE.BufferGeometry {
  const parts = [0, Math.PI / 2].map((a) => {
    const g = new THREE.PlaneGeometry(r * 2, h + 0.4, 2, 1);
    g.translate(0, h / 2 - 0.2, 0);
    const p = g.attributes.position;
    const n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const v = new THREE.Vector3(p.getX(i) / r, 0.75, 0.35).normalize();
      n.setXYZ(i, v.x, v.y, v.z);
    }
    g.rotateY(a);
    return g;
  });
  return mergeGeometries(parts);
}

/** Boulders, seracs and crags. */
export function buildRocks(course: Course, mat: THREE.Material, sun: SunMap, bin: Bin): THREE.Group {
  const group = new THREE.Group();
  const icy = course.biomeId === 'glacier';
  const shape = (v: number, detail: number) => {
    const ico = new THREE.IcosahedronGeometry(1, detail);
    ico.deleteAttribute('uv');
    ico.deleteAttribute('normal');
    const g = mergeVertices(ico, 1e-4);
    const p = g.attributes.position;
    const q = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      q.fromBufferAttribute(p, i);
      const n = fbm(q.x * 1.3 + v * 9 + q.z * 0.6, q.y * 1.3 + q.z * 1.1, 40 + v, 4);
      // Facet the ball with a few cutting planes for a broken, angular silhouette.
      let k = 1 + n * 0.55;
      for (let j = 0; j < 9; j++) {
        const a = hash01(j, v, 81) * 6.283;
        const y = hash01(j, v, 82) * 2 - 1;
        const s = Math.sqrt(1 - y * y);
        const dot = q.x * Math.cos(a) * s + q.y * y + q.z * Math.sin(a) * s;
        const lim = 0.62 + 0.25 * hash01(j, v, 83);
        if (dot * k > lim) k = lim / dot;
      }
      q.multiplyScalar(k);
      if (icy) q.y *= 1.5;
      p.setXYZ(i, q.x, q.y, q.z);
    }
    g.computeVertexNormals();
    return g;
  };
  for (let v = 0; v < 4; v++) {
    const list = course.rocks.filter((r) => r.v === v);
    if (!list.length) continue;
    const shapes = [bin.add(shape(v, 9)), bin.add(shape(v, 2))];
    // Split along the run so the frustum can reject most of them.
    const span = 120;
    const groups = new Map<number, typeof list>();
    for (const r of list) {
      const k = Math.floor(-r.z / span);
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
    }
    for (const rs of groups.values()) {
      const s = new Float32Array(rs.length);
      const mats = rs.map((r, i) => {
        s[i] = sun.at(r.x, r.z);
        const o = new THREE.Object3D();
        o.position.set(r.x, r.y, r.z);
        o.rotation.set(0, r.rot, 0);
        o.scale.set(r.s * 1.05, r.s * r.sy * 1.15, r.s);
        o.updateMatrix();
        return o.matrix;
      });
      const mid = new THREE.Box3().setFromPoints(rs.map((r) => new THREE.Vector3(r.x, r.y, r.z))).getCenter(new THREE.Vector3());
      const lod = new THREE.LOD();
      lod.position.copy(mid);
      shapes.forEach((g, level) => {
        const gi = bin.add(g.clone());
        const im = new THREE.InstancedMesh(gi, mat, rs.length);
        mats.forEach((m, i) => im.setMatrixAt(i, m));
        gi.setAttribute('iSun', new THREE.InstancedBufferAttribute(s, 1));
        im.position.copy(mid).negate();
        im.castShadow = im.receiveShadow = true;
        im.computeBoundingSphere();
        bin.add(im);
        lod.addLevel(im, level === 0 ? 0 : 170);
      });
      group.add(lod);
    }
  }
  return group;
}
