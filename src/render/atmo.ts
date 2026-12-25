import * as THREE from 'three';

/** Uniforms every material shares, updated once per frame. */
export const U = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color(1, 1, 1) },
  uFogColor: { value: new THREE.Color(1, 1, 1) },
  uFogGlow: { value: new THREE.Color(1, 1, 1) },
  uFogDensity: { value: 0 },
  uWhiteout: { value: 0 },
  uWhiteColor: { value: new THREE.Color(0.8, 0.85, 0.9) },
  uNoise: { value: null as THREE.Texture | null },
  uDetail: { value: null as THREE.Texture | null },
  uFocus: { value: new THREE.Vector3() },
  uShadowFar: { value: 90 },
};

export const FOG_GLSL = /* glsl */ `
uniform vec3 uFogColor, uFogGlow, uSunDir, uWhiteColor;
uniform float uFogDensity, uWhiteout;
vec3 applyAtmo(vec3 col, vec3 wpos) {
  vec3 ray = wpos - cameraPosition;
  float dist = length(ray);
  vec3 dir = ray / max(dist, 0.001);
  // Density falls off with altitude, so valleys fill with haze and peaks stay crisp.
  float ky = clamp(ray.y, -500.0, 900.0) / 420.0;
  float h = abs(ky) < 0.001 ? 1.0 : (1.0 - exp(-ky)) / ky;
  float f = 1.0 - exp(-dist * uFogDensity * h);
  float sun = max(dot(dir, uSunDir), 0.0);
  vec3 fog = mix(uFogColor, uFogGlow, 0.55 * pow(sun, 6.0) + 0.12 * sun);
  col = mix(col, fog, clamp(f, 0.0, 1.0));
  float w = 1.0 - exp(-max(dist - 2.0, 0.0) * uWhiteout * 0.075);
  return mix(col, uWhiteColor, w);
}
`;

export interface Patch {
  key: string;
  uniforms?: Record<string, THREE.IUniform>;
  vertexPars?: string;
  vertexTransform?: string; // runs after begin_vertex, may edit `transformed`
  vertexMain?: string; // runs last, vAtmoPos is set
  fragPars?: string;
  color?: string; // edits diffuseColor
  rough?: string; // edits roughnessFactor
  normal?: string; // edits normal (view space)
  emissive?: string; // edits totalEmissiveRadiance
  sunVis?: string; // expression multiplying direct sunlight
  flatBackfaces?: boolean; // keep authored normals on both sides of cards
  fog?: boolean;
}

/** Adds the shared atmosphere plus optional snippets to a built-in material. */
export function patch<M extends THREE.Material>(mat: M, p: Patch): M {
  const fog = p.fog !== false;
  mat.customProgramCacheKey = () => `atmo|${p.key}|${fog}`;
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U, p.uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vAtmoPos;\nuniform float uTime;\n${p.vertexPars ?? ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${p.vertexTransform ?? ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 atmoW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          atmoW = instanceMatrix * atmoW;
        #endif
        vAtmoPos = (modelMatrix * atmoW).xyz;
        ${p.vertexMain ?? ''}`);
    let f = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vAtmoPos;\nuniform float uTime;\nuniform vec3 uSunColor;\nuniform sampler2D uNoise, uDetail;\nuniform vec3 uFocus;\nuniform float uShadowFar;\n${FOG_GLSL}\n${p.fragPars ?? ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${p.color ?? ''}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${p.rough ?? ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${p.emissive ?? ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${p.normal ?? ''}`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>\n${fog ? 'gl_FragColor.rgb = applyAtmo(gl_FragColor.rgb, vAtmoPos);' : ''}`);
    if (p.flatBackfaces) f = f.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace(/float faceDirection = [^;]+;/, 'float faceDirection = 1.0;'));
    if (p.sunVis)
      f = f.replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        `getDirectionalLightInfo( directionalLight, directLight );\n directLight.color *= ${p.sunVis};`));
    s.fragmentShader = f;
  };
  return mat;
}

export const std = (o: THREE.MeshStandardMaterialParameters, p: Patch) => patch(new THREE.MeshStandardMaterial(o), p);

/** Bookkeeping so a finished race releases its GPU memory. */
export class Bin {
  private items: { dispose(): void }[] = [];
  add<T extends { dispose(): void }>(x: T): T {
    this.items.push(x);
    return x;
  }
  dispose() {
    for (const i of this.items) i.dispose();
    this.items.length = 0;
  }
}
