import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { MiniSpeedometer } from "../components/MiniSpeedometer";
import type {
  AppSettings,
  EventPin,
  OsmCellData,
  TripDetail,
  TripSummary,
} from "../types/ipc";
import { findDefaultProjector, sampleCarTelemetry } from "./carPhysics";
import {
  createLightingRig,
  createPostProcessRig,
  MOOD_PALETTES,
  resolveLightingMood,
  updateLightingMood,
  type LightingMood,
} from "./lightingAndTiltShift";
import {
  buildCellGroup,
  createMeadowGroundTexture,
  disposeObject3D,
} from "./osmDioramaBuilder";
import { createOvercookedCar, type CarStyle } from "./overcookedCar";
import {
  buildActiveRouteRibbon,
  buildEventPinsGroup,
  buildStreetSignpostsGroup,
  buildWorldOverviewBoard,
} from "./pinsAndSignposts";
import { NavMap2D } from "./NavMap2D";
import type { NavMapStyle } from "./navMapMath";
import {
  cellKeyString,
  getCorridorCells,
  getLookaheadRouteCells,
  latLonToCell,
  type LocalProjector,
} from "./projection";
import {
  computeSmoothedRoadSnap,
  formatRoadClassLabel,
  type ProjectedRoad,
  type SnapOffset,
} from "./roadSnap";

export interface OvercookedViewportProps {
  tripDetail: TripDetail | null;
  allTrips: TripSummary[];
  currentTimeSec: number;
  playbackSpeed?: number;
  settings: AppSettings;
  mediaBaseUrl: string;
  mediaToken: string;
  requestOsmCell: (cellX: number, cellY: number) => Promise<OsmCellData>;
  onSeek: (tSec: number) => void;
  onSelectTrip: (tripId: string) => void;
  onCameraModeChange?: (mode: "isometric" | "arcade" | "overview") => void;
  onLightingMoodChange?: (mood: AppSettings["lightingMood"]) => void;
  onMapQualityChange?: (q: AppSettings["mapQuality"]) => void;
}

/**
 * Returns the first valid GPS sample for a trip (falling back to summary.overviewPath[0])
 * so OSM corridor streaming starts immediately even when t=0 is parked with GPS lost.
 */
export function getInitialStreamAnchor(
  detail: TripDetail | null,
): { lat: number; lon: number } | null {
  if (!detail) return null;
  for (const s of detail.gpsSamples) {
    if (s.valid && !(s.lat === 0 && s.lon === 0)) {
      return { lat: s.lat, lon: s.lon };
    }
  }
  const firstOverview = detail.summary.overviewPath?.[0];
  if (firstOverview && firstOverview.length >= 2) {
    const [lat, lon] = firstOverview;
    if (Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0)) {
      return { lat, lon };
    }
  }
  return null;
}

/**
 * Finds the timestamp of the next valid GPS fix strictly after `currentTimeSec`.
 */
export function findNextValidGpsTime(
  detail: TripDetail | null,
  currentTimeSec: number,
): number | null {
  if (!detail) return null;
  for (const s of detail.gpsSamples) {
    if (
      s.valid &&
      Number.isFinite(s.lat) &&
      Number.isFinite(s.lon) &&
      !(s.lat === 0 && s.lon === 0) &&
      s.tSec > currentTimeSec
    ) {
      return s.tSec;
    }
  }
  return null;
}

/**
 * Snaps the ground plane anchor to a fixed grid step around the car so
 * textured terrain stays centered beneath the vehicle on long drives.
 */
export function snapGroundAnchor(
  x: number,
  z: number,
  gridStep = 80,
): { x: number; z: number } {
  const step = gridStep > 0 ? gridStep : 80;
  return {
    x: Math.round(x / step) * step || 0,
    z: Math.round(z / step) * step || 0,
  };
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

const LIGHTING_ORDER: Array<{ id: AppSettings["lightingMood"]; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "day", label: "Day" },
  { id: "sunset", label: "Golden" },
  { id: "night", label: "Night" },
];

interface HoveredPinState {
  pin: EventPin;
  screenX: number;
  screenY: number;
}

function parseLocalHour(iso: string | undefined, offsetSec: number): number {
  if (!iso) return 12;
  const match = iso.match(/T(\d{2}):(\d{2}):?(\d{2})?/);
  if (!match) return 12;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = match[3] ? Number(match[3]) : 0;
  return h + m / 60 + (s + offsetSec) / 3600;
}

function buildMediaUrl(baseUrl: string, token: string, relPath: string | null): string | null {
  if (!relPath || !baseUrl || !token) return null;
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanRel = relPath.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  return `${cleanBase}/${token}/media/${cleanRel}`;
}

