import * as THREE from 'three';
import { BlendFunction, BloomEffect, Effect, EffectAttribute, EffectComposer, EffectPass, RenderPass, SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { BiomeLook } from '../sim/biomes';

/** Radial speed blur, sun glare, iced-over screen edges, grade and vignette. */
class LensEffect extends Effect {
  constructor() {
    super('Lens', /* glsl */ `
      uniform float uBlur, uFrost, uFlash, uSat, uAspect, uShade; uniform vec3 uFlashColor; uniform vec2 uCenter; uniform vec3 uSunScreen; uniform vec3 uSunTint; uniform sampler2D uFrostTex;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 q = uv; vec2 fromC = (uv - 0.5) * vec2(uAspect, 1.0); float rim = dot(fromC, fromC);
        float ice = 0.0;
        if (uFrost > 0.001) {
          vec4 f = texture2D(uFrostTex, uv * vec2(uAspect, 1.0) * 1.1);
          vec4 f2 = texture2D(uFrostTex, uv * vec2(uAspect, 1.0) * 2.7 + 0.3);
          ice = smoothstep(1.0 - uFrost * 0.85, 1.32 - uFrost * 0.75, rim * 1.35 + (f.r - 0.5) * 0.7 + (f2.b) * 0.22);
          q += (vec2(f.g, f2.g) - 0.5) * 0.05 * ice;
        }
        vec3 c = texture2D(inputBuffer, q).rgb;
        if (uBlur > 0.002) {
          vec2 dir = (uCenter - q) * uBlur * smoothstep(0.02, 0.42, length((q - uCenter) * vec2(uAspect, 1.0)));
          float j = fract(sin(dot(uv, vec2(12.9898, 78.233))) * 43758.5);
          vec3 a = c; float w = 1.0;
          for (int i = 1; i <= 7; i++) { float k = (float(i) - 0.5 + j) / 7.0; a += min(texture2D(inputBuffer, q + dir * k).rgb, vec3(4.0)); w += 1.0; }
          c = a / w;
        }
        // Veiling glare when the sun is in frame.
        vec2 sd = (uv - uSunScreen.xy) * vec2(uAspect, 1.0);
        float sl = length(sd);
        c += uSunTint * uSunScreen.z * (0.055 * exp(-sl * 3.2) + 0.02 * exp(-sl * 0.9));
        c = mix(c, mix(c, vec3(0.80, 0.88, 0.96), 0.82), ice);
        c = mix(c, uFlashColor, uFlash);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = max(mix(vec3(l), c, uSat), 0.0);
        c *= 1.0 - uShade * smoothstep(0.18, 1.05, rim);
        outputColor = vec4(c, inputColor.a);
      }`, {
      blendFunction: BlendFunction.SRC,
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([
        ['uBlur', new THREE.Uniform(0)], ['uFrost', new THREE.Uniform(0)], ['uFlash', new THREE.Uniform(0)], ['uFlashColor', new THREE.Uniform(new THREE.Color(1, 1, 1))],
        ['uSat', new THREE.Uniform(1)], ['uAspect', new THREE.Uniform(1)], ['uShade', new THREE.Uniform(0.34)], ['uCenter', new THREE.Uniform(new THREE.Vector2(0.5, 0.55))],
        ['uSunScreen', new THREE.Uniform(new THREE.Vector3())], ['uSunTint', new THREE.Uniform(new THREE.Color(1, 1, 1))], ['uFrostTex', new THREE.Uniform(null)],
      ]),
    });
  }
  set(k: string, v: number) {
    this.uniforms.get(k)!.value = v;
  }
  get<T>(k: string): T {
    return this.uniforms.get(k)!.value as T;
  }
}

/** Print-style contrast and colour after the film curve, which on its own leaves snow grey. */
class GradeEffect extends Effect {
  constructor() {
    super('Grade', /* glsl */ `
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 c = pow(max(inputColor.rgb, 0.0), vec3(1.0 / 2.2));
        c = clamp((c - 0.035) / 0.95, 0.0, 1.0);
        c = mix(c, c * c * (3.0 - 2.0 * c), 0.45);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = clamp(mix(vec3(l), c, 1.22), 0.0, 1.0);
        outputColor = vec4(pow(c, vec3(2.2)), inputColor.a);
      }`, { blendFunction: BlendFunction.SRC });
  }
}

export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export const QUALITY: Record<Quality, { scale: number; shadow: number; ao: 'off' | 'Medium' | 'High'; trees: number; trail: number; flakes: number; smaa: SMAAPreset }> = {
  low: { scale: 0.7, shadow: 1024, ao: 'off', trees: 0.5, trail: 1024, flakes: 2500, smaa: SMAAPreset.LOW },
  medium: { scale: 1, shadow: 2048, ao: 'off', trees: 0.75, trail: 2048, flakes: 5000, smaa: SMAAPreset.MEDIUM },
  high: { scale: 1.25, shadow: 4096, ao: 'Medium', trees: 1, trail: 4096, flakes: 9000, smaa: SMAAPreset.HIGH },
  ultra: { scale: 2, shadow: 4096, ao: 'High', trees: 1.7, trail: 4096, flakes: 14000, smaa: SMAAPreset.ULTRA },
};

export class Post {
  composer: EffectComposer;
  lens = new LensEffect();
  private bloom: BloomEffect;
  private tone: ToneMappingEffect;
  private ao: { setSize(w: number, h: number): void } | null = null;

  constructor(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, quality: Quality, frost: THREE.Texture) {
    const q = QUALITY[quality];
    this.composer = new EffectComposer(gl, { frameBufferType: THREE.HalfFloatType, stencilBuffer: false });
    this.composer.addPass(new RenderPass(scene, camera));
    if (q.ao !== 'off') {
      const ao = new N8AOPostPass(scene, camera, 2, 2);
      ao.configuration.aoRadius = 1.6;
      ao.configuration.distanceFalloff = 0.6;
      ao.configuration.intensity = 2.1;
      ao.configuration.color = new THREE.Color(0.03, 0.07, 0.16);
      ao.configuration.gammaCorrection = false;
      ao.configuration.halfRes = quality !== 'ultra';
      ao.setQualityMode(q.ao);
      this.composer.addPass(ao);
      this.ao = ao;
    }
    this.bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.05, luminanceSmoothing: 0.35, intensity: 0.5, radius: 0.72 });
    this.tone = new ToneMappingEffect({ mode: ToneMappingMode.AGX });
    this.lens.uniforms.get('uFrostTex')!.value = frost;
    this.composer.addPass(new EffectPass(camera, this.lens, this.bloom, this.tone, new GradeEffect()));
    this.composer.addPass(new EffectPass(camera, new SMAAEffect({ preset: q.smaa })));
  }
  look(l: BiomeLook) {
    this.bloom.intensity = l.bloom;
    this.lens.set('uSat', l.saturation);
    this.lens.get<THREE.Color>('uSunTint').set(l.sunColor).multiplyScalar(l.sunPower);
  }
  setSize(w: number, h: number) {
    this.composer.setSize(w, h);
    this.lens.set('uAspect', w / h);
  }
  dispose() {
    this.composer.dispose();
    void this.ao;
  }
}
