import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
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
import { buildCellGroup, disposeObject3D } from "./osmDioramaBuilder";
import { createOvercookedCar, type CarStyle } from "./overcookedCar";
import {
  buildActiveRouteRibbon,
  buildEventPinsGroup,
  buildStreetSignpostsGroup,
  buildWorldOverviewBoard,
} from "./pinsAndSignposts";
import { cellKeyString, getCorridorCells, type LocalProjector } from "./projection";

export interface OvercookedViewportProps {
  tripDetail: TripDetail | null;
  allTrips: TripSummary[];
  currentTimeSec: number;
  settings: AppSettings;
  mediaBaseUrl: string;
  mediaToken: string;
  requestOsmCell: (cellX: number, cellY: number) => Promise<OsmCellData>;
  onSeek: (tSec: number) => void;
  onSelectTrip: (tripId: string) => void;
  onCameraModeChange?: (mode: "isometric" | "arcade" | "overview") => void;
}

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
  const cleanRel = relPath.replace(/^\/+/, "");
  return `${cleanBase}/${token}/media/${cleanRel}`;
}

export const OvercookedViewport: React.FC<OvercookedViewportProps> = ({
  tripDetail,
  allTrips,
  currentTimeSec,
  settings,
  mediaBaseUrl,
  mediaToken,
  requestOsmCell,
  onSeek,
  onSelectTrip,
  onCameraModeChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [gpsLost, setGpsLost] = useState(false);
  const [hoveredPin, setHoveredPin] = useState<HoveredPinState | null>(null);
  const [showRearPolaroid, setShowRearPolaroid] = useState(false);

  // Keep latest props in refs so the rAF loop stays allocation-light without re-mounting WebGL
  const propsRef = useRef({
    tripDetail,
    allTrips,
    currentTimeSec,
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
    inflightCells: Set<string>;
    signpostNames: Set<string>;
    activeTripId: string | null;
    activePinsGroup: THREE.Group | null;
    activeRibbonGroup: THREE.Group | null;
    currentMood: LightingMood;
    lightingRig: ReturnType<typeof createLightingRig>;
  } | null>(null);

  // Main Three.js setup & disposal
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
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
    const postRig = createPostProcessRig(renderer, scene, camera);
    postRig.resize(width, height);

    // Soft miniature tabletop ground plane
    const groundMat = new THREE.MeshStandardMaterial({
      color: MOOD_PALETTES[initialMood].groundColor,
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
      inflightCells: new Set(),
      signpostNames: new Set(),
      activeTripId: null,
      activePinsGroup: null,
      activeRibbonGroup: null,
      currentMood: initialMood,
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

      // Hover raycast against active EventPins
      const world = worldRef.current;
      if (!world || propsRef.current.settings.cameraMode === "overview" || !world.activePinsGroup) {
        setHoveredPin(null);
        return;
      }

      pointerNdc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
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
      } else {
        dom.style.cursor = "grab";
        setHoveredPin(null);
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
    let lastCellCheckMs = 0;
    let disposed = false;

    const triggerCorridorStream = (lat: number, lon: number) => {
      const world = worldRef.current;
      if (!world || !world.projector) return;
      const cells = getCorridorCells(lat, lon);
      const fallbackRoutePts: [number, number][] = (
        propsRef.current.tripDetail?.summary.overviewPath ?? []
      ).map(([la, lo]) => [la, lo]);

      for (const { cellX, cellY } of cells) {
        const key = cellKeyString(cellX, cellY);
        if (world.loadedCells.has(key) || world.inflightCells.has(key)) continue;
        world.inflightCells.add(key);

        const activeTripId = world.activeTripId;
        propsRef.current
          .requestOsmCell(cellX, cellY)
          .then((data) => {
            if (disposed || !worldRef.current) return;
            const w = worldRef.current;
            w.inflightCells.delete(key);
            if (w.activeTripId !== activeTripId || !w.projector) return;

            w.loadedCells.set(key, { data, mood: w.currentMood });
            if (data.offlineFallback) {
              setOfflineMode(true);
            }

            const cellGroup = buildCellGroup(
              data,
              w.projector,
              fallbackRoutePts,
              w.currentMood,
            );
            cellGroup.userData.cellKey = key;
            w.cellsGroup.add(cellGroup);

            if (data.roads.length > 0) {
              const signs = buildStreetSignpostsGroup(
                data.roads,
                w.projector,
                w.signpostNames,
              );
              w.signpostsGroup.add(signs);
            }
          })
          .catch(() => {
            worldRef.current?.inflightCells.delete(key);
            setOfflineMode(true);
          });
      }
    };

    const desiredTarget = new THREE.Vector3();
    const desiredCam = new THREE.Vector3();
    const lookTarget = new THREE.Vector3();

    const animate = (nowMs: number) => {
      rafId = requestAnimationFrame(animate);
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
        (world.groundMesh.material as THREE.MeshStandardMaterial).color.setHex(
          MOOD_PALETTES[mood].groundColor,
        );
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
        const pose = sampleCarTelemetry(detail, tSec, cfg.bumpThresholdG, world.projector);
        setGpsLost((prev) => (prev === !pose.hasGps ? prev : !pose.hasGps));
        world.car.update(pose, mood, dtSec, elapsedSec);

        // Keep shadow frustum anchored around the car
        world.lightingRig.sun.target.position.set(pose.x, 0, pose.z);
        const sunOffset = MOOD_PALETTES[mood].sunPos;
        world.lightingRig.sun.position.set(
          pose.x + sunOffset[0],
          sunOffset[1],
          pose.z + sunOffset[2],
        );

        // Periodically stream 3×3 OSM corridor cells around the car
        if (nowMs - lastCellCheckMs > 600 && pose.hasGps) {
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
        desiredTarget.set(pose.x, 1.5, pose.z);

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

      if (cfg.tiltShiftEnabled) {
        postRig.composer.render();
      } else {
        renderer.render(scene, camera);
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      disposed = true;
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
    world.inflightCells.clear();
    world.signpostNames.clear();
    setOfflineMode(false);
    setHoveredPin(null);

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
    world.activeRibbonGroup = ribbon;
    world.activeGroup.add(ribbon);

    const pins = buildEventPinsGroup(tripDetail.eventPins, projector);
    world.activePinsGroup = pins;
    world.activeGroup.add(pins);

    // Smooth camera swoop when switching trips
    orbitRef.current.swoopProgress = 0;
  }, [tripDetail]);

  // Rebuild World Overview regional board when trips list or active trip changes
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    disposeObject3D(world.overviewGroup);
    world.overviewGroup.clear();
    const board = buildWorldOverviewBoard(allTrips, tripDetail?.summary.id ?? null);
    world.overviewGroup.add(board);
  }, [allTrips, tripDetail?.summary.id]);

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

  return (
    <div className="relative h-full w-full overflow-hidden select-none bg-[#dff2ec]">
      <div ref={containerRef} className="h-full w-full" />

      {/* Subtle status corner badges */}
      <div className="pointer-events-none absolute top-2.5 left-2.5 flex flex-col gap-1.5">
        {offlineMode && settings.cameraMode !== "overview" && (
          <div className="rounded-full bg-amber-950/80 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-amber-200 backdrop-blur-sm border border-amber-400/30 shadow">
            Offline Map Mode
          </div>
        )}
        {gpsLost && settings.cameraMode !== "overview" && (
          <div className="rounded-full bg-rose-950/85 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-rose-200 backdrop-blur-sm border border-rose-400/40 shadow">
            GPS Signal Lost
          </div>
        )}
      </div>

      {/* Overview hint badge */}
      {settings.cameraMode === "overview" && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-slate-900/75 px-3.5 py-1 text-xs font-medium text-amber-100 backdrop-blur-sm border border-white/15">
          Click a stage flag to dive into that trip
        </div>
      )}

      {/* Polaroid EventPin hover preview */}
      {hoveredPin && activePolaroidUrl && settings.cameraMode !== "overview" && (
        <div
          className="absolute z-20 w-44 rounded-lg bg-[#fffdf7] p-1.5 pb-2.5 shadow-2xl border border-amber-900/15"
          style={{
            left: Math.max(8, hoveredPin.screenX - 88),
            top: Math.max(8, hoveredPin.screenY - 160),
          }}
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
      )}
    </div>
  );
};
