import * as THREE from "three";
import type { CarPoseState } from "./carPhysics";
import type { LightingMood } from "./lightingAndTiltShift";

export type CarStyle = "van" | "suv" | "hatch";

interface ExhaustPuff {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  vy: number;
}

export interface OvercookedCarController {
  group: THREE.Group;
  setStyle: (style: CarStyle) => void;
  update: (
    pose: CarPoseState,
    mood: LightingMood,
    dtSec: number,
    elapsedSec: number,
  ) => void;
  dispose: () => void;
}

const STYLE_COLORS: Record<CarStyle, { body: number; accent: number }> = {
  van: { body: 0xe63946, accent: 0xfff3e0 }, // Classic Overcooked red van
  suv: { body: 0x1d9a8c, accent: 0xe0f7f4 }, // Teal SUV
  hatch: { body: 0xf4b942, accent: 0xfff8dc }, // Sunny yellow hatchback
};

function createAlertSprite(): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    // Comic burst circle
    ctx.beginPath();
    ctx.arc(64, 64, 52, 0, Math.PI * 2);
    ctx.fillStyle = "#ffe047";
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = "#1f2430";
    ctx.stroke();

    // Exclamation mark
    ctx.fillStyle = "#d92b2b";
    ctx.font = "900 84px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", 64, 68);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.4, 2.4, 1);
  sprite.position.set(0, 4.4, 0);
  sprite.visible = false;
  sprite.renderOrder = 20;
  return sprite;
}

function normalizeCarStyle(style: string): CarStyle {
  if (style === "suv" || style === "hatch" || style === "van") return style;
  return "van";
}

