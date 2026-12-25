import * as THREE from 'three';

const MAX = 520; // points kept per rider
/** Extra ribbons shared by snowballs in flight. */
export const BALL_TRACKS = 8;
const SIZE = 125; // metres covered by the map

/**
 * Carved tracks. Each rider lays a ribbon; every frame the ribbons near the
 * camera are drawn from above into a height map the snow shader reads back.
 */
export class Trails {
  target: THREE.WebGLRenderTarget;
  uniforms: Record<string, THREE.IUniform>;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-SIZE / 2, SIZE / 2, SIZE / 2, -SIZE / 2, 0, 10);
  private ribbons: { geo: THREE.BufferGeometry; pos: Float32Array; side: Float32Array; head: number; lx: number; lz: number; on: boolean }[] = [];
  private mat: THREE.ShaderMaterial;

  constructor(riders: number, readonly res = 2048) {
    this.target = new THREE.WebGLRenderTarget(res, res, { type: THREE.UnsignedByteType, format: THREE.RGFormat, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter });
    this.uniforms = { uTrail: { value: this.target.texture }, uTrailPos: { value: new THREE.Vector3(0, 0, SIZE) } };
    this.mat = new THREE.ShaderMaterial({
      vertexShader: 'attribute vec2 side; varying vec2 vS; void main(){ vS = side; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
      // R: groove depth, G: thrown-up berm. y < 0 marks a break in the ribbon.
      fragmentShader: `varying vec2 vS; void main(){ if (vS.y < 0.999 && vS.y > 0.001) { if (vS.y < 0.5) discard; }
        float a = abs(vS.x); float w = clamp(vS.y, 0.0, 1.0);
        float g = smoothstep(0.66, 0.16, a); float b = smoothstep(0.36, 0.68, a) * smoothstep(1.0, 0.66, a);
        gl_FragColor = vec4(g, b, 0.0, 1.0) * w; }`,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      depthTest: false, depthWrite: false, side: THREE.DoubleSide, transparent: true,
    });
    const idx: number[] = [];
    for (let i = 0; i < MAX - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    for (let r = 0; r < riders; r++) {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(MAX * 6);
      const side = new Float32Array(MAX * 4);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('side', new THREE.BufferAttribute(side, 2).setUsage(THREE.DynamicDrawUsage));
      geo.setIndex(idx);
      const m = new THREE.Mesh(geo, this.mat);
      m.frustumCulled = false;
      this.scene.add(m);
      this.ribbons.push({ geo, pos, side, head: 0, lx: 1e9, lz: 1e9, on: false });
    }
    this.cam.up.set(0, 0, -1);
  }

  /** Record a rider's contact point. `yaw` is the board's heading, `width` grows as it slides sideways. */
  add(r: number, x: number, z: number, vx: number, vz: number, width: number, on: boolean) {
    const b = this.ribbons[r];
    if (!b) return;
    const dx = x - b.lx;
    const dz = z - b.lz;
    if (dx * dx + dz * dz < 0.3 && on === b.on) return;
    const teleport = dx * dx + dz * dz > 25;
    b.lx = x;
    b.lz = z;
    if (b.head >= MAX) {
      // Drop the oldest quarter in one go; far cheaper than a ring buffer with a moving seam.
      const cut = MAX >> 2;
      b.pos.copyWithin(0, cut * 6);
      b.side.copyWithin(0, cut * 4);
      b.head -= cut;
    }
    const l = Math.hypot(vx, vz) || 1;
    const px = (-vz / l) * width;
    const pz = (vx / l) * width;
    const i = b.head++;
    b.pos.set([x + px, 0, z + pz, x - px, 0, z - pz], i * 6);
    const w = on && !teleport && b.on ? 1 : 0;
    b.side.set([-1, w, 1, w], i * 4);
    b.on = on;
    b.geo.setDrawRange(0, Math.max(0, (b.head - 1) * 6));
    b.geo.attributes.position.needsUpdate = true;
    b.geo.attributes.side.needsUpdate = true;
  }

  render(gl: THREE.WebGLRenderer, focus: THREE.Vector3) {
    const texel = SIZE / this.res;
    const cx = Math.round(focus.x / texel) * texel;
    const cz = Math.round((focus.z - SIZE * 0.22) / texel) * texel;
    this.cam.position.set(cx, 5, cz);
    this.cam.lookAt(cx, 0, cz);
    this.cam.updateMatrixWorld();
    this.uniforms.uTrailPos.value.set(cx, cz, SIZE);
    const prev = gl.getRenderTarget();
    const col = gl.getClearColor(new THREE.Color());
    const al = gl.getClearAlpha();
    gl.setClearColor(0, 0);
    gl.setRenderTarget(this.target);
    gl.clear();
    gl.render(this.scene, this.cam);
    gl.setRenderTarget(prev);
    gl.setClearColor(col, al);
  }
  dispose() {
    this.target.dispose();
    this.mat.dispose();
    for (const r of this.ribbons) r.geo.dispose();
  }
}
