import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Grid, Html, OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { MousePointer2, PenTool, Redo2, RotateCw, Trash2, Undo2, X } from 'lucide-react';
import { roundMeters, wallToThreeGeometry } from '../../adapters/home3dAdapter';
import { canEditFloorplan, useAuthStore } from '../../stores/useAuthStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import {
  useThemeStore,
  type CameraProjectionMode,
  type ThemeMode,
} from '../../stores/useThemeStore';
import type { RoomDef, WallSegment } from '../../types/schema';
import { snapWallPoint, type WallSnapKind } from '../../utils/spatial';
import { FurnitureNode3D } from './FurnitureNode3D';

// Pre-allocated module-level scratch math objects (ZERO runtime allocations during drag or zoom)
const PLANE_UP = new THREE.Vector3(0, 1, 0);
const SCRATCH_DRAG_PLANE = new THREE.Plane();
const SCRATCH_HIT_PT = new THREE.Vector3();
const SCRATCH_ZOOM_OFFSET = new THREE.Vector3();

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
}> = ({ controlsRef, projection, resetTick, zoomImpulse }) => {
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);

  // Reset pose ONLY when projection switches or user clicks "重置视角"
  useEffect(() => {
    if (projection === '2d') {
      camera.position.set(0, 14.2, 0.01);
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
  }, [camera, controlsRef, projection, resetTick, invalidate]);

  // Angle-preserving dolly zoom when user clicks `+` or `−`
  useEffect(() => {
    if (zoomImpulse.tick === 0) return;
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
  }, [camera, controlsRef, zoomImpulse, invalidate]);

  return null;
};

const RoomOakFloor: React.FC<{ room: RoomDef; theme: ThemeMode }> = React.memo(({ room, theme }) => {
  const width = room.bounds.maxX - room.bounds.minX;
  const depth = room.bounds.maxZ - room.bounds.minZ;
  const cx = (room.bounds.minX + room.bounds.maxX) * 0.5;
  const cz = (room.bounds.minZ + room.bounds.maxZ) * 0.5;
  const floorColor = theme === 'night' ? '#4a3c2e' : room.color || '#dec5a4';

  return (
    <mesh position={[cx, 0.005, cz]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <planeGeometry args={[width, depth]} />
      <meshStandardMaterial color={floorColor} roughness={0.78} metalness={0.03} />
    </mesh>
  );
});
RoomOakFloor.displayName = 'RoomOakFloor';

const ArchitecturalWall: React.FC<{
  wall: WallSegment;
  theme: ThemeMode;
  isSelected: boolean;
  canSelect: boolean;
  onSelect: (wallId: string) => void;
}> = React.memo(({ wall, theme, isSelected, canSelect, onSelect }) => {
  const [hovered, setHovered] = useState(false);
  const invalidate = useThree((s) => s.invalidate);
  const geo = useMemo(() => wallToThreeGeometry(wall), [wall]);

  useEffect(() => {
    invalidate();
  }, [hovered, isSelected, invalidate]);

  const displayHeight = Math.min(wall.height, 0.85);
  const baseColor = theme === 'night' ? '#252c38' : '#faf8f3';
  const wallColor = isSelected
    ? '#e59a3c'
    : hovered && canSelect
      ? theme === 'night'
        ? '#364153'
        : '#f2eadc'
      : baseColor;

  return (
    <group position={[geo.center[0], displayHeight / 2, geo.center[2]]} rotation={[0, geo.rotationY, 0]}>
      <mesh
        castShadow
        receiveShadow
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
        <boxGeometry args={[geo.length, displayHeight, wall.thickness]} />
        <meshStandardMaterial color={wallColor} roughness={0.82} metalness={0.02} />
      </mesh>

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
  const editMode = useFloorplanStore((s) => s.editMode);
  const pendingWallStart = useFloorplanStore((s) => s.pendingWallStart);
  const canUndo = useFloorplanStore((s) => s.past.length > 0 && !s.stress50Active);
  const canRedo = useFloorplanStore((s) => s.future.length > 0 && !s.stress50Active);

  const selectFurniture = useFloorplanStore((s) => s.selectFurniture);
  const selectWall = useFloorplanStore((s) => s.selectWall);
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

  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragPlaneY, setDragPlaneY] = useState<number>(0);
  const [hoverWallEnd, setHoverWallEnd] = useState<[number, number] | null>(null);
  const [wallSnapKind, setWallSnapKind] = useState<WallSnapKind | null>(null);
  const [stressFps, setStressFps] = useState<number | null>(null);
  const dragOffsetRef = useRef<[number, number]>([0, 0]);
  const floorDownScreenRef = useRef<[number, number] | null>(null);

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

      // Clicking blank floor cleanly deselects current item/wall
      clearSelection();
    },
    [
      isEditFloorplan,
      editMode,
      pendingWallStart,
      computeSnappedWallPoint,
      setPendingWallStart,
      addWall,
      clearSelection,
    ]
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
        <button type="button" className="stage-pill-btn" onClick={triggerCameraReset}>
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

        <OrbitControls
          ref={controlsRef}
          makeDefault
          enabled={!draggingId}
          enableRotate={cameraProjection === '3d'}
          maxPolarAngle={cameraProjection === '2d' ? 0.05 : Math.PI / 2.15}
          minDistance={4.5}
          maxDistance={25}
          target={[0, 0.3, 0]}
        />

        {/* Architectural Maquette Plinth Base */}
        <mesh position={[0, -0.11, 0]} receiveShadow>
          <boxGeometry args={[10.5, 0.22, 7.7]} />
          <meshStandardMaterial color={plinthColor} roughness={0.92} metalness={0.01} />
        </mesh>

        {/* Alignment Grid ONLY appears when editing floorplan */}
        {isEditFloorplan && (
          <Grid
            args={[11, 8]}
            cellSize={0.5}
            cellThickness={0.5}
            cellColor={isNight ? '#2d3646' : '#dcd9d0'}
            sectionSize={1}
            sectionThickness={0.9}
            sectionColor={isNight ? '#3e4a5e' : '#c6c2b8'}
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

        {/* Rooms (Warm Oak Floors) */}
        {rooms.map((room) => (
          <RoomOakFloor key={room.id} room={room} theme={theme} />
        ))}

        {/* Architectural Cutaway Walls (Clickable & Deletable in `编辑平面图` mode) */}
        {walls.map((wall) => (
          <ArchitecturalWall
            key={wall.id}
            wall={wall}
            theme={theme}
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
            onSelect={selectFurniture}
            onStartDrag={handleStartDrag}
          />
        ))}
      </Canvas>
    </div>
  );
};
