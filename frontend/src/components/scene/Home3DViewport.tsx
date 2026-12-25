import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Grid, Html, OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  MousePointer2,
  PenTool,
  Redo2,
  RotateCw,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { roundMeters, wallToThreeGeometry } from '../../adapters/home3dAdapter';
import { canEditFloorplan, useAuthStore } from '../../stores/useAuthStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useHomeManagementStore } from '../../stores/useHomeManagementStore';
import {
  useThemeStore,
  type CameraProjectionMode,
  type ThemeMode,
} from '../../stores/useThemeStore';
import type { RoomDef, WallSegment } from '../../types/schema';
import {
  auditFloorplanSpatial,
  computeExteriorWindowSpans,
  computeRoomFocusPose,
  findRoomAtPoint,
  getFloorplanBounds,
  snapWallPoint,
  summarizeRoomDevices,
  summarizeRoomEnvironment,
  type CameraFocusPose,
  type PlanBounds,
  type SpatialIssue,
  type WallSnapKind,
} from '../../utils/spatial';
import { FurnitureNode3D } from './FurnitureNode3D';
import '../../styles/scene-v2.css';

// Pre-allocated module-level scratch math objects (ZERO runtime allocations during drag or zoom)
const PLANE_UP = new THREE.Vector3(0, 1, 0);
const SCRATCH_DRAG_PLANE = new THREE.Plane();
const SCRATCH_HIT_PT = new THREE.Vector3();
const SCRATCH_ZOOM_OFFSET = new THREE.Vector3();
const SCRATCH_FOCUS_TARGET = new THREE.Vector3();
const SCRATCH_FOCUS_POSITION = new THREE.Vector3();

interface FocusRequest {
  tick: number;
  pose: CameraFocusPose;
}

/**
 * Triggers R3F `invalidate()` under `frameloop="demand"` whenever
 * spatial layout, device states, or theme/camera settings update.
 */
const StressFpsProbe: React.FC<{ active: boolean; onSample: (fps: number) => void }> = ({
  active,
  onSample,
}) => {
  const frameCount = useRef(0);
  const windowStart = useRef(0);
  useFrame(() => {
    if (!active) {
      frameCount.current = 0;
      windowStart.current = 0;
      return;
    }
    const now = performance.now();
    if (windowStart.current === 0) windowStart.current = now;
    frameCount.current += 1;
    const elapsed = now - windowStart.current;
    if (elapsed >= 1000) {
      onSample(Math.round((frameCount.current * 1000) / elapsed));
      frameCount.current = 0;
      windowStart.current = now;
    }
  });
  return null;
};

const DemandInvalidator: React.FC = () => {
  const invalidate = useThree((s) => s.invalidate);
  const sceneRevision = useFloorplanStore((s) => s.sceneRevision);
  const deviceRenderTick = useDeviceStore((s) => s.deviceRenderTick);
  const theme = useThemeStore((s) => s.theme);
  const workspaceMode = useThemeStore((s) => s.workspaceMode);

  useEffect(() => {
    invalidate();
  }, [sceneRevision, deviceRenderTick, theme, workspaceMode, invalidate]);

  return null;
};

/**
 * Syncs camera projection (`2D` <-> `3D`), `重置视角`, and angle-preserving `+ / −` zoom.
 */
const CameraRigController: React.FC<{
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
  projection: CameraProjectionMode;
  resetTick: number;
  zoomImpulse: { tick: number; delta: number };
  focusRequest: FocusRequest | null;
  focusActiveRef: React.MutableRefObject<boolean>;
}> = ({ controlsRef, projection, resetTick, zoomImpulse, focusRequest, focusActiveRef }) => {
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);

  // Reset pose ONLY when projection switches or user clicks "重置视角"
  useEffect(() => {
    focusActiveRef.current = false;
    if (projection === '2d') {
      camera.position.set(0, 16.2, 0.01);
    } else {
      camera.position.set(7.2, 13.8, 9.5);
    }
    if (controlsRef.current) {
      controlsRef.current.target.set(0, 0.3, 0);
      controlsRef.current.update();
    } else {
      camera.lookAt(0, 0.3, 0);
    }
    invalidate();
  }, [camera, controlsRef, projection, resetTick, invalidate, focusActiveRef]);

  // Angle-preserving dolly zoom when user clicks `+` or `−`
  useEffect(() => {
    if (zoomImpulse.tick === 0) return;
    focusActiveRef.current = false;
    const target = controlsRef.current?.target ?? SCRATCH_ZOOM_OFFSET.set(0, 0.3, 0);
    SCRATCH_ZOOM_OFFSET.copy(camera.position).sub(target);
    const currentDist = SCRATCH_ZOOM_OFFSET.length();
    if (currentDist < 0.01) return;
    const factor = zoomImpulse.delta > 0 ? 0.84 : 1.18;
    const nextDist = Math.max(4.5, Math.min(25, currentDist * factor));
    SCRATCH_ZOOM_OFFSET.setLength(nextDist);
    camera.position.copy(target).add(SCRATCH_ZOOM_OFFSET);
    controlsRef.current?.update();
    invalidate();
  }, [camera, controlsRef, zoomImpulse, invalidate, focusActiveRef]);

  useEffect(() => {
    if (!focusRequest || focusRequest.tick === 0) return;
    SCRATCH_FOCUS_TARGET.set(...focusRequest.pose.target);
    SCRATCH_FOCUS_POSITION.set(...focusRequest.pose.position);
    focusActiveRef.current = true;
    invalidate();
  }, [focusRequest, invalidate, focusActiveRef]);

  // Smooth room/issue focus. All vectors are module-scoped; zero allocations per frame.
  useFrame((_state, delta) => {
    if (!focusActiveRef.current) return;
    const controls = controlsRef.current;
    if (!controls) return;
    const alpha = 1 - Math.exp(-Math.min(delta, 0.05) * 7);
    camera.position.lerp(SCRATCH_FOCUS_POSITION, alpha);
    controls.target.lerp(SCRATCH_FOCUS_TARGET, alpha);
    controls.update();

    if (
      camera.position.distanceToSquared(SCRATCH_FOCUS_POSITION) < 0.0004 &&
      controls.target.distanceToSquared(SCRATCH_FOCUS_TARGET) < 0.0004
    ) {
      camera.position.copy(SCRATCH_FOCUS_POSITION);
      controls.target.copy(SCRATCH_FOCUS_TARGET);
      controls.update();
      focusActiveRef.current = false;
    }
    invalidate();
  });

  return null;
};