export const OvercookedViewport: React.FC<OvercookedViewportProps> = ({
  tripDetail,
  allTrips,
  currentTimeSec,
  playbackSpeed = 1,
  settings,
  mediaBaseUrl,
  mediaToken,
  requestOsmCell,
  onSeek,
  onSelectTrip,
  onCameraModeChange,
  onLightingMoodChange,
  onMapQualityChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [gpsLost, setGpsLost] = useState(false);
  const [showGpsLostCard, setShowGpsLostCard] = useState(false);
  const [inflightCount, setInflightCount] = useState(0);
  const [hoveredPin, setHoveredPin] = useState<HoveredPinState | null>(null);
  const [showRearPolaroid, setShowRearPolaroid] = useState(false);
  const [speedoHud, setSpeedoHud] = useState<{
    speedKmh: number;
    headingDeg: number;
    hasGps: boolean;
  }>({ speedKmh: 0, headingDeg: 0, hasGps: false });
  const [roadHud, setRoadHud] = useState<{
    name: string | null;
    roadClass: string | null;
    isBridge: boolean;
    isTunnel: boolean;
  }>({ name: null, roadClass: null, isBridge: false, isTunnel: false });
  const [navMapStyle, setNavMapStyle] = useState<NavMapStyle>("dark");
  const [navResetSignal, setNavResetSignal] = useState(0);
  const triggerCorridorStreamRef = useRef<((lat: number, lon: number) => void) | null>(null);
  const hadValidGpsRef = useRef(false);
  const gpsLostSinceRef = useRef<number | null>(null);

  // Keep latest props in refs so the rAF loop stays allocation-light without re-mounting WebGL
  const propsRef = useRef({
    tripDetail,
    allTrips,
    currentTimeSec,
    playbackSpeed,
    settings,
    requestOsmCell,
    onSeek,
    onSelectTrip,
    onCameraModeChange,
  });
  propsRef.current = {
    tripDetail,
    allTrips,
    currentTimeSec,
    playbackSpeed,
    settings,
    requestOsmCell,
    onSeek,
    onSelectTrip,
    onCameraModeChange,
  };

  // Camera orbit state controlled by pointer drag & wheel
  const orbitRef = useRef({
    yawOffset: 0,
    pitchOffset: 0,
    zoomScale: 1,
    dragging: false,
    moved: false,
    lastX: 0,
    lastY: 0,
    swoopTarget: new THREE.Vector3(),
    swoopCam: new THREE.Vector3(0, 56, 62),
    swoopProgress: 1,
  });

  // Scene refs for incremental updates
  const worldRef = useRef<{
    scene: THREE.Scene;
    activeGroup: THREE.Group;
    overviewGroup: THREE.Group;
    cellsGroup: THREE.Group;
    signpostsGroup: THREE.Group;
    groundMesh: THREE.Mesh;
    car: ReturnType<typeof createOvercookedCar>;
    projector: LocalProjector | null;
    loadedCells: Map<string, { data: OsmCellData; mood: LightingMood }>;
    projectedRoads: ProjectedRoad[];
    snapOffset: SnapOffset;
    inflightCells: Set<string>;
    signpostNames: Set<string>;
    activeTripId: string | null;
    activePinsGroup: THREE.Group | null;
    activeRibbonGroup: THREE.Group | null;
    currentMood: LightingMood;
    mapQuality: "full" | "lite";
    renderer: THREE.WebGLRenderer;
    lightingRig: ReturnType<typeof createLightingRig>;
  } | null>(null);

  // Main Three.js setup & disposal
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    const initialQuality: "full" | "lite" =
      propsRef.current.settings.mapQuality === "lite" ? "lite" : "full";
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(
      initialQuality === "lite" ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = initialQuality !== "lite";
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.5, 1600);
    camera.position.set(0, 56, 62);

    const initialMood = resolveLightingMood(
      propsRef.current.settings.lightingMood,
      parseLocalHour(
        propsRef.current.tripDetail?.summary.startLocalIso,
        propsRef.current.currentTimeSec,
      ),
    );
    const lightingRig = createLightingRig(scene, initialMood);
    scene.fog = initialQuality === "lite" ? null : lightingRig.fog;
    const postRig = createPostProcessRig(renderer, scene, camera);
    postRig.resize(width, height);

    // Car-anchored textured miniature tabletop ground plane
    const meadowTex = createMeadowGroundTexture(initialMood);
    meadowTex.repeat.set(30, 30);
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: meadowTex,
      roughness: 0.95,
      metalness: 0.0,
    });
    const groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), groundMat);
    groundMesh.rotation.x = -Math.PI / 2;
    groundMesh.position.y = -0.05;
    groundMesh.receiveShadow = true;
    scene.add(groundMesh);

    const activeGroup = new THREE.Group();
    const cellsGroup = new THREE.Group();
    const signpostsGroup = new THREE.Group();
    activeGroup.add(cellsGroup);
    activeGroup.add(signpostsGroup);
    scene.add(activeGroup);

    const overviewGroup = new THREE.Group();
    overviewGroup.visible = false;
    scene.add(overviewGroup);

    const car = createOvercookedCar(propsRef.current.settings.carStyle);
    activeGroup.add(car.group);

    worldRef.current = {
      scene,
      activeGroup,
      overviewGroup,
      cellsGroup,
      signpostsGroup,
      groundMesh,
      car,
      projector: null,
      loadedCells: new Map(),
      projectedRoads: [],
      snapOffset: { x: 0, z: 0 },
      inflightCells: new Set(),
      signpostNames: new Set(),
      activeTripId: null,
      activePinsGroup: null,
      activeRibbonGroup: null,
      currentMood: initialMood,
      mapQuality: initialQuality,
      renderer,
      lightingRig,
    };

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    const handleResize = () => {
      if (!containerRef.current) return;
      const w = Math.max(1, containerRef.current.clientWidth);
      const h = Math.max(1, containerRef.current.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      postRig.resize(w, h);
    };

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    const dom = renderer.domElement;

    const onPointerDown = (e: PointerEvent) => {
      orbitRef.current.dragging = true;
      orbitRef.current.moved = false;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = dom.getBoundingClientRect();
      if (orbitRef.current.dragging) {
        const dx = e.clientX - orbitRef.current.lastX;
        const dy = e.clientY - orbitRef.current.lastY;
        if (Math.hypot(dx, dy) > 2) {
          orbitRef.current.moved = true;
        }
        orbitRef.current.lastX = e.clientX;
        orbitRef.current.lastY = e.clientY;
        orbitRef.current.yawOffset -= dx * 0.0065;
        orbitRef.current.pitchOffset = Math.max(
          -0.35,
          Math.min(0.45, orbitRef.current.pitchOffset + dy * 0.004),
        );
        return;
      }

      // Hover raycast against active EventPins, then route ribbon
      const world = worldRef.current;
      if (!world || propsRef.current.settings.cameraMode === "overview") {
        setHoveredPin(null);
        return;
      }

      pointerNdc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      if (world.activePinsGroup) {
        const hits = raycaster.intersectObjects(world.activePinsGroup.children, true);
        const pinHit = hits.find((h) => h.object.userData?.eventPin);
        if (pinHit) {
          const pin = pinHit.object.userData.eventPin as EventPin;
          dom.style.cursor = "pointer";
          setHoveredPin({
            pin,
            screenX: e.clientX - rect.left,
            screenY: e.clientY - rect.top,
          });
          return;
        }
      }

      setHoveredPin(null);
      if (world.activeRibbonGroup) {
        const ribbonHits = raycaster.intersectObjects(world.activeRibbonGroup.children, true);
        const ribbonHit = ribbonHits.find((h) => h.object.userData?.isRouteRibbon);
        dom.style.cursor = ribbonHit ? "pointer" : "grab";
      } else {
        dom.style.cursor = "grab";
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const wasClick = !orbitRef.current.moved;
      orbitRef.current.dragging = false;
      if (!wasClick) return;

      const world = worldRef.current;
      if (!world) return;
      const rect = dom.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);

      if (propsRef.current.settings.cameraMode === "overview") {
        const hits = raycaster.intersectObjects(world.overviewGroup.children, true);
        const tripHit = hits.find((h) => h.object.userData?.tripId);
        if (tripHit) {
          const tripId = tripHit.object.userData.tripId as string;
          orbitRef.current.swoopProgress = 0;
          propsRef.current.onSelectTrip(tripId);
          propsRef.current.onCameraModeChange?.("isometric");
        }
        return;
      }

      if (world.activePinsGroup) {
        const hits = raycaster.intersectObjects(world.activePinsGroup.children, true);
        const pinHit = hits.find((h) => h.object.userData?.eventPin);
        if (pinHit) {
          const pin = pinHit.object.userData.eventPin as EventPin;
          propsRef.current.onSeek(pin.tSec);
          return;
        }
      }

      if (world.activeRibbonGroup) {
        const ribbonHits = raycaster.intersectObjects(world.activeRibbonGroup.children, true);
        const ribbonHit = ribbonHits.find((h) => h.object.userData?.isRouteRibbon);
        if (ribbonHit) {
          const nearest = world.activeRibbonGroup.userData.findNearestTimeSec?.(
            ribbonHit.point.x,
            ribbonHit.point.z,
          ) as number | null | undefined;
          if (typeof nearest === "number" && Number.isFinite(nearest)) {
            propsRef.current.onSeek(nearest);
          }
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      orbitRef.current.zoomScale = Math.max(
        0.45,
        Math.min(2.6, orbitRef.current.zoomScale + e.deltaY * 0.001),
      );
    };

    dom.style.cursor = "grab";
    dom.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    dom.addEventListener("wheel", onWheel, { passive: false });

    let rafId = 0;
    let lastTimeMs = performance.now();
    let lastRenderMs = 0;
    let lastCellCheckMs = 0;
    let disposed = false;

    const triggerCorridorStream = (lat: number, lon: number) => {
      const world = worldRef.current;
      if (!world || !world.projector) return;
      const MAX_INFLIGHT = 4;
      const speed = propsRef.current.playbackSpeed ?? 1;
      const quality: "full" | "lite" =
        propsRef.current.settings.mapQuality === "lite" ? "lite" : "full";
      const detail = propsRef.current.tripDetail;

      // Prioritize: 1) current cell, 2) lookahead route cells, 3) side ring cells (only full & <4x)
      const orderedCells: Array<{ cellX: number; cellY: number }> = [];
      const seenKeys = new Set<string>();
      const pushCell = (c: { cellX: number; cellY: number }) => {
        const k = cellKeyString(c.cellX, c.cellY);
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          orderedCells.push(c);
        }
      };

      pushCell(latLonToCell(lat, lon));
      if (detail && detail.gpsSamples.length > 0) {
        const lookahead = getLookaheadRouteCells(
          detail.gpsSamples,
          propsRef.current.currentTimeSec,
          speed,
          speed >= 4 ? 6 : 3,
        );
        for (const c of lookahead) pushCell(c);
      }
      if (quality === "full" && speed < 4) {
        for (const c of getCorridorCells(lat, lon, 1)) pushCell(c);
      }

      const fallbackRoutePts: [number, number][] = (
        detail?.summary.overviewPath ?? []
      ).map(([la, lo]) => [la, lo]);

      for (const { cellX, cellY } of orderedCells) {
        if (world.inflightCells.size >= MAX_INFLIGHT) break;
        const key = cellKeyString(cellX, cellY);
        if (world.loadedCells.has(key) || world.inflightCells.has(key)) continue;
        world.inflightCells.add(key);
        setInflightCount(world.inflightCells.size);

        const activeTripId = world.activeTripId;
        propsRef.current
          .requestOsmCell(cellX, cellY)
          .then((data) => {
            if (disposed || !worldRef.current) return;
            const w = worldRef.current;
            w.inflightCells.delete(key);
            setInflightCount(w.inflightCells.size);
            if (w.activeTripId !== activeTripId || !w.projector) return;

            w.loadedCells.set(key, { data, mood: w.currentMood });
            if (data.offlineFallback) {
              setOfflineMode(true);
            }

            const effectiveQuality: "full" | "lite" =
              (propsRef.current.playbackSpeed ?? 1) >= 4 ? "lite" : w.mapQuality;
            const cellGroup = buildCellGroup(
              data,
              w.projector,
              fallbackRoutePts,
              w.currentMood,
              effectiveQuality,
            );
            cellGroup.userData.cellKey = key;
            cellGroup.userData.popStartSec = -1;
            cellGroup.userData.popDone = false;
            cellGroup.scale.y = 0.01;
            w.cellsGroup.add(cellGroup);

            if (data.roads.length > 0) {
              for (let idx = 0; idx < data.roads.length; idx += 1) {
                const road = data.roads[idx];
                if (road.points.length >= 2) {
                  w.projectedRoads.push({
                    id: `${key}:${idx}`,
                    name: road.name,
                    points: road.points.map(([rLat, rLon]) =>
                      w.projector!.latLonToMeters(rLat, rLon),
                    ),
                    widthM: Math.max(4.5, Math.min(18, road.widthM || 7.5)),
                    roadClass: road.class,
                    isBridge: road.isBridge,
                    isTunnel: road.isTunnel,
                    layer: road.layer,
                  });
                }
              }
              const signs = buildStreetSignpostsGroup(
                data.roads,
                w.projector,
                w.signpostNames,
              );
              w.signpostsGroup.add(signs);
            }
          })
          .catch(() => {
            if (worldRef.current) {
              worldRef.current.inflightCells.delete(key);
              setInflightCount(worldRef.current.inflightCells.size);
            }
            setOfflineMode(true);
          });
      }
    };
    triggerCorridorStreamRef.current = triggerCorridorStream;

    const desiredTarget = new THREE.Vector3();
    const desiredCam = new THREE.Vector3();
    const lookTarget = new THREE.Vector3();

    const animate = (nowMs: number) => {
      rafId = requestAnimationFrame(animate);
      if (propsRef.current.settings.mapQuality === "2d") {
        lastTimeMs = nowMs;
        return;
      }
      const isLite = propsRef.current.settings.mapQuality === "lite";
      if (isLite && nowMs - lastRenderMs < 33) {
        return;
      }
      lastRenderMs = nowMs;

      const dtSec = Math.min(0.1, (nowMs - lastTimeMs) / 1000);
      lastTimeMs = nowMs;
      const elapsedSec = nowMs / 1000;

      const world = worldRef.current;
      if (!world) return;

      const { tripDetail: detail, currentTimeSec: tSec, settings: cfg } = propsRef.current;
      const isOverview = cfg.cameraMode === "overview";

      world.activeGroup.visible = !isOverview;
      world.overviewGroup.visible = isOverview;

      // Update lighting mood if changed
      const mood = resolveLightingMood(
        cfg.lightingMood,
        parseLocalHour(detail?.summary.startLocalIso, tSec),
      );
      if (mood !== world.currentMood) {
        world.currentMood = mood;
        updateLightingMood(world.lightingRig, world.scene, mood);
        const nextMeadow = createMeadowGroundTexture(mood);
        nextMeadow.repeat.set(30, 30);
        const gMat = world.groundMesh.material as THREE.MeshStandardMaterial;
        gMat.map = nextMeadow;
        gMat.color.setHex(0xffffff);
        gMat.needsUpdate = true;
      }

      // Sync car style
      const style: CarStyle =
        cfg.carStyle === "suv" || cfg.carStyle === "hatch" ? cfg.carStyle : "van";
      world.car.setStyle(style);

      if (isOverview) {
        const z = orbitRef.current.zoomScale;
        const yaw = orbitRef.current.yawOffset;
        desiredTarget.set(0, 0, 0);
        desiredCam.set(
          Math.sin(yaw) * 210 * z,
          (185 + orbitRef.current.pitchOffset * 120) * z,
          Math.cos(yaw) * 210 * z,
        );
        camera.position.lerp(desiredCam, Math.min(1, dtSec * 5));
        lookTarget.lerp(desiredTarget, Math.min(1, dtSec * 6));
        camera.lookAt(lookTarget);
      } else if (detail && world.projector) {
        const rawPose = sampleCarTelemetry(detail, tSec, cfg.bumpThresholdG, world.projector);
        world.snapOffset = computeSmoothedRoadSnap(
          rawPose,
          world.projectedRoads,
          world.snapOffset,
          dtSec,
        );
        const snappedY = world.snapOffset.y ?? 0.08;
        const pose = {
          ...rawPose,
          x: rawPose.x + world.snapOffset.x,
          z: rawPose.z + world.snapOffset.z,
          y: snappedY,
          inTunnel: Boolean(world.snapOffset.isTunnel),
        };
        const nextRoadName = world.snapOffset.roadName ?? null;
        const nextRoadClass = world.snapOffset.roadClass ?? null;
        const nextIsBridge = Boolean(world.snapOffset.isBridge);
        const nextIsTunnel = Boolean(world.snapOffset.isTunnel);
        setRoadHud((prev) =>
          prev.name === nextRoadName &&
          prev.roadClass === nextRoadClass &&
          prev.isBridge === nextIsBridge &&
          prev.isTunnel === nextIsTunnel
            ? prev
            : {
                name: nextRoadName,
                roadClass: nextRoadClass,
                isBridge: nextIsBridge,
                isTunnel: nextIsTunnel,
              },
        );
        setGpsLost((prev) => (prev === !pose.hasGps ? prev : !pose.hasGps));
        const roundedSpeed = Math.round(rawPose.speedKmh);
        const headingDeg =
          ((Math.round((rawPose.headingRad * 180) / Math.PI) % 360) + 360) % 360;
        setSpeedoHud((prev) =>
          prev.hasGps === rawPose.hasGps &&
          prev.speedKmh === roundedSpeed &&
          Math.abs(prev.headingDeg - headingDeg) < 2
            ? prev
            : { speedKmh: roundedSpeed, headingDeg, hasGps: rawPose.hasGps },
        );
        if (pose.hasGps) {
          hadValidGpsRef.current = true;
          gpsLostSinceRef.current = null;
          setShowGpsLostCard((prev) => (prev ? false : prev));
        } else if (!hadValidGpsRef.current) {
          setShowGpsLostCard((prev) => (prev ? prev : true));
        } else {
          if (gpsLostSinceRef.current === null) {
            gpsLostSinceRef.current = nowMs;
          }
          if (nowMs - gpsLostSinceRef.current > 3000) {
            setShowGpsLostCard((prev) => (prev ? prev : true));
          }
        }
        world.car.update(pose, mood, dtSec, elapsedSec);

        // Keep textured ground plane anchored under the car on long drives
        const snappedGround = snapGroundAnchor(pose.x, pose.z);
        world.groundMesh.position.set(snappedGround.x, -0.05, snappedGround.z);

        // Update active route ribbon progress (dim upcoming vs brighten driven)
        world.activeRibbonGroup?.userData.updateProgress?.(tSec);

        // Animate newly added OSM cells with bouncy easeOutBack pop-in
        for (const cellGroup of world.cellsGroup.children) {
          if (cellGroup.userData.popDone) continue;
          let startSec = cellGroup.userData.popStartSec as number | undefined;
          if (startSec === undefined || startSec < 0) {
            startSec = elapsedSec;
            cellGroup.userData.popStartSec = startSec;
          }
          const t = Math.min(1, Math.max(0, (elapsedSec - startSec) / 0.45));
          if (t >= 1) {
            cellGroup.scale.y = 1;
            cellGroup.userData.popDone = true;
          } else {
            cellGroup.scale.y = Math.max(0.01, easeOutBack(t));
          }
        }

        // Keep shadow frustum anchored around the car
        world.lightingRig.sun.target.position.set(pose.x, 0, pose.z);
        const sunOffset = MOOD_PALETTES[mood].sunPos;
        world.lightingRig.sun.position.set(
          pose.x + sunOffset[0],
          sunOffset[1],
          pose.z + sunOffset[2],
        );

        // Periodically stream prioritized OSM corridor + lookahead cells around the car
        const checkIntervalMs = (propsRef.current.playbackSpeed ?? 1) >= 4 ? 250 : 500;
        if (nowMs - lastCellCheckMs > checkIntervalMs && pose.hasGps) {
          lastCellCheckMs = nowMs;
          const ll = world.projector.metersToLatLon(pose.x, pose.z);
          triggerCorridorStream(ll.lat, ll.lon);
        }

        // Bounce event pin flags gently
        if (world.activePinsGroup) {
          for (const child of world.activePinsGroup.children) {
            const phase = (child.userData?.phase as number) || 0;
            child.position.y = 0.2 + Math.abs(Math.sin(elapsedSec * 3.2 + phase)) * 0.65;
          }
        }

        // Distance-cull wooden street-name signposts
        for (const chunk of world.signpostsGroup.children) {
          for (const sign of chunk.children) {
            const d = Math.hypot(sign.position.x - pose.x, sign.position.z - pose.z);
            sign.visible = d < 165;
          }
        }

        // Camera framing
        const z = orbitRef.current.zoomScale;
        const yaw = orbitRef.current.yawOffset;
        desiredTarget.set(pose.x, snappedY + 1.5, pose.z);

        if (cfg.cameraMode === "arcade") {
          const behindDist = 26 * z;
          const camYaw = -pose.headingRad + yaw;
          desiredCam.set(
            pose.x + Math.sin(camYaw) * behindDist,
            (13.5 + orbitRef.current.pitchOffset * 18) * z,
            pose.z + Math.cos(camYaw) * behindDist,
          );
        } else {
          // Overcooked tilted isometric chase cam
          const dist = 58 * z;
          desiredCam.set(
            pose.x + Math.sin(yaw) * dist,
            (52 + orbitRef.current.pitchOffset * 40) * z,
            pose.z + Math.cos(yaw) * dist,
          );
        }

        const lerpRate = orbitRef.current.swoopProgress < 1 ? 3.2 : 6.5;
        if (orbitRef.current.swoopProgress < 1) {
          orbitRef.current.swoopProgress = Math.min(
            1,
            orbitRef.current.swoopProgress + dtSec * 1.4,
          );
        }
        camera.position.lerp(desiredCam, Math.min(1, dtSec * lerpRate));
        lookTarget.lerp(desiredTarget, Math.min(1, dtSec * 7.5));
        camera.lookAt(lookTarget);
      }

      if (cfg.tiltShiftEnabled && !isLite) {
        postRig.composer.render();
      } else {
        renderer.render(scene, camera);
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      triggerCorridorStreamRef.current = null;
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      dom.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      dom.removeEventListener("wheel", onWheel);

      car.dispose();
      disposeObject3D(cellsGroup);
      disposeObject3D(signpostsGroup);
      disposeObject3D(overviewGroup);
      if (worldRef.current?.activePinsGroup) {
        disposeObject3D(worldRef.current.activePinsGroup);
      }
      if (worldRef.current?.activeRibbonGroup) {
        disposeObject3D(worldRef.current.activeRibbonGroup);
      }
      groundMesh.geometry.dispose();
      groundMat.dispose();
      postRig.dispose();
      renderer.dispose();
      if (dom.parentNode === container) {
        container.removeChild(dom);
      }
      worldRef.current = null;
    };
  }, []);

  // Rebuild trip-specific geometry when active trip changes
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;

    const tripId = tripDetail?.summary.id ?? null;
    if (tripId === world.activeTripId) return;

    // Clear old cells, ribbon, pins, and signposts
    disposeObject3D(world.cellsGroup);
    world.cellsGroup.clear();
    disposeObject3D(world.signpostsGroup);
    world.signpostsGroup.clear();
    world.loadedCells.clear();
    world.projectedRoads = [];
    world.snapOffset = { x: 0, z: 0 };
    world.inflightCells.clear();
    setInflightCount(0);
    world.signpostNames.clear();
    setOfflineMode(false);
    setHoveredPin(null);
    setRoadHud({ name: null, roadClass: null, isBridge: false, isTunnel: false });
    hadValidGpsRef.current = false;
    gpsLostSinceRef.current = null;
    setShowGpsLostCard(false);

    if (world.activeRibbonGroup) {
      disposeObject3D(world.activeRibbonGroup);
      world.activeGroup.remove(world.activeRibbonGroup);
      world.activeRibbonGroup = null;
    }
    if (world.activePinsGroup) {
      disposeObject3D(world.activePinsGroup);
      world.activeGroup.remove(world.activePinsGroup);
      world.activePinsGroup = null;
    }

    world.activeTripId = tripId;
    if (!tripDetail) {
      world.projector = null;
      return;
    }

    const projector = findDefaultProjector(tripDetail);
    world.projector = projector;

    const ribbon = buildActiveRouteRibbon(tripDetail, projector);
    ribbon.position.y = 0.10;
    world.activeRibbonGroup = ribbon;
    world.activeGroup.add(ribbon);

    const pins = buildEventPinsGroup(tripDetail.eventPins, projector);
    world.activePinsGroup = pins;
    world.activeGroup.add(pins);

    // Smooth camera swoop when switching trips
    orbitRef.current.swoopProgress = 0;

    // Immediately stream initial 3×3 OSM corridor around first valid GPS coordinate
    // even if t=0 is parked with GPS Signal Lost
    const anchor = getInitialStreamAnchor(tripDetail);
    if (anchor) {
      triggerCorridorStreamRef.current?.(anchor.lat, anchor.lon);
    }
  }, [tripDetail]);

  // Rebuild loaded cell meshes & renderer quality settings when mapQuality toggles
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    if (settings.mapQuality === "2d") return;

    const nextQuality: "full" | "lite" =
      settings.mapQuality === "lite" ? "lite" : "full";
    if (nextQuality === world.mapQuality) return;
    world.mapQuality = nextQuality;

    world.renderer.setPixelRatio(
      nextQuality === "lite" ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    world.renderer.shadowMap.enabled = nextQuality !== "lite";
    world.renderer.shadowMap.needsUpdate = true;
    world.scene.fog = nextQuality === "lite" ? null : world.lightingRig.fog;

    disposeObject3D(world.cellsGroup);
    world.cellsGroup.clear();

    if (world.projector) {
      const fallbackRoutePts: [number, number][] = (
        propsRef.current.tripDetail?.summary.overviewPath ?? []
      ).map(([la, lo]) => [la, lo]);

      for (const [key, entry] of world.loadedCells.entries()) {
        const cellGroup = buildCellGroup(
          entry.data,
          world.projector,
          fallbackRoutePts,
          world.currentMood,
          nextQuality,
        );
        cellGroup.userData.cellKey = key;
        cellGroup.userData.popStartSec = -1;
        cellGroup.userData.popDone = true;
        cellGroup.scale.y = 1;
        world.cellsGroup.add(cellGroup);
      }
    }

    if (nextQuality === "full") {
      const anchor = getInitialStreamAnchor(propsRef.current.tripDetail);
      if (anchor) {
        triggerCorridorStreamRef.current?.(anchor.lat, anchor.lon);
      }
    }
  }, [settings.mapQuality]);

  // Rebuild World Overview regional board when trips list or active trip changes
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    disposeObject3D(world.overviewGroup);
    world.overviewGroup.clear();
    const board = buildWorldOverviewBoard(allTrips, tripDetail?.summary.id ?? null);
    world.overviewGroup.add(board);
  }, [allTrips, tripDetail?.summary.id]);

  // Low-priority background corridor pre-warmer for active trip overviewPath
  useEffect(() => {
    const overviewPath = tripDetail?.summary.overviewPath;
    if (!tripDetail || !overviewPath || overviewPath.length === 0) return;

    const seen = new Set<string>();
    const queue: Array<{ cellX: number; cellY: number }> = [];
    for (const pt of overviewPath) {
      if (queue.length >= 24) break;
      const [lat, lon] = pt;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
      const cell = latLonToCell(lat, lon);
      const key = cellKeyString(cell.cellX, cell.cellY);
      if (!seen.has(key)) {
        seen.add(key);
        queue.push(cell);
      }
    }
    if (queue.length === 0) return;

    let cancelled = false;
    let timerId: number | null = null;
    let idx = 0;

    const pump = () => {
      if (cancelled || idx >= queue.length) return;
      const w = worldRef.current;
      if (!w || w.inflightCells.size > 0) {
        timerId = window.setTimeout(pump, 900);
        return;
      }
      while (idx < queue.length) {
        const next = queue[idx];
        const key = cellKeyString(next.cellX, next.cellY);
        if (!w.loadedCells.has(key) && !w.inflightCells.has(key)) {
          idx += 1;
          void propsRef.current
            .requestOsmCell(next.cellX, next.cellY)
            .catch(() => {
              // Ignore background pre-warm errors; foreground streamer retries on demand
            })
            .finally(() => {
              if (!cancelled) {
                timerId = window.setTimeout(pump, 900);
              }
            });
          return;
        }
        idx += 1;
      }
    };

    timerId = window.setTimeout(pump, 900);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripDetail?.summary.id]);

  const polaroidFrontUrl = useMemo(
    () =>
      hoveredPin
        ? buildMediaUrl(mediaBaseUrl, mediaToken, hoveredPin.pin.frontPhotoRelPath)
        : null,
    [hoveredPin, mediaBaseUrl, mediaToken],
  );
  const polaroidRearUrl = useMemo(
    () =>
      hoveredPin
        ? buildMediaUrl(mediaBaseUrl, mediaToken, hoveredPin.pin.rearPhotoRelPath)
        : null,
    [hoveredPin, mediaBaseUrl, mediaToken],
  );
  const activePolaroidUrl = showRearPolaroid && polaroidRearUrl ? polaroidRearUrl : polaroidFrontUrl;
  const activeLightingIdx = Math.max(
    0,
    LIGHTING_ORDER.findIndex((item) => item.id === settings.lightingMood),
  );
  const activeLightingLabel = LIGHTING_ORDER[activeLightingIdx]?.label ?? "Auto";

  // Keep MiniSpeedometer & GPS Lost state live while 3D WebGL loop is paused in 2D mode
  useEffect(() => {
    if (settings.mapQuality !== "2d") return;
    if (!tripDetail || tripDetail.gpsSamples.length === 0) {
      setSpeedoHud((prev) =>
        !prev.hasGps && prev.speedKmh === 0 ? prev : { speedKmh: 0, headingDeg: 0, hasGps: false },
      );
      setGpsLost(true);
      setShowGpsLostCard(Boolean(tripDetail));
      return;
    }
    const samples = tripDetail.gpsSamples;
    let lo = 0;
    let hi = samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (samples[mid].tSec <= currentTimeSec) lo = mid;
      else hi = mid - 1;
    }
    const s = samples[lo];
    const nextSpeed = s.valid ? Math.round(s.speedKmh) : 0;
    const nextHeading = s.valid ? Math.round(s.headingDeg) : 0;
    setSpeedoHud((prev) =>
      prev.hasGps === s.valid && prev.speedKmh === nextSpeed && prev.headingDeg === nextHeading
        ? prev
        : { speedKmh: nextSpeed, headingDeg: nextHeading, hasGps: s.valid },
    );
    setGpsLost(!s.valid);
    setShowGpsLostCard(!s.valid);
  }, [settings.mapQuality, tripDetail, currentTimeSec]);

  const handleResetView = () => {
    orbitRef.current.yawOffset = 0;
    orbitRef.current.pitchOffset = 0;
    orbitRef.current.zoomScale = 1;
    orbitRef.current.swoopProgress = 0;
    setNavResetSignal((n) => n + 1);
  };

  const handleCycleLighting = () => {
    const next = LIGHTING_ORDER[(activeLightingIdx + 1) % LIGHTING_ORDER.length];
    onLightingMoodChange?.(next.id);
  };

  const is2D = settings.mapQuality === "2d";

  return (
    <div className="group/map relative h-full w-full overflow-hidden select-none bg-[#090c11]">
      <div ref={containerRef} className="h-full w-full" />

      {is2D && (
        <NavMap2D
          tripDetail={tripDetail}
          currentTimeSec={currentTimeSec}
          style={navMapStyle}
          onStyleChange={setNavMapStyle}
          onSeek={onSeek}
          resetSignal={navResetSignal}
          showRecenter={false}
        />
      )}

      {/* Subtle status corner badges (bottom-right so top quick HUD never overlaps) */}
      <div className="pointer-events-none absolute bottom-3 right-3 z-10 flex flex-col items-end gap-1.5">
        {!is2D && settings.cameraMode !== "overview" && (roadHud.name || roadHud.roadClass) && (() => {
          const classLabel = formatRoadClassLabel(roadHud.roadClass);
          return (
            <div className="flex max-w-[calc(100%-156px)] sm:max-w-[260px] items-center gap-1.5 rounded-full border border-white/10 bg-[#090b0f]/80 px-2.5 py-1 text-[11px] font-medium text-zinc-100 shadow backdrop-blur-md">
              <span className="truncate font-semibold">{roadHud.name || "Unnamed Road"}</span>
              {classLabel && (
                <span className="shrink-0 text-zinc-400">· {classLabel}</span>
              )}
              {roadHud.isBridge && (
                <span className="shrink-0 rounded-full bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                  Bridge
                </span>
              )}
              {roadHud.isTunnel && (
                <span className="shrink-0 rounded-full bg-sky-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                  Tunnel
                </span>
              )}
            </div>
          );
        })()}
        {!is2D && inflightCount > 0 && settings.cameraMode !== "overview" && (
          <div className="flex items-center gap-1.5 rounded-full border border-sky-400/30 bg-[#090b0f]/80 px-2.5 py-1 text-[11px] font-medium tracking-wide text-sky-200 shadow backdrop-blur-md">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-300 motion-reduce:animate-none" />
            Streaming OSM tiles...
          </div>
        )}
        {!is2D && offlineMode && settings.cameraMode !== "overview" && (
          <div className="rounded-full border border-amber-400/30 bg-[#090b0f]/80 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-amber-200 shadow backdrop-blur-md">
            Offline Map Mode
          </div>
        )}
        {gpsLost && !showGpsLostCard && settings.cameraMode !== "overview" && (
          <div className="rounded-full border border-rose-400/40 bg-[#090b0f]/80 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-rose-200 shadow backdrop-blur-md">
            GPS Signal Lost
          </div>
        )}
      </div>

      {/* Unified frosted map HUD dock (top-right, dims slightly when idle) */}
      <div className="cockpit-dock absolute right-2.5 top-2.5 z-10 flex max-w-[calc(100%-20px)] flex-wrap items-center justify-end gap-1 rounded-full px-1.5 py-1 text-[11px] font-medium text-zinc-200 opacity-85 transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100 group-hover/map:opacity-100">
        {!is2D && (
          <>
            <div role="group" aria-label="Camera mode" className="flex items-center gap-1">
              {(
                [
                  { id: "isometric", label: "Iso" },
                  { id: "arcade", label: "Arcade" },
                  { id: "overview", label: "Overview" },
                ] as const
              ).map((mode) => {
                const active = settings.cameraMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onCameraModeChange?.(mode.id)}
                    title={mode.id === "overview" ? "Overview camera" : `${mode.label} camera`}
                    className={`rounded-full px-2 py-0.5 transition ${
                      active
                        ? "bg-amber-400 font-semibold text-zinc-950 shadow-sm"
                        : "text-zinc-200 hover:bg-white/10"
                    }`}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>

            <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
          </>
        )}

        <button
          type="button"
          onClick={handleResetView}
          title={is2D ? "Re-center & reset zoom" : "Reset camera angle & zoom"}
          className="rounded-full px-2 py-0.5 text-zinc-200 transition hover:bg-white/10"
        >
          {is2D ? "Re-center" : "Reset"}
        </button>

        {!is2D && onLightingMoodChange && (
          <button
            type="button"
            onClick={handleCycleLighting}
            aria-label={`Lighting mood: ${activeLightingLabel}. Click to cycle`}
            title="Cycle lighting mood (Auto / Day / Golden / Night)"
            className="rounded-full px-2 py-0.5 text-amber-200 transition hover:bg-white/10"
          >
            {activeLightingLabel}
          </button>
        )}

        <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />

        <div role="group" aria-label="Map quality" className="flex items-center gap-1">
          {(
            [
              { id: "full", label: "Full" },
              { id: "lite", label: "Lite" },
              { id: "2d", label: "2D" },
            ] as const
          ).map((q) => {
            const active = (settings.mapQuality ?? "full") === q.id;
            return (
              <button
                key={q.id}
                type="button"
                aria-pressed={active}
                onClick={() => onMapQualityChange?.(q.id)}
                title={
                  q.id === "2d"
                    ? "2D dark navigation / satellite map"
                    : q.id === "lite"
                      ? "Lite 3D mode (flat footprints, 30 fps, 1 cell)"
                      : "Full 3D diorama mode"
                }
                className={`rounded-full px-2 py-0.5 transition ${
                  active
                    ? "bg-amber-400 font-semibold text-zinc-950 shadow-sm"
                    : "text-zinc-200 hover:bg-white/10"
                }`}
              >
                {q.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Overview hint badge */}
      {settings.cameraMode === "overview" && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-white/10 bg-zinc-950/85 px-3.5 py-1 text-xs font-medium text-amber-100 backdrop-blur-sm">
          Click a stage flag to dive into that trip
        </div>
      )}

      {/* Mini speedometer HUD (bottom-left, hidden in Overview & Cinema corner mini-map) */}
      {tripDetail &&
        settings.cameraMode !== "overview" &&
        settings.layout !== "cinema" && (
          <div className="pointer-events-none absolute bottom-3 left-3 z-10">
            <MiniSpeedometer
              speedKmh={speedoHud.speedKmh}
              headingDeg={speedoHud.headingDeg}
              hasGps={speedoHud.hasGps}
            />
          </div>
        )}

      {/* Soft-blur GPS Lost overlay (immediate on initial no-fix or >3s mid-trip loss) */}
      {showGpsLostCard && settings.cameraMode !== "overview" && tripDetail && (() => {
        const nextFixSec = findNextValidGpsTime(tripDetail, currentTimeSec);
        return (
          <div className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center bg-zinc-950/35 backdrop-blur-[2px]">
            <div
              role="status"
              aria-live="polite"
              className="pointer-events-auto flex max-w-[240px] flex-col items-center gap-2 rounded-2xl border border-white/10 bg-zinc-950/90 px-4 py-3.5 text-center shadow-2xl"
            >
              {nextFixSec !== null && (
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-zinc-600 border-t-amber-400 motion-reduce:animate-none" />
              )}
              <div className="text-xs font-semibold text-amber-200">
                {nextFixSec !== null ? "Acquiring GPS Signal..." : "GPS Signal Lost"}
              </div>
              <p className="text-[11px] leading-snug text-zinc-300">
                {nextFixSec !== null
                  ? "No valid fix at this timestamp yet."
                  : "No further GPS fixes in this trip."}
              </p>
              {nextFixSec !== null && (
                <button
                  type="button"
                  onClick={() => onSeek(nextFixSec)}
                  className="mt-0.5 rounded-full bg-amber-400 px-3 py-1 text-[11px] font-bold text-zinc-950 shadow transition hover:bg-amber-300"
                >
                  Jump to next GPS fix
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* Polaroid EventPin hover preview */}
      {hoveredPin && activePolaroidUrl && settings.cameraMode !== "overview" && (() => {
        const w = containerRef.current?.clientWidth ?? 640;
        const h = containerRef.current?.clientHeight ?? 480;
        const left = Math.min(Math.max(8, hoveredPin.screenX - 88), Math.max(8, w - 184));
        const top =
          hoveredPin.screenY - 160 < 8
            ? Math.min(Math.max(8, hoveredPin.screenY + 18), Math.max(8, h - 148))
            : Math.max(8, hoveredPin.screenY - 160);
        return (
          <div
            className="absolute z-20 w-44 rounded-lg bg-[#fffdf7] p-1.5 pb-2.5 shadow-2xl border border-amber-900/15"
            style={{ left, top }}
          >
            <img
              src={activePolaroidUrl}
              alt={hoveredPin.pin.label}
              className="h-24 w-full rounded object-cover bg-slate-200"
            />
            <div className="mt-1 flex items-center justify-between gap-1 px-0.5">
              <span className="truncate text-[11px] font-bold text-slate-800">
                {hoveredPin.pin.label}
              </span>
              {polaroidRearUrl && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowRearPolaroid((v) => !v);
                  }}
                  className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold text-amber-100 hover:bg-slate-700"
                >
                  {showRearPolaroid ? "Front" : "Rear"}
                </button>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
