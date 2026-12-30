import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import type { AppSettings } from "../types/ipc";

export type LightingMood = "day" | "sunset" | "night";

/**
 * Resolves the effective lighting mood from user preference and local hour (0..24).
 * - 06:00–16:30 -> day
 * - 16:30–18:45 -> sunset
 * - 18:45–06:00 -> night
 */
export function resolveLightingMood(
  pref: AppSettings["lightingMood"],
  localHour: number,
): LightingMood {
  if (pref === "day" || pref === "sunset" || pref === "night") {
    return pref;
  }
  const h = ((localHour % 24) + 24) % 24;
  if (h >= 6 && h < 16.5) return "day";
  if (h >= 16.5 && h < 18.75) return "sunset";
  return "night";
}

export interface MoodPalette {
  bg: number;
  fog: number;
  fogNear: number;
  fogFar: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  sunColor: number;
  sunIntensity: number;
  sunPos: [number, number, number];
  groundColor: number;
  windowEmissive: number;
  windowEmissiveIntensity: number;
}

export const MOOD_PALETTES: Record<LightingMood, MoodPalette> = {
  day: {
    bg: 0xdff2ec,
    fog: 0xdff2ec,
    fogNear: 180,
    fogFar: 620,
    hemiSky: 0xfffdf5,
    hemiGround: 0x89b99c,
    hemiIntensity: 1.05,
    sunColor: 0xfff4d6,
    sunIntensity: 1.65,
    sunPos: [95, 130, 80],
    groundColor: 0xaed9a0,
    windowEmissive: 0xfff3c4,
    windowEmissiveIntensity: 0.0,
  },
  sunset: {
    bg: 0xf7b98f,
    fog: 0xf2b08a,
    fogNear: 160,
    fogFar: 560,
    hemiSky: 0xffd5b0,
    hemiGround: 0x7c5a6d,
    hemiIntensity: 0.9,
    sunColor: 0xff8c42,
    sunIntensity: 1.9,
    sunPos: [140, 48, 60],
    groundColor: 0x99b885,
    windowEmissive: 0xffd07a,
    windowEmissiveIntensity: 0.55,
  },
  night: {
    bg: 0x1b2645,
    fog: 0x222f52,
    fogNear: 140,
    fogFar: 520,
    hemiSky: 0x6b88c4,
    hemiGround: 0x2c3654,
    hemiIntensity: 1.15,
    sunColor: 0xb5ccff,
    sunIntensity: 1.15,
    sunPos: [-70, 110, -50],
    groundColor: 0x2f4858,
    windowEmissive: 0xffe08a,
    windowEmissiveIntensity: 1.25,
  },
};

export interface LightingRig {
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  fog: THREE.Fog;
  mood: LightingMood;
}

export function createLightingRig(
  scene: THREE.Scene,
  mood: LightingMood,
): LightingRig {
  const p = MOOD_PALETTES[mood];
  const hemi = new THREE.HemisphereLight(p.hemiSky, p.hemiGround, p.hemiIntensity);
  const sun = new THREE.DirectionalLight(p.sunColor, p.sunIntensity);
  sun.position.set(...p.sunPos);
  sun.castShadow = true;
  sun.shadow.mapSize.width = 1024;
  sun.shadow.mapSize.height = 1024;
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 420;
  const d = 120;
  sun.shadow.camera.left = -d;
  sun.shadow.camera.right = d;
  sun.shadow.camera.top = d;
  sun.shadow.camera.bottom = -d;
  sun.shadow.bias = -0.0008;

  const fog = new THREE.Fog(p.fog, p.fogNear, p.fogFar);
  scene.fog = fog;
  scene.background = new THREE.Color(p.bg);
  scene.add(hemi);
  scene.add(sun);
  scene.add(sun.target);

  return { hemi, sun, fog, mood };
}

export function updateLightingMood(
  rig: LightingRig,
  scene: THREE.Scene,
  mood: LightingMood,
): void {
  const p = MOOD_PALETTES[mood];
  rig.mood = mood;
  rig.hemi.color.setHex(p.hemiSky);
  rig.hemi.groundColor.setHex(p.hemiGround);
  rig.hemi.intensity = p.hemiIntensity;

  rig.sun.color.setHex(p.sunColor);
  rig.sun.intensity = p.sunIntensity;
  rig.sun.position.set(...p.sunPos);

  rig.fog.color.setHex(p.fog);
  rig.fog.near = p.fogNear;
  rig.fog.far = p.fogFar;

  if (scene.background instanceof THREE.Color) {
    scene.background.setHex(p.bg);
  } else {
    scene.background = new THREE.Color(p.bg);
  }
}

const TiltShiftShader = {
  uniforms: {
    tDiffuse: { value: null },
    resolution: { value: new THREE.Vector2(1280, 720) },
    focusY: { value: 0.48 },
    blurRadius: { value: 2.2 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 resolution;
    uniform float focusY;
    uniform float blurRadius;
    varying vec2 vUv;

    void main() {
      float dist = abs(vUv.y - focusY);
      float amount = smoothstep(0.16, 0.52, dist) * blurRadius;
      if (amount < 0.05) {
        gl_FragColor = texture2D(tDiffuse, vUv);
        return;
      }
      vec2 stepX = vec2(amount / max(resolution.x, 1.0), 0.0);
      vec2 stepY = vec2(0.0, amount / max(resolution.y, 1.0));
      vec4 sum = texture2D(tDiffuse, vUv) * 0.24;
      sum += texture2D(tDiffuse, vUv + stepX) * 0.12;
      sum += texture2D(tDiffuse, vUv - stepX) * 0.12;
      sum += texture2D(tDiffuse, vUv + stepY) * 0.12;
      sum += texture2D(tDiffuse, vUv - stepY) * 0.12;
      sum += texture2D(tDiffuse, vUv + stepX * 2.0) * 0.07;
      sum += texture2D(tDiffuse, vUv - stepX * 2.0) * 0.07;
      sum += texture2D(tDiffuse, vUv + stepY * 2.0) * 0.07;
      sum += texture2D(tDiffuse, vUv - stepY * 2.0) * 0.07;
      gl_FragColor = sum;
    }
  `,
};

export interface PostProcessRig {
  composer: EffectComposer;
  tiltShiftPass: ShaderPass;
  resize: (width: number, height: number) => void;
  dispose: () => void;
}

export function createPostProcessRig(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
): PostProcessRig {
  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  const tiltShiftPass = new ShaderPass(TiltShiftShader);
  composer.addPass(renderPass);
  composer.addPass(tiltShiftPass);

  return {
    composer,
    tiltShiftPass,
    resize(width: number, height: number) {
      composer.setSize(width, height);
      tiltShiftPass.uniforms.resolution.value.set(width, height);
    },
    dispose() {
      composer.dispose();
    },
  };
}