const DAY_FLOOR_PALETTE = ['#d9be9f', '#c9ac88', '#e0c8ab', '#ccb79d'];
const NIGHT_FLOOR_PALETTE = ['#4c3e31', '#41362a', '#544537', '#3c332a'];

const RoomOakFloor: React.FC<{
  room: RoomDef;
  index: number;
  theme: ThemeMode;
  isPlan: boolean;
  isSelected: boolean;
  onDoubleClick: (room: RoomDef) => void;
}> = React.memo(({ room, index, theme, isPlan, isSelected, onDoubleClick }) => {
  const width = room.bounds.maxX - room.bounds.minX;
  const depth = room.bounds.maxZ - room.bounds.minZ;
  const cx = (room.bounds.minX + room.bounds.maxX) * 0.5;
  const cz = (room.bounds.minZ + room.bounds.maxZ) * 0.5;
  const floorColor = useMemo(() => {
    const palette = theme === 'night' ? NIGHT_FLOOR_PALETTE : DAY_FLOOR_PALETTE;
    const base = new THREE.Color(theme === 'night' ? '#4a3c2e' : room.color || '#dec5a4');
    const tone = new THREE.Color(palette[index % palette.length]);
    base.lerp(tone, theme === 'night' ? 0.5 : 0.36);
    return `#${base.getHexString()}`;
  }, [room.color, index, theme]);

  const borderColor = isSelected ? '#e59a3c' : theme === 'night' ? '#738095' : '#9f907b';
  const borderOpacity = isSelected ? 0.92 : 0.22;

  return (
    <group position={[cx, 0, cz]}>
      <mesh
        position={[0, 0.005, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
        onDoubleClick={(e) => {
          e.stopPropagation();
          onDoubleClick(room);
        }}
      >
        <planeGeometry args={[width, depth]} />
        <meshStandardMaterial
          color={floorColor}
          roughness={0.74}
          metalness={0.02}
          emissive={isSelected ? '#e59a3c' : '#000000'}
          emissiveIntensity={isSelected ? (theme === 'night' ? 0.16 : 0.08) : 0}
        />
      </mesh>

      {(isSelected || isPlan) && (
        <group position={[0, 0.026, 0]}>
          {[
            [0, depth * 0.5, width + 0.02, 0.018],
            [0, -depth * 0.5, width + 0.02, 0.018],
            [width * 0.5, 0, 0.018, depth + 0.02],
            [-width * 0.5, 0, 0.018, depth + 0.02],
          ].map(([x, z, sx, sz], edgeIndex) => (
            <mesh key={edgeIndex} position={[x, 0, z]}>
              <boxGeometry args={[sx, 0.008, sz]} />
              <meshBasicMaterial color={borderColor} transparent opacity={borderOpacity} />
            </mesh>
          ))}
        </group>
      )}
    </group>
  );
});
RoomOakFloor.displayName = 'RoomOakFloor';

const ExteriorWindow: React.FC<{
  center: number;
  width: number;
  wallHeight: number;
  wallThickness: number;
  theme: ThemeMode;
}> = React.memo(({ center, width, wallHeight, wallThickness, theme }) => {
  const isNight = theme === 'night';
  const glassHeight = Math.min(0.6, wallHeight * 0.62);
  const frameColor = isNight ? '#9ba7b8' : '#f9f7f2';
  const glassColor = isNight ? '#6f93b7' : '#9ac8e2';

  return (
    <group position={[center, 0.03, 0]}>
      <mesh>
        <boxGeometry args={[width, glassHeight, wallThickness + 0.036]} />
        <meshStandardMaterial
          color={glassColor}
          transparent
          opacity={isNight ? 0.38 : 0.44}
          roughness={0.14}
          metalness={0.18}
          depthWrite={false}
        />
      </mesh>
      {[
        { pos: [-width * 0.5 - 0.022, 0, 0] as [number, number, number], size: [0.045, glassHeight + 0.09, wallThickness + 0.062] as [number, number, number] },
        { pos: [width * 0.5 + 0.022, 0, 0] as [number, number, number], size: [0.045, glassHeight + 0.09, wallThickness + 0.062] as [number, number, number] },
        { pos: [0, glassHeight * 0.5 + 0.022, 0] as [number, number, number], size: [width + 0.09, 0.045, wallThickness + 0.062] as [number, number, number] },
        { pos: [0, -glassHeight * 0.5 - 0.022, 0] as [number, number, number], size: [width + 0.09, 0.045, wallThickness + 0.062] as [number, number, number] },
      ].map((part, partIndex) => (
        <mesh key={partIndex} position={part.pos} castShadow>
          <boxGeometry args={part.size} />
          <meshStandardMaterial color={frameColor} roughness={0.42} metalness={0.12} />
        </mesh>
      ))}
      {width > 1.45 && (
        <mesh castShadow>
          <boxGeometry args={[0.03, glassHeight, wallThickness + 0.05]} />
          <meshStandardMaterial color={frameColor} roughness={0.42} metalness={0.12} />
        </mesh>
      )}
    </group>
  );
});
ExteriorWindow.displayName = 'ExteriorWindow';

const ArchitecturalWall: React.FC<{
  wall: WallSegment;
  theme: ThemeMode;
  isPlan: boolean;
  floorplanBounds: PlanBounds;
  isSelected: boolean;
  canSelect: boolean;
  onSelect: (wallId: string) => void;
}> = React.memo(({ wall, theme, isPlan, floorplanBounds, isSelected, canSelect, onSelect }) => {
  const [hovered, setHovered] = useState(false);
  const invalidate = useThree((s) => s.invalidate);
  const geo = useMemo(() => wallToThreeGeometry(wall), [wall]);
  const windowSpans = useMemo(
    () => (isPlan ? [] : computeExteriorWindowSpans(wall, floorplanBounds)),
    [wall, floorplanBounds, isPlan]
  );

  useEffect(() => {
    invalidate();
  }, [hovered, isSelected, isPlan, invalidate]);

  const displayHeight = Math.min(wall.height, 0.85);
  const isNight = theme === 'night';
  const baseColor = isPlan
    ? isNight ? '#7b8799' : '#3f4a59'
    : isNight ? '#2a323f' : '#f7f4ed';
  const wallColor = isSelected
    ? '#e59a3c'
    : hovered && canSelect
      ? isPlan ? '#586779' : isNight ? '#364153' : '#f2eadc'
      : baseColor;
  const capColor = isSelected
    ? '#f1b05a'
    : isPlan
      ? isNight ? '#aab5c5' : '#202b38'
      : isNight ? '#3d4859' : '#d8d2c6';
  const skirtingColor = isPlan
    ? isNight ? '#69768a' : '#2d3745'
    : isNight ? '#1f2631' : '#e2ddd3';

  return (
    <group
      position={[geo.center[0], displayHeight / 2, geo.center[2]]}
      rotation={[0, geo.rotationY, 0]}
      onPointerOver={(e) => {
        if (!canSelect) return;
        e.stopPropagation();
        setHovered(true);
      }}
      onPointerOut={() => {
        if (hovered) setHovered(false);
      }}
      onPointerDown={(e) => {
        if (!canSelect || e.button !== 0) return;
        e.stopPropagation();
        onSelect(wall.id);
      }}
    >
      <mesh castShadow receiveShadow>
        <boxGeometry args={[geo.length, displayHeight, wall.thickness]} />
        <meshStandardMaterial color={wallColor} roughness={isPlan ? 0.9 : 0.78} metalness={0.02} />
      </mesh>

      {/* Wall coping + skirting give the cutaway readable architectural thickness. */}
      <mesh position={[0, displayHeight * 0.5 + 0.025, 0]} castShadow receiveShadow>
        <boxGeometry args={[geo.length + 0.028, 0.05, wall.thickness + 0.038]} />
        <meshStandardMaterial color={capColor} roughness={0.64} metalness={0.04} />
      </mesh>
      <mesh position={[0, -displayHeight * 0.5 + 0.045, 0]} receiveShadow>
        <boxGeometry args={[geo.length, 0.09, wall.thickness + 0.026]} />
        <meshStandardMaterial color={skirtingColor} roughness={0.72} />
      </mesh>

      {windowSpans.map((span, index) => (
        <ExteriorWindow
          key={index}
          center={span.center}
          width={span.width}
          wallHeight={displayHeight}
          wallThickness={wall.thickness}
          theme={theme}
        />
      ))}

      {isSelected && (
        <Html position={[0, displayHeight * 0.5 + 0.28, 0]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div className="floating-device-callout">
            <span className="callout-status-dot amber" />
            <span className="callout-label">选中墙体 · {roundMeters(geo.length).toFixed(2)}m</span>
          </div>
        </Html>
      )}
    </group>
  );
});
ArchitecturalWall.displayName = 'ArchitecturalWall';

const PlanDimensions: React.FC<{ bounds: PlanBounds & { width: number; depth: number }; theme: ThemeMode }> = React.memo(
  ({ bounds, theme }) => {
    const cx = (bounds.minX + bounds.maxX) * 0.5;
    const cz = (bounds.minZ + bounds.maxZ) * 0.5;
    const lineColor = theme === 'night' ? '#94a3b8' : '#64748b';
    return (
      <group>
        <mesh position={[cx, 0.03, bounds.minZ - 0.25]}>
          <boxGeometry args={[bounds.width + 0.24, 0.012, 0.018]} />
          <meshBasicMaterial color={lineColor} />
        </mesh>
        {[bounds.minX, bounds.maxX].map((x) => (
          <mesh key={x} position={[x, 0.03, bounds.minZ - 0.25]}>
            <boxGeometry args={[0.018, 0.012, 0.16]} />
            <meshBasicMaterial color={lineColor} />
          </mesh>
        ))}
        <mesh position={[bounds.maxX + 0.08, 0.03, cz]}>
          <boxGeometry args={[0.018, 0.012, bounds.depth + 0.24]} />
          <meshBasicMaterial color={lineColor} />
        </mesh>
        {[bounds.minZ, bounds.maxZ].map((z) => (
          <mesh key={z} position={[bounds.maxX + 0.08, 0.03, z]}>
            <boxGeometry args={[0.16, 0.012, 0.018]} />
            <meshBasicMaterial color={lineColor} />
          </mesh>
        ))}
        <Html position={[cx, 0.16, bounds.minZ - 0.38]} center zIndexRange={[12, 0]} style={{ pointerEvents: 'none' }}>
          <div className="plan-dimension-label">总宽 {bounds.width.toFixed(2)} m</div>
        </Html>
        <Html position={[bounds.maxX - 0.32, 0.16, cz]} center zIndexRange={[12, 0]} style={{ pointerEvents: 'none' }}>
          <div className="plan-dimension-label">总深 {bounds.depth.toFixed(2)} m</div>
        </Html>
      </group>
    );
  }
);
PlanDimensions.displayName = 'PlanDimensions';

const RoomInfoLayer: React.FC<{
  room: RoomDef;
  projection: CameraProjectionMode;
  onFocus: () => void;
}> = React.memo(({ room, projection, onFocus }) => {
  const environment = useHomeManagementStore((state) => state.environment);
  const devicesById = useDeviceStore((state) => state.devicesById);
  const summary = useMemo(() => summarizeRoomEnvironment(environment, room.id), [environment, room.id]);
  const deviceSummary = useMemo(() => summarizeRoomDevices(devicesById, room.id), [devicesById, room.id]);
  const roomWidth = room.bounds.maxX - room.bounds.minX;
  const roomDepth = room.bounds.maxZ - room.bounds.minZ;
  const cx = room.bounds.maxX - Math.min(0.78, roomWidth * 0.18);
  const cz = room.bounds.minZ + Math.min(0.72, roomDepth * 0.2);
  const y = projection === '2d' ? 0.52 : 2.05;
  const hasClimate = summary?.temperature !== null && summary?.temperature !== undefined && summary.humidity !== null;
  const sensorOffline = Boolean(summary && summary.onlineCount === 0);

  return (
    <Html position={[cx, y, cz]} center zIndexRange={[16, 0]} style={{ pointerEvents: 'auto' }}>
      <div
        className="room-info-layer"
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="room-info-title"
          onClick={(event) => {
            event.stopPropagation();
            onFocus();
          }}
          title="点击聚焦该房间"
        >
          <span>{room.name}</span>
          <span className="room-info-focus">聚焦</span>
        </button>
        {(summary || deviceSummary.total > 0) && (
          <div className="room-info-metrics">
            {hasClimate && summary && (
              <span>平均 {summary.temperature!.toFixed(1)}°C · {Math.round(summary.humidity!)}%</span>
            )}
            {sensorOffline && <span>传感器离线</span>}
            {summary && summary.occupied !== null && (
              <span className={summary.occupied ? 'room-occupied' : 'room-empty'}>
                {summary.occupied ? '有人' : '无人'}
              </span>
            )}
            {deviceSummary.total > 0 && (
              <span>
                {deviceSummary.online}/{deviceSummary.total} 在线
                {deviceSummary.active > 0 ? ` · ${deviceSummary.active} 运行` : ''}
              </span>
            )}
          </div>
        )}
      </div>
    </Html>
  );
});
RoomInfoLayer.displayName = 'RoomInfoLayer';

const RoomPlanLabel: React.FC<{ room: RoomDef; onFocus: () => void }> = React.memo(({ room, onFocus }) => {
  const cx = (room.bounds.minX + room.bounds.maxX) * 0.5;
  const cz = (room.bounds.minZ + room.bounds.maxZ) * 0.5;
  return (
    <Html position={[cx, 0.2, cz]} center zIndexRange={[12, 0]} style={{ pointerEvents: 'auto' }}>
      <button
        type="button"
        className="room-plan-label"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onFocus();
        }}
      >
        {room.name}
      </button>
    </Html>
  );
});
RoomPlanLabel.displayName = 'RoomPlanLabel';

/**
 * Rubber-band live preview wall shown while drawing a new wall between `start` and cursor `end`.
 */
const PreviewWallMesh: React.FC<{ start: [number, number]; end: [number, number]; snapKind?: WallSnapKind | null }> = ({
  start,
  end,
  snapKind = null,
}) => {
  const geo = useMemo(
    () =>
      wallToThreeGeometry({
        id: '__preview__',
        start,
        end,
        height: 2.6,
        thickness: 0.16,
      }),
    [start, end]
  );

  const valid = geo.length >= 0.25;

  return (
    <group position={geo.center} rotation={[0, geo.rotationY, 0]}>
      <mesh>
        <boxGeometry args={[Math.max(0.08, geo.length), 2.6, 0.16]} />
        <meshStandardMaterial
          color={valid ? '#e59a3c' : '#dc2626'}
          transparent
          opacity={0.45}
          depthWrite={false}
        />
      </mesh>
      <Html position={[0, 1.55, 0]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
        <div className="floating-device-callout">
          <span className={`callout-status-dot ${valid ? 'amber' : ''}`} />
          <span className="callout-label">
            {valid
              ? `新墙预览 · ${geo.length.toFixed(2)}m${snapKind === 'endpoint' ? ' · 端点捕捉' : snapKind === 'segment' ? ' · 墙体吸附' : snapKind === 'orthogonal' ? ' · 正交对齐' : ''}`
              : '墙体过短 (需 ≥0.25m)'}
          </span>
        </div>
      </Html>
    </group>
  );
};

export const Home3DViewport: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const theme = useThemeStore((s) => s.theme);
  const workspaceMode = useThemeStore((s) => s.workspaceMode);
  const cameraProjection = useThemeStore((s) => s.cameraProjection);
  const cameraResetTick = useThemeStore((s) => s.cameraResetTick);
  const zoomImpulse = useThemeStore((s) => s.zoomImpulse);
  const setCameraProjection = useThemeStore((s) => s.setCameraProjection);
  const triggerCameraReset = useThemeStore((s) => s.triggerCameraReset);
  const stepCameraZoom = useThemeStore((s) => s.stepCameraZoom);

  const rooms = useFloorplanStore((s) => s.rooms);
  const walls = useFloorplanStore((s) => s.walls);
  const furniture = useFloorplanStore((s) => s.furniture);
  const selectedFurnitureId = useFloorplanStore((s) => s.selectedFurnitureId);
  const selectedWallId = useFloorplanStore((s) => s.selectedWallId);
  const selectedRoomId = useFloorplanStore((s) => s.selectedRoomId);
  const editMode = useFloorplanStore((s) => s.editMode);
  const pendingWallStart = useFloorplanStore((s) => s.pendingWallStart);
  const canUndo = useFloorplanStore((s) => s.past.length > 0 && !s.stress50Active);
  const canRedo = useFloorplanStore((s) => s.future.length > 0 && !s.stress50Active);

  const selectFurniture = useFloorplanStore((s) => s.selectFurniture);
  const selectWall = useFloorplanStore((s) => s.selectWall);
  const selectRoom = useFloorplanStore((s) => s.selectRoom);
  const clearSelection = useFloorplanStore((s) => s.clearSelection);
  const setEditMode = useFloorplanStore((s) => s.setEditMode);
  const setPendingWallStart = useFloorplanStore((s) => s.setPendingWallStart);
  const cancelWallDrawingStep = useFloorplanStore((s) => s.cancelWallDrawingStep);
  const addWall = useFloorplanStore((s) => s.addWall);
  const deleteWall = useFloorplanStore((s) => s.deleteWall);
  const moveFurniture = useFloorplanStore((s) => s.moveFurniture);
  const rotateFurniture = useFloorplanStore((s) => s.rotateFurniture);
  const deleteFurniture = useFloorplanStore((s) => s.deleteFurniture);
  const deleteSelectedEntity = useFloorplanStore((s) => s.deleteSelectedEntity);
  const collisionWarning = useFloorplanStore((s) => s.collisionWarning);
  const clearCollisionWarning = useFloorplanStore((s) => s.clearCollisionWarning);
  const stress50Active = useFloorplanStore((s) => s.stress50Active);
  const undo = useFloorplanStore((s) => s.undo);
  const redo = useFloorplanStore((s) => s.redo);
  const beginDragTransaction = useFloorplanStore((s) => s.beginDragTransaction);
  const commitDragTransaction = useFloorplanStore((s) => s.commitDragTransaction);
  const loadEnvironment = useHomeManagementStore((s) => s.loadEnvironment);

  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const focusActiveRef = useRef(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragPlaneY, setDragPlaneY] = useState<number>(0);
  const [hoverWallEnd, setHoverWallEnd] = useState<[number, number] | null>(null);
  const [wallSnapKind, setWallSnapKind] = useState<WallSnapKind | null>(null);
  const [stressFps, setStressFps] = useState<number | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [spatialAuditOpen, setSpatialAuditOpen] = useState(true);
  const dragOffsetRef = useRef<[number, number]>([0, 0]);
  const floorDownScreenRef = useRef<[number, number] | null>(null);
  const previousProjectionRef = useRef<CameraProjectionMode>(cameraProjection);

  useEffect(() => {
    void loadEnvironment();
  }, [loadEnvironment]);

  useEffect(() => {
    if (!stress50Active) setStressFps(null);
  }, [stress50Active]);

  const isEditFloorplan = workspaceMode === 'edit_floorplan' && canEditFloorplan(user);
  const isNight = theme === 'night';

  const selectedItem = useMemo(
    () => furniture.find((f) => f.id === selectedFurnitureId) ?? null,
    [furniture, selectedFurnitureId]
  );

  const selectedWall = useMemo(
    () => walls.find((w) => w.id === selectedWallId) ?? null,
    [walls, selectedWallId]
  );

  const selectedRoom = useMemo(
    () => rooms.find((room) => room.id === selectedRoomId) ?? null,
    [rooms, selectedRoomId]
  );

  const floorplanBounds = useMemo(() => getFloorplanBounds(rooms, walls), [rooms, walls]);
  const spatialIssues = useMemo(
    () => auditFloorplanSpatial(rooms, walls, furniture),
    [rooms, walls, furniture]
  );

  const requestFocusPose = useCallback((pose: CameraFocusPose) => {
    setFocusRequest((previous) => ({ tick: (previous?.tick ?? 0) + 1, pose }));
  }, []);

  const focusRoom = useCallback(
    (room: RoomDef, select = true) => {
      if (select) selectRoom(room.id);
      requestFocusPose(computeRoomFocusPose(room.bounds, cameraProjection));
    },
    [cameraProjection, requestFocusPose, selectRoom]
  );

  // Keep an already-selected room framed when switching between 2D and 3D.
  useEffect(() => {
    if (previousProjectionRef.current === cameraProjection) return;
    previousProjectionRef.current = cameraProjection;
    if (!selectedRoom) return;
    requestFocusPose(computeRoomFocusPose(selectedRoom.bounds, cameraProjection));
  }, [cameraProjection, requestFocusPose, selectedRoom]);

  // Clear hover preview when leaving draw_wall mode
  useEffect(() => {
    if (!isEditFloorplan || editMode !== 'draw_wall' || !pendingWallStart) {
      setHoverWallEnd(null);
      setWallSnapKind(null);
    }
  }, [isEditFloorplan, editMode, pendingWallStart]);

  // Guarantee drag transaction commits cleanly even if pointer releases outside Canvas
  const finishDrag = useCallback(() => {
    setDraggingId((current) => {
      if (current) {
        commitDragTransaction();
      }
      return null;
    });
  }, [commitDragTransaction]);

  useEffect(() => {
    if (!draggingId) return;
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [draggingId, finishDrag]);

  // Global keyboard shortcuts: Cmd/Ctrl+Z (Undo), Cmd/Ctrl+Shift+Z / Ctrl+Y (Redo), Delete/Backspace, R, Esc
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }

      if (!isEditFloorplan) return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }

      if (e.key === 'Escape') {
        cancelWallDrawingStep();
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelectedEntity();
        return;
      }

      if (e.key.toLowerCase() === 'r' && selectedFurnitureId) {
        e.preventDefault();
        rotateFurniture(selectedFurnitureId, Math.PI / 6);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isEditFloorplan,
    selectedFurnitureId,
    undo,
    redo,
    cancelWallDrawingStep,
    deleteSelectedEntity,
    rotateFurniture,
  ]);

  /**
   * Zero-parallax drag initialization:
   * Intersects pointer ray against the item's OWN horizontal elevation plane (`y = target.position[1]`),
   * so ceiling lights (`y = 2.25m`) and wall ACs (`y = 2.0m`) never jump across the room on drag!
   */
  const handleStartDrag = useCallback(
    (id: string, e: ThreeEvent<PointerEvent>) => {
      if (!isEditFloorplan || editMode !== 'select') return;
      const target = useFloorplanStore.getState().furniture.find((f) => f.id === id);
      if (!target) return;
      const planeY = target.position[1];
      SCRATCH_DRAG_PLANE.set(PLANE_UP, -planeY);
      const hit = e.ray.intersectPlane(SCRATCH_DRAG_PLANE, SCRATCH_HIT_PT);
      const hx = hit ? hit.x : e.point.x;
      const hz = hit ? hit.z : e.point.z;

      setDragPlaneY(planeY);
      dragOffsetRef.current = [target.position[0] - hx, target.position[2] - hz];
      beginDragTransaction();
      setDraggingId(id);
    },
    [isEditFloorplan, editMode, beginDragTransaction]
  );

  const handleElevationDragMove = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      if (!draggingId) return;
      e.stopPropagation();
      SCRATCH_DRAG_PLANE.set(PLANE_UP, -dragPlaneY);
      const hit = e.ray.intersectPlane(SCRATCH_DRAG_PLANE, SCRATCH_HIT_PT);
      if (!hit) return;
      const nx = Math.max(-4.6, Math.min(4.6, roundMeters(hit.x + dragOffsetRef.current[0])));
      const nz = Math.max(-3.2, Math.min(3.2, roundMeters(hit.z + dragOffsetRef.current[1])));
      moveFurniture(draggingId, [nx, dragPlaneY, nz], { recordHistory: false });
    },
    [draggingId, dragPlaneY, moveFurniture]
  );

  const computeSnappedWallPoint = useCallback(
    (rawX: number, rawZ: number, shiftKey: boolean) => {
      return snapWallPoint(rawX, rawZ, walls, pendingWallStart, shiftKey);
    },
    [walls, pendingWallStart]
  );

  const handleFloorPointerDown = useCallback((e: ThreeEvent<PointerEvent>) => {
    if (e.button === 0) {
      floorDownScreenRef.current = [e.nativeEvent.clientX, e.nativeEvent.clientY];
    }
  }, []);

  const handleFloorPointerMove = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      if (draggingId) {
        handleElevationDragMove(e);
        return;
      }
      if (isEditFloorplan && editMode === 'draw_wall' && pendingWallStart) {
        const snapped = computeSnappedWallPoint(e.point.x, e.point.z, e.nativeEvent.shiftKey);
        setHoverWallEnd(snapped.point);
        setWallSnapKind(snapped.kind);
      }
    },
    [draggingId, handleElevationDragMove, isEditFloorplan, editMode, pendingWallStart, computeSnappedWallPoint]
  );

  const handleFloorClick = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation();
      // Ignore camera orbit drags (> 5px pointer travel)
      if (floorDownScreenRef.current) {
        const dist = Math.hypot(
          e.nativeEvent.clientX - floorDownScreenRef.current[0],
          e.nativeEvent.clientY - floorDownScreenRef.current[1]
        );
        floorDownScreenRef.current = null;
        if (dist > 5) return;
      }

      if (isEditFloorplan && editMode === 'draw_wall') {
        const snapped = computeSnappedWallPoint(e.point.x, e.point.z, e.nativeEvent.shiftKey);
        if (!pendingWallStart) {
          setPendingWallStart(snapped.point);
        } else {
          addWall(pendingWallStart, snapped.point);
          setHoverWallEnd(null);
          setWallSnapKind(null);
        }
        return;
      }

      const room = findRoomAtPoint(rooms, e.point.x, e.point.z);
      if (room) {
        selectRoom(room.id);
      } else {
        selectRoom(null);
        clearSelection();
      }
    },
    [
      isEditFloorplan,
      editMode,
      pendingWallStart,
      computeSnappedWallPoint,
      setPendingWallStart,
      addWall,
      rooms,
      selectRoom,
      clearSelection,
    ]
  );

  const handleResetView = useCallback(() => {
    selectRoom(null);
    clearSelection();
    triggerCameraReset();
  }, [clearSelection, selectRoom, triggerCameraReset]);

  const handleRotateFurniture = useCallback(
    (id: string) => rotateFurniture(id, Math.PI / 6),
    [rotateFurniture]
  );

  const handleIssueClick = useCallback(
    (issue: SpatialIssue) => {
      if (issue.entityType === 'furniture') {
        const targetId = issue.entityIds[0];
        if (targetId) selectFurniture(targetId);
      } else {
        const wallId = issue.entityIds[0];
        if (wallId) selectWall(wallId);
      }
      requestFocusPose(computeRoomFocusPose({
        minX: issue.position[0] - 1.15,
        maxX: issue.position[0] + 1.15,
        minZ: issue.position[2] - 1.15,
        maxZ: issue.position[2] + 1.15,
      }, cameraProjection));
    },
    [cameraProjection, requestFocusPose, selectFurniture, selectWall]
  );

  const canvasBg = isNight ? '#12161d' : '#f5f5f2';
  const plinthColor = isNight ? '#1a202b' : '#ebe9e3';

  return (
    <div
      className="viewport-container"
      onPointerUp={finishDrag}
      onContextMenu={(e) => {
        if (isEditFloorplan && editMode === 'draw_wall' && pendingWallStart) {
          e.preventDefault();
          setPendingWallStart(null);
        }
      }}
    >
      {collisionWarning && (
        <div className="collision-toast" role="alert">
          <span>{collisionWarning}</span>
          <button type="button" onClick={clearCollisionWarning}>关闭</button>
        </div>
      )}
      {stress50Active && (
        <div className="stress-mode-badge" aria-live="polite">50 件家具模式 · 当前 {furniture.length} 件 · {stressFps === null ? 'FPS 采样中' : `${stressFps} FPS`}</div>
      )}

      {/* Spatial Edit Toolbar — ONLY visible in `编辑平面图` mode */}
      {isEditFloorplan && (
        <>
          <div className="stage-edit-pill" role="toolbar" aria-label="平面图编辑工具栏">
            <button
              type="button"
              className="stage-pill-btn"
              disabled={!canUndo}
              onClick={undo}
              title="撤销上一步 (⌘Z / Ctrl+Z)"
            >
              <Undo2 size={13} style={{ verticalAlign: '-2px', marginRight: 3 }} />
              撤销
            </button>
            <button
              type="button"
              className="stage-pill-btn"
              disabled={!canRedo}
              onClick={redo}
              title="重做 (⇧⌘Z / Ctrl+Y)"
            >
              <Redo2 size={13} style={{ verticalAlign: '-2px', marginRight: 3 }} />
              重做
            </button>

            <div className="stage-divider" />

            <button
              type="button"
              className={`stage-pill-btn ${editMode === 'select' ? 'active' : ''}`}
              onClick={() => setEditMode('select')}
              title="点选墙体或拖拽家具摆位"
            >
              <MousePointer2 size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              选择 / 摆位
            </button>
            <button
              type="button"
              className={`stage-pill-btn ${editMode === 'draw_wall' ? 'active' : ''}`}
              onClick={() => setEditMode('draw_wall')}
              title="在地面依次点击起点与终点绘制墙体（按住 Shift 正交对齐）"
            >
              <PenTool size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              绘制墙体
            </button>

            {selectedItem && (
              <>
                <div className="stage-divider" />
                <button
                  type="button"
                  className="stage-pill-btn"
                  onClick={() => rotateFurniture(selectedItem.id, Math.PI / 6)}
                  title="旋转 30° (快捷键 R)"
                >
                  <RotateCw size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                  旋转 30°
                </button>
                <button
                  type="button"
                  className="stage-pill-btn"
                  style={{ color: 'var(--danger)' }}
                  onClick={() => deleteFurniture(selectedItem.id)}
                  title="删除选中家具 (Delete / Backspace)"
                >
                  <Trash2 size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                  移除家具
                </button>
              </>
            )}

            {selectedWall && (
              <>
                <div className="stage-divider" />
                <button
                  type="button"
                  className="stage-pill-btn"
                  style={{ color: 'var(--danger)' }}
                  onClick={() => deleteWall(selectedWall.id)}
                  title="删除当前选中墙体 (Delete / Backspace)"
                >
                  <Trash2 size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                  删除墙体
                </button>
              </>
            )}
          </div>

          {editMode === 'draw_wall' && (
            <div className="stage-edit-hint">
              <span>
                {pendingWallStart
                  ? '移动鼠标预览墙体（按住 Shift 水平/垂直对齐），点击确定终点'
                  : '点击地面确定新墙体起点（按 Esc 退出画墙）'}
              </span>
              {pendingWallStart && (
                <button
                  type="button"
                  className="hint-cancel-btn"
                  onClick={() => { setPendingWallStart(null); setHoverWallEnd(null); setWallSnapKind(null); }}
                >
                  <X size={12} />
                  取消起点
                </button>
              )}
            </div>
          )}

          <div className={`spatial-audit-panel ${spatialAuditOpen ? 'open' : 'collapsed'}`}>
            <button
              type="button"
              className="spatial-audit-head"
              onClick={() => setSpatialAuditOpen((open) => !open)}
              aria-expanded={spatialAuditOpen}
              title="空间检查只提示问题，不阻止撤销"
            >
              <span className="spatial-audit-title">
                <AlertTriangle size={13} />
                空间检查
              </span>
              <span className={`spatial-audit-count ${spatialIssues.length > 0 ? 'warn' : 'ok'}`}>
                {spatialIssues.length > 0 ? spatialIssues.length : '通过'}
              </span>
              {spatialAuditOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            {spatialAuditOpen && (
              <div className="spatial-audit-body">
                {spatialIssues.length === 0 ? (
                  <div className="spatial-audit-clear">
                    <CheckCircle2 size={13} />
                    未发现越界、重叠或过短墙体
                  </div>
                ) : (
                  <>
                    <div className="spatial-audit-summary">发现 {spatialIssues.length} 项，点击可定位（可继续撤销）</div>
                    <div className="spatial-audit-list">
                      {spatialIssues.slice(0, 6).map((issue) => (
                        <button
                          key={issue.id}
                          type="button"
                          className="spatial-audit-item"
                          onClick={() => handleIssueClick(issue)}
                        >
                          <span className={`spatial-audit-dot ${issue.kind}`} />
                          <span>{issue.label}</span>
                        </button>
                      ))}
                    </div>
                    {spatialIssues.length > 6 && (
                      <div className="spatial-audit-more">另有 {spatialIssues.length - 6} 项，可先修复当前列表</div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* Bottom-Center Floating Mini Toolbar (3D 空间 | 2D 平面 | 重置视角 | − +) */}
      <div className="stage-bottom-pill" aria-label="空间视角控制栏">
        <button
          type="button"
          className={`stage-pill-btn ${cameraProjection === '3d' ? 'active' : ''}`}
          onClick={() => setCameraProjection('3d')}
        >
          3D 空间
        </button>
        <button
          type="button"
          className={`stage-pill-btn ${cameraProjection === '2d' ? 'active' : ''}`}
          onClick={() => setCameraProjection('2d')}
        >
          2D 平面
        </button>
        <div className="stage-divider" />
        <button type="button" className="stage-pill-btn" onClick={handleResetView}>
          重置视角
        </button>
        <div className="stage-divider" />
        <button
          type="button"
          className="stage-zoom-btn"
          onClick={() => stepCameraZoom(-1)}
          aria-label="缩小视角"
        >
          −
        </button>
        <button
          type="button"
          className="stage-zoom-btn"
          onClick={() => stepCameraZoom(1)}
          aria-label="放大视角"
        >
          +
        </button>
      </div>

      <Canvas
        frameloop={stress50Active ? 'always' : 'demand'}
        shadows
        dpr={[1, 1.5]}
        camera={{ position: [7.2, 13.8, 9.5], fov: 36, near: 0.1, far: 80 }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
      >
        <color attach="background" args={[canvasBg]} />
        <DemandInvalidator />
        <StressFpsProbe active={stress50Active} onSample={setStressFps} />
        <CameraRigController
          controlsRef={controlsRef}
          projection={cameraProjection}
          resetTick={cameraResetTick}
          zoomImpulse={zoomImpulse}
          focusRequest={focusRequest}
          focusActiveRef={focusActiveRef}
        />

        {/* Soft Natural Architectural Daylight vs Serene Evening Illumination */}
        <ambientLight intensity={isNight ? 0.34 : 1.15} color={isNight ? '#cbd5e1' : '#fffdf9'} />
        <hemisphereLight
          args={[
            isNight ? '#334155' : '#ffffff',
            isNight ? '#1e242b' : '#e7e0d3',
            isNight ? 0.35 : 0.65,
          ]}
        />
        <directionalLight
          position={[9, 15, 8]}
          intensity={isNight ? 0.28 : 1.25}
          color={isNight ? '#94a3b8' : '#fffaf0'}
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
          shadow-bias={-0.0004}
        />
        <directionalLight
          position={[-7, 8, -5]}
          intensity={isNight ? 0.16 : 0.28}
          color={isNight ? '#64748b' : '#eef3ff'}
        />

        <OrbitControls
          ref={controlsRef}
          makeDefault
          enabled={!draggingId}
          enableRotate={cameraProjection === '3d'}
          maxPolarAngle={cameraProjection === '2d' ? 0.05 : Math.PI / 2.15}
          minDistance={4.5}
          maxDistance={25}
          target={[0, 0.3, 0]}
          onStart={() => {
            focusActiveRef.current = false;
          }}
        />

        {/* Architectural Maquette Plinth Base */}
        <mesh position={[0, -0.11, 0]} receiveShadow>
          <boxGeometry args={[10.5, 0.22, 7.7]} />
          <meshStandardMaterial color={plinthColor} roughness={0.92} metalness={0.01} />
        </mesh>

        {/* Drafting grid stays subtle in 2D and becomes clearer while editing. */}
        {(isEditFloorplan || cameraProjection === '2d') && (
          <Grid
            args={[11, 8]}
            cellSize={cameraProjection === '2d' ? 0.25 : 0.5}
            cellThickness={cameraProjection === '2d' ? 0.62 : 0.5}
            cellColor={isNight ? '#2d3646' : cameraProjection === '2d' ? '#d8d4c9' : '#dcd9d0'}
            sectionSize={1}
            sectionThickness={cameraProjection === '2d' ? 1.05 : 0.9}
            sectionColor={isNight ? '#46536a' : cameraProjection === '2d' ? '#b7b1a3' : '#c6c2b8'}
            position={[0, 0.012, 0]}
            fadeDistance={20}
          />
        )}

        {/* Active Elevation-Locked Drag Plane (active only while dragging furniture) */}
        {draggingId && (
          <mesh
            rotation={[-Math.PI / 2, 0, 0]}
            position={[0, dragPlaneY, 0]}
            onPointerMove={handleElevationDragMove}
            onPointerUp={finishDrag}
          >
            <planeGeometry args={[40, 40]} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
          </mesh>
        )}

        {/* Base Floor Interaction Plane (Deselect & Wall Drawing) */}
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0, 0]}
          onPointerDown={handleFloorPointerDown}
          onPointerMove={handleFloorPointerMove}
          onPointerUp={finishDrag}
          onClick={handleFloorClick}
        >
          <planeGeometry args={[28, 24]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>

        {/* Wall Drawing Start Anchor + Rubber-Band Live Preview Wall */}
        {isEditFloorplan && editMode === 'draw_wall' && pendingWallStart && (
          <>
            <mesh position={[pendingWallStart[0], 0.12, pendingWallStart[1]]}>
              <sphereGeometry args={[0.11, 16, 16]} />
              <meshBasicMaterial color="#e59a3c" />
            </mesh>
            {hoverWallEnd && <PreviewWallMesh start={pendingWallStart} end={hoverWallEnd} snapKind={wallSnapKind} />}
          </>
        )}

        {/* Rooms: distinct warm floor tones, selection outline, and double-click focus. */}
        {rooms.map((room, index) => (
          <RoomOakFloor
            key={room.id}
            room={room}
            index={index}
            theme={theme}
            isPlan={cameraProjection === '2d'}
            isSelected={room.id === selectedRoomId}
            onDoubleClick={(targetRoom) => focusRoom(targetRoom, true)}
          />
        ))}

        {cameraProjection === '2d' && rooms
          .filter((room) => room.id !== selectedRoomId)
          .map((room) => (
            <RoomPlanLabel key={`plan-label-${room.id}`} room={room} onFocus={() => focusRoom(room, true)} />
          ))}

        {cameraProjection === '2d' && (
          <PlanDimensions bounds={floorplanBounds} theme={theme} />
        )}

        {selectedRoom && (
          <RoomInfoLayer
            room={selectedRoom}
            projection={cameraProjection}
            onFocus={() => focusRoom(selectedRoom, false)}
          />
        )}

        {/* Architectural Cutaway Walls (Clickable & Deletable in `编辑平面图` mode) */}
        {walls.map((wall) => (
          <ArchitecturalWall
            key={wall.id}
            wall={wall}
            theme={theme}
            isPlan={cameraProjection === '2d'}
            floorplanBounds={floorplanBounds}
            isSelected={isEditFloorplan && wall.id === selectedWallId}
            canSelect={isEditFloorplan && editMode === 'select' && !draggingId}
            onSelect={selectWall}
          />
        ))}

        {/* Furniture & Smart Devices */}
        {furniture.map((item) => (
          <FurnitureNode3D
            key={item.id}
            item={item}
            theme={theme}
            isSelected={item.id === selectedFurnitureId}
            canDrag={isEditFloorplan && editMode === 'select'}
            ignorePointer={isEditFloorplan && editMode === 'draw_wall'}
            showPlanHandles={cameraProjection === '2d' && isEditFloorplan && editMode === 'select'}
            onSelect={selectFurniture}
            onStartDrag={handleStartDrag}
            onRotate={handleRotateFurniture}
          />
        ))}
      </Canvas>
    </div>
  );
};