export function createOvercookedCar(initialStyle: string = "van"): OvercookedCarController {
  const root = new THREE.Group();
  root.name = "overcooked-car";

  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const wheels: THREE.Mesh[] = [];
  const brakeLightMats: THREE.MeshStandardMaterial[] = [];
  const headlightCones: THREE.Mesh[] = [];
  let activeStyle: CarStyle = normalizeCarStyle(initialStyle);
  let alertTimer = 0;
  let lastSpeed = 0;

  // Shared materials
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x222630, roughness: 0.85 });
  const hubMat = new THREE.MeshStandardMaterial({ color: 0xf0ebe3, roughness: 0.5 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x89d2f5,
    roughness: 0.15,
    metalness: 0.3,
  });
  const rackMat = new THREE.MeshStandardMaterial({ color: 0xd9d2c5, roughness: 0.45, metalness: 0.4 });
  const coneMat = new THREE.MeshBasicMaterial({
    color: 0xfff1a8,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  function clearBodyPivot(): void {
    bodyPivot.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
    });
    while (bodyPivot.children.length > 0) {
      bodyPivot.remove(bodyPivot.children[0]);
    }
    wheels.length = 0;
    brakeLightMats.length = 0;
    headlightCones.length = 0;
  }

  function buildVehicle(style: CarStyle): void {
    clearBodyPivot();
    activeStyle = style;
    const colors = STYLE_COLORS[style];
    const bodyMat = new THREE.MeshStandardMaterial({ color: colors.body, roughness: 0.38, metalness: 0.08 });
    const accentMat = new THREE.MeshStandardMaterial({ color: colors.accent, roughness: 0.5 });

    // Dimensions per vehicle style (facing -Z in local space when heading = 0 / north)
    const length = style === "van" ? 4.4 : style === "suv" ? 4.2 : 3.4;
    const width = style === "van" ? 2.1 : style === "suv" ? 2.05 : 1.85;
    const chassisH = style === "van" ? 1.05 : style === "suv" ? 0.95 : 0.78;
    const cabinH = style === "van" ? 1.15 : style === "suv" ? 0.85 : 0.72;
    const cabinLen = style === "van" ? 3.85 : style === "suv" ? 2.8 : 2.1;
    const cabinOffsetZ = style === "van" ? 0.15 : style === "suv" ? 0.25 : 0.22;

    // Lower chassis
    const chassis = new THREE.Mesh(
      new THREE.BoxGeometry(width, chassisH, length),
      bodyMat,
    );
    chassis.position.set(0, 0.55 + chassisH * 0.5, 0);
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    bodyPivot.add(chassis);

    // Cream bumper stripe for Overcooked toy charm
    const bumper = new THREE.Mesh(
      new THREE.BoxGeometry(width + 0.08, 0.22, length + 0.12),
      accentMat,
    );
    bumper.position.set(0, 0.62, 0);
    bodyPivot.add(bumper);

    // Upper cabin
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(width - 0.16, cabinH, cabinLen),
      bodyMat,
    );
    cabin.position.set(0, 0.55 + chassisH + cabinH * 0.5 - 0.04, cabinOffsetZ);
    cabin.castShadow = true;
    bodyPivot.add(cabin);

    // Roof cap
    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(width - 0.08, 0.18, cabinLen + 0.06),
      accentMat,
    );
    roof.position.set(0, 0.55 + chassisH + cabinH + 0.02, cabinOffsetZ);
    roof.castShadow = true;
    bodyPivot.add(roof);

    // Roof rack bars
    const rackZPositions = [cabinOffsetZ - cabinLen * 0.3, cabinOffsetZ + cabinLen * 0.3];
    for (const rz of rackZPositions) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(width - 0.35, 0.09, 0.1), rackMat);
      bar.position.set(0, 0.55 + chassisH + cabinH + 0.2, rz);
      bodyPivot.add(bar);
    }
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.09, cabinLen * 0.7),
        rackMat,
      );
      rail.position.set(side * (width * 0.5 - 0.28), 0.55 + chassisH + cabinH + 0.2, cabinOffsetZ);
      bodyPivot.add(rail);
    }

    // Windshield (front = -Z)
    const windshield = new THREE.Mesh(
      new THREE.BoxGeometry(width - 0.36, cabinH * 0.68, 0.1),
      glassMat,
    );
    windshield.position.set(
      0,
      0.55 + chassisH + cabinH * 0.52,
      cabinOffsetZ - cabinLen * 0.5 - 0.02,
    );
    bodyPivot.add(windshield);

    // Rear window (+Z)
    const rearGlass = new THREE.Mesh(
      new THREE.BoxGeometry(width - 0.42, cabinH * 0.62, 0.1),
      glassMat,
    );
    rearGlass.position.set(
      0,
      0.55 + chassisH + cabinH * 0.52,
      cabinOffsetZ + cabinLen * 0.5 + 0.02,
    );
    bodyPivot.add(rearGlass);

    // 4 spinning wheels
    const wheelOffsets: Array<[number, number]> = [
      [-width * 0.5 - 0.06, -length * 0.3],
      [width * 0.5 + 0.06, -length * 0.3],
      [-width * 0.5 - 0.06, length * 0.3],
      [width * 0.5 + 0.06, length * 0.3],
    ];
    for (const [wx, wz] of wheelOffsets) {
      const wheel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.46, 0.46, 0.34, 12),
        wheelMat,
      );
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(wx, 0.46, wz);
      wheel.castShadow = true;

      const hub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22, 0.22, 0.37, 8),
        hubMat,
      );
      wheel.add(hub);

      bodyPivot.add(wheel);
      wheels.push(wheel);
    }

    // Brake lights (+Z rear)
    for (const side of [-1, 1]) {
      const brakeMat = new THREE.MeshStandardMaterial({
        color: 0x8b0000,
        emissive: 0xff1e1e,
        emissiveIntensity: 0.15,
        roughness: 0.25,
      });
      const light = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, 0.12), brakeMat);
      light.position.set(side * (width * 0.32), 0.92, length * 0.5 + 0.02);
      bodyPivot.add(light);
      brakeLightMats.push(brakeMat);
    }

    // Headlights & volumetric cones (-Z front)
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xfff8d6,
      emissive: 0xffe999,
      emissiveIntensity: 0.9,
      roughness: 0.2,
    });
    for (const side of [-1, 1]) {
      const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.2, 0.12), headMat);
      bulb.position.set(side * (width * 0.32), 0.92, -length * 0.5 - 0.02);
      bodyPivot.add(bulb);

      const coneGeom = new THREE.ConeGeometry(1.75, 7.2, 12, 1, true);
      coneGeom.translate(0, -3.6, 0);
      coneGeom.rotateX(Math.PI / 2); // point toward -Z
      const cone = new THREE.Mesh(coneGeom, coneMat);
      cone.position.set(side * (width * 0.32), 0.88, -length * 0.5 - 0.12);
      cone.visible = false;
      bodyPivot.add(cone);
      headlightCones.push(cone);
    }
  }

  buildVehicle(activeStyle);

  // Exhaust puff particle pool (rising white spheres from rear tailpipe)
  const exhaustGroup = new THREE.Group();
  root.add(exhaustGroup);
  const puffGeom = new THREE.SphereGeometry(0.24, 7, 7);
  const puffs: ExhaustPuff[] = [];
  for (let i = 0; i < 8; i += 1) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(puffGeom, mat);
    mesh.visible = false;
    exhaustGroup.add(mesh);
    puffs.push({ mesh, life: 0, maxLife: 0.7 + (i % 3) * 0.15, vy: 1.6 });
  }
  let puffSpawnAccum = 0;
  let nextPuffIdx = 0;

  // Floating comic `!` sprite
  const alertSprite = createAlertSprite();
  root.add(alertSprite);

  return {
    group: root,
    setStyle(style: CarStyle) {
      if (style !== activeStyle) {
        buildVehicle(style);
      }
    },
    update(pose: CarPoseState, mood: LightingMood, dtSec: number, elapsedSec: number) {
      const dt = Math.min(Math.max(dtSec, 0.001), 0.1);

      root.position.set(pose.x, 0, pose.z);
      // Local vehicle faces -Z; positive headingRad rotates clockwise from North (east = +PI/2)
      root.rotation.y = -pose.headingRad;

      // Suspension bounce + brake-dive pitch + turn roll
      bodyPivot.position.y = pose.bounceY;
      bodyPivot.rotation.x += (-pose.pitchRad - bodyPivot.rotation.x) * Math.min(1, dt * 10);
      bodyPivot.rotation.z += (pose.rollRad - bodyPivot.rotation.z) * Math.min(1, dt * 10);

      // Spin wheels proportional to speed
      const wheelAngularVel = (pose.speedKmh / 3.6) / 0.46;
      for (const w of wheels) {
        w.rotation.x -= wheelAngularVel * dt;
      }

      // Brake lights
      for (const bm of brakeLightMats) {
        bm.emissiveIntensity = pose.braking ? 2.8 : 0.12;
      }

      // Volumetric headlight cones in sunset / night
      const lightsOn = mood === "sunset" || mood === "night";
      coneMat.opacity = mood === "night" ? 0.28 : 0.14;
      for (const cone of headlightCones) {
        cone.visible = lightsOn;
      }

      // Exhaust puffs when accelerating or moving briskly
      const accelerating = pose.speedKmh > lastSpeed + 0.15 || pose.speedKmh > 12;
      lastSpeed = pose.speedKmh;
      if (accelerating && pose.hasGps) {
        puffSpawnAccum += dt;
        const interval = pose.speedKmh > 35 ? 0.1 : 0.18;
        if (puffSpawnAccum >= interval) {
          puffSpawnAccum = 0;
          const p = puffs[nextPuffIdx];
          nextPuffIdx = (nextPuffIdx + 1) % puffs.length;
          p.life = p.maxLife;
          p.mesh.visible = true;
          p.mesh.position.set(-0.55 + (Math.random() - 0.5) * 0.2, 0.5, 2.35);
          p.mesh.scale.setScalar(0.55);
        }
      }

      for (const p of puffs) {
        if (p.life <= 0) {
          p.mesh.visible = false;
          continue;
        }
        p.life -= dt;
        const progress = 1 - Math.max(0, p.life / p.maxLife);
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += 2.6 * dt;
        p.mesh.scale.setScalar(0.55 + progress * 1.45);
        const mat = p.mesh.material as THREE.MeshBasicMaterial;
        mat.opacity = (1 - progress) * 0.55;
      }

      // Comic `!` alert stays visible for 1.2s after a bumpAlert triggers
      if (pose.bumpAlert) {
        alertTimer = 1.2;
      } else if (alertTimer > 0) {
        alertTimer = Math.max(0, alertTimer - dt);
      }

      if (alertTimer > 0) {
        alertSprite.visible = true;
        const pop = Math.sin(elapsedSec * 14) * 0.18;
        alertSprite.position.y = 4.4 + pose.bounceY + Math.abs(pop) * 0.8;
        alertSprite.scale.setScalar(2.35 + pop);
      } else {
        alertSprite.visible = false;
      }
    },
    dispose() {
      clearBodyPivot();
      puffGeom.dispose();
      for (const p of puffs) {
        (p.mesh.material as THREE.Material).dispose();
      }
      const sm = alertSprite.material as THREE.SpriteMaterial;
      sm.map?.dispose();
      sm.dispose();
      wheelMat.dispose();
      hubMat.dispose();
      glassMat.dispose();
      rackMat.dispose();
      coneMat.dispose();
    },
  };
}
