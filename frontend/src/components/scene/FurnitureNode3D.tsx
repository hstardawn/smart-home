import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import { canonicalToThreeTransform } from '../../adapters/home3dAdapter';
import { useDeviceStore } from '../../stores/useDeviceStore';
import type { ThemeMode } from '../../stores/useThemeStore';
import type { FurnitureItem } from '../../types/schema';

interface FurnitureNode3DProps {
  item: FurnitureItem;
  theme: ThemeMode;
  isSelected: boolean;
  canDrag: boolean;
  ignorePointer?: boolean;
  showPlanHandles?: boolean;
  onSelect: (id: string) => void;
  onStartDrag: (id: string, e: ThreeEvent<PointerEvent>) => void;
  onRotate?: (id: string) => void;
}

/**
 * Pure helper: map color temperature (2700K - 6500K) into gentle warm-to-daylight RGB [0..1].
 * Zero allocations inside useFrame.
 */
function kelvinToSoftRgb(kelvin: number): [number, number, number] {
  const clamped = Math.max(2700, Math.min(6500, kelvin));
  const t = (clamped - 2700) / (6500 - 2700);
  const r = 1.0 - 0.1 * t;
  const g = 0.72 + 0.22 * t;
  const b = 0.38 + 0.58 * t;
  return [r, g, b];
}

export const FurnitureNode3D: React.FC<FurnitureNode3DProps> = React.memo(
  ({ item, theme, isSelected, canDrag, ignorePointer = false, showPlanHandles = false, onSelect, onStartDrag, onRotate }) => {
    const invalidate = useThree((s) => s.invalidate);
    const device = useDeviceStore((s) => (item.deviceId ? s.devicesById[item.deviceId] : undefined));

    const transform = useMemo(() => canonicalToThreeTransform(item), [item]);
    const [w, h, d] = transform.dimensions;

    const leftCurtainRef = useRef<THREE.Mesh>(null);
    const rightCurtainRef = useRef<THREE.Mesh>(null);
    const curtainProgressRef = useRef<number>(
      item.category === 'curtain' ? Number(device?.state.openness ?? 50) / 100 : 0.5
    );
    const acLouverRef = useRef<THREE.Mesh>(null);
    const lockBoltRef = useRef<THREE.Mesh>(null);
    const lockProgressRef = useRef<number>(item.category === 'lock' && device?.state.locked === false ? 1 : 0);
    const lightMatRef = useRef<THREE.MeshStandardMaterial>(null);
    const pointLightRef = useRef<THREE.PointLight>(null);

    const lightPower = item.category === 'light' ? Boolean(device?.state.power) : false;
    const lightBrightness = item.category === 'light' ? Number(device?.state.brightness ?? 80) : 0;
    const lightKelvin = item.category === 'light' ? Number(device?.state.colorTemp ?? 4000) : 4000;

    const curtainTargetOpenness =
      item.category === 'curtain'
        ? Math.max(0, Math.min(100, Number(device?.state.openness ?? 50))) / 100
        : 0;

    const acPower = item.category === 'ac' ? Boolean(device?.state.power) : false;
    const acMode = item.category === 'ac' ? String(device?.state.mode ?? 'cool') : 'cool';
    const lockLocked = item.category === 'lock' ? Boolean(device?.state.locked ?? true) : true;

    const isNight = theme === 'night';

    // Update light emissive & warm room illumination outside useFrame
    useEffect(() => {
      if (item.category !== 'light') return;
      const [r, g, b] = kelvinToSoftRgb(lightKelvin);
      const norm = Math.max(0, Math.min(1, lightBrightness / 100));

      if (lightMatRef.current) {
        lightMatRef.current.emissive.setRGB(r, g, b);
        lightMatRef.current.emissiveIntensity = lightPower ? (isNight ? 1.35 : 0.75) * (0.4 + norm * 0.8) : 0;
      }
      if (pointLightRef.current) {
        pointLightRef.current.color.setRGB(r, g, b);
        pointLightRef.current.intensity = lightPower ? norm * (isNight ? 6.5 : 3.4) : 0;
      }
      invalidate();
    }, [item.category, lightPower, lightBrightness, lightKelvin, isNight, invalidate]);

    useEffect(() => {
      invalidate();
    }, [curtainTargetOpenness, acPower, acMode, lockLocked, theme, invalidate]);

    /**
     * 30 FPS performance red-line compliance:
     * ZERO `new THREE.Vector3()`, ZERO `new THREE.Color()`, ZERO `setState()` in useFrame.
     */
    useFrame((state, delta) => {
      const dt = Math.min(delta, 0.05);

      if (item.category === 'curtain' && leftCurtainRef.current && rightCurtainRef.current) {
        const diff = curtainTargetOpenness - curtainProgressRef.current;
        if (Math.abs(diff) > 0.004) {
          curtainProgressRef.current += diff * Math.min(1, dt * 8);
          invalidate();
        } else {
          curtainProgressRef.current = curtainTargetOpenness;
        }

        const openRatio = curtainProgressRef.current;
        const panelScaleX = 1.0 - openRatio * 0.82;
        const halfWidth = w * 0.5;
        const panelOffset = halfWidth * 0.5 + openRatio * (halfWidth * 0.41);

        leftCurtainRef.current.scale.x = panelScaleX;
        leftCurtainRef.current.position.x = -panelOffset;
        rightCurtainRef.current.scale.x = panelScaleX;
        rightCurtainRef.current.position.x = panelOffset;
      }

      if (item.category === 'ac' && acLouverRef.current) {
        const targetAngle = acPower ? 0.42 + Math.sin(state.clock.elapsedTime * 1.3) * 0.18 : 0.02;
        const diff = targetAngle - acLouverRef.current.rotation.x;
        if (Math.abs(diff) > 0.005) {
          acLouverRef.current.rotation.x += diff * Math.min(1, dt * 6);
        }
        if (acPower && isSelected) {
          invalidate();
        }
      }

      if (item.category === 'lock' && lockBoltRef.current) {
        const target = lockLocked ? 0 : 1;
        const diff = target - lockProgressRef.current;
        if (Math.abs(diff) > 0.004) {
          lockProgressRef.current += diff * Math.min(1, dt * 10);
          lockBoltRef.current.position.x = lockProgressRef.current * w * 0.14;
          invalidate();
        }
      }
    });

    const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
      if (ignorePointer) return;
      if (e.button !== 0) return;
      e.stopPropagation();
      onSelect(item.id);
      if (canDrag) {
        onStartDrag(item.id, e);
      }
    };

    // Build concise human-readable callout text (only rendered for selected item)
    let calloutMetric = '';
    let dotClass = '';
    if (device) {
      if (item.category === 'light') {
        calloutMetric = lightPower ? `${lightBrightness}%` : '已关闭';
        dotClass = lightPower ? 'amber' : '';
      } else if (item.category === 'ac') {
        calloutMetric = acPower ? `${device.state.targetTemp}°C` : '已关闭';
        dotClass = acPower ? 'blue' : '';
      } else if (item.category === 'curtain') {
        const pct = Math.round(curtainTargetOpenness * 100);
        calloutMetric = pct === 0 ? '已闭合' : `开启 ${pct}%`;
        dotClass = pct > 0 ? 'amber' : '';
      } else if (item.category === 'lock') {
        calloutMetric = lockLocked ? '已上锁' : '已解锁';
        dotClass = lockLocked ? 'green' : 'amber';
      }
    }

    const sofaFabric = isNight ? '#7c7265' : '#ebe3d5';
    const oakWood = isNight ? '#7c5f42' : '#c6a279';
    const linenWhite = isNight ? '#9ca3af' : '#f7f5f0';
    const floorLocalY = -item.position[1] - h * 0.5 + 0.032;
    const hasFloorContact = item.position[1] <= 0.15 && !['light', 'curtain', 'ac', 'lock'].includes(item.category);
    const contactRadius = Math.max(w, d) * 0.5 + 0.12;

    return (
      <group position={transform.position} rotation={transform.rotation} onPointerDown={handlePointerDown}>
        {hasFloorContact && (
          <mesh position={[0, floorLocalY, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[contactRadius * 0.88, contactRadius * 0.66, 1]}>
            <circleGeometry args={[1, 18]} />
            <meshBasicMaterial color="#27303c" transparent opacity={isNight ? 0.22 : 0.09} depthWrite={false} />
          </mesh>
        )}

        {/* Subtle warm floor halo when selected */}
        {isSelected && (
          <mesh position={[0, -item.position[1] - h * 0.5 + 0.025, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[Math.max(w, d) * 0.54, Math.max(w, d) * 0.62, 32]} />
            <meshBasicMaterial color="#e59a3c" transparent opacity={0.72} side={THREE.DoubleSide} />
          </mesh>
        )}

        {isSelected && (
          <mesh>
            <boxGeometry args={[w + 0.035, h + 0.035, d + 0.035]} />
            <meshBasicMaterial color="#e59a3c" transparent opacity={0.32} wireframe depthWrite={false} />
          </mesh>
        )}

        {/* Architectural Maquette Models */}
        {item.category === 'light' ? (
          <group>
            {/* Ceiling stem */}
            <mesh position={[0, h * 0.65, 0]}>
              <cylinderGeometry args={[0.015, 0.015, h * 0.8, 10]} />
              <meshStandardMaterial color={isNight ? '#64748b' : '#94a3b8'} />
            </mesh>
            {/* Warm linen drum shade */}
            <mesh castShadow>
              <cylinderGeometry args={[w * 0.44, w * 0.5, h, 28]} />
              <meshStandardMaterial
                ref={lightMatRef}
                color={lightPower ? '#fff6e4' : isNight ? '#3b4454' : '#e4e6eb'}
                roughness={0.55}
                metalness={0.04}
              />
            </mesh>
            <pointLight
              ref={pointLightRef}
              position={[0, -0.22, 0]}
              distance={7.5}
              decay={1.8}
              intensity={0}
            />
          </group>
        ) : item.category === 'curtain' ? (
          <group>
            {/* Minimalist wood/matte rail */}
            <mesh position={[0, h * 0.5 - 0.03, 0]}>
              <boxGeometry args={[w + 0.14, 0.045, 0.06]} />
              <meshStandardMaterial color={oakWood} roughness={0.6} />
            </mesh>
            {/* Sheer linen left & right drapes */}
            <mesh ref={leftCurtainRef} position={[-w * 0.25, -0.02, 0]} castShadow>
              <boxGeometry args={[w * 0.49, h - 0.06, d * 0.55]} />
              <meshStandardMaterial
                color={isNight ? '#cbd5e1' : '#fcfbf8'}
                roughness={0.9}
                transparent
                opacity={isNight ? 0.68 : 0.86}
              />
            </mesh>
            <mesh ref={rightCurtainRef} position={[w * 0.25, -0.02, 0]} castShadow>
              <boxGeometry args={[w * 0.49, h - 0.06, d * 0.55]} />
              <meshStandardMaterial
                color={isNight ? '#cbd5e1' : '#fcfbf8'}
                roughness={0.9}
                transparent
                opacity={isNight ? 0.68 : 0.86}
              />
            </mesh>
          </group>
        ) : item.category === 'ac' ? (
          <group>
            <mesh castShadow receiveShadow>
              <boxGeometry args={[w, h, d]} />
              <meshStandardMaterial color={isNight ? '#323c4d' : '#ffffff'} roughness={0.32} />
            </mesh>
            {/* Subtle mode status dot */}
            <mesh position={[w * 0.36, h * 0.08, d * 0.51]}>
              <circleGeometry args={[0.028, 16]} />
              <meshStandardMaterial
                color={acPower ? (acMode === 'heat' ? '#e59a3c' : '#3b82f6') : '#64748b'}
                emissive={acPower ? (acMode === 'heat' ? '#e59a3c' : '#3b82f6') : '#000000'}
                emissiveIntensity={acPower ? 1.5 : 0}
              />
            </mesh>
            {/* Louver vane */}
            <mesh ref={acLouverRef} position={[0, -h * 0.34, d * 0.44]}>
              <boxGeometry args={[w * 0.88, 0.04, 0.07]} />
              <meshStandardMaterial color={isNight ? '#475569' : '#e2e8f0'} roughness={0.4} />
            </mesh>
          </group>
        ) : item.category === 'sofa' ? (
          <group>
            {/* Oak base frame */}
            <mesh position={[0, -h * 0.38, 0]} castShadow receiveShadow>
              <boxGeometry args={[w * 0.98, h * 0.16, d * 0.94]} />
              <meshStandardMaterial color={oakWood} roughness={0.7} />
            </mesh>
            {/* Seat cushions */}
            <mesh position={[0, -h * 0.14, d * 0.05]} castShadow receiveShadow>
              <boxGeometry args={[w * 0.88, h * 0.34, d * 0.82]} />
              <meshStandardMaterial color={sofaFabric} roughness={0.88} />
            </mesh>
            {/* Backrest */}
            <mesh position={[0, h * 0.16, -d * 0.34]} castShadow receiveShadow>
              <boxGeometry args={[w * 0.96, h * 0.62, d * 0.24]} />
              <meshStandardMaterial color={sofaFabric} roughness={0.88} />
            </mesh>
            {/* Left & Right Armrests */}
            <mesh position={[-w * 0.44, 0.02, 0]} castShadow>
              <boxGeometry args={[w * 0.11, h * 0.56, d * 0.92]} />
              <meshStandardMaterial color={sofaFabric} roughness={0.88} />
            </mesh>
            <mesh position={[w * 0.44, 0.02, 0]} castShadow>
              <boxGeometry args={[w * 0.11, h * 0.56, d * 0.92]} />
              <meshStandardMaterial color={sofaFabric} roughness={0.88} />
            </mesh>
          </group>
        ) : item.category === 'bed' ? (
          <group>
            {/* Oak bed platform */}
            <mesh position={[0, -h * 0.26, 0]} castShadow receiveShadow>
              <boxGeometry args={[w, h * 0.36, d]} />
              <meshStandardMaterial color={oakWood} roughness={0.68} />
            </mesh>
            {/* Headboard */}
            <mesh position={[0, h * 0.24, -d * 0.46]} castShadow>
              <boxGeometry args={[w, h * 0.88, 0.12]} />
              <meshStandardMaterial color={oakWood} roughness={0.68} />
            </mesh>
            {/* Soft linen mattress & duvet */}
            <mesh position={[0, 0.04, 0.04]} castShadow receiveShadow>
              <boxGeometry args={[w * 0.92, h * 0.34, d * 0.88]} />
              <meshStandardMaterial color={linenWhite} roughness={0.92} />
            </mesh>
            {/* Pillows */}
            <mesh position={[-w * 0.23, h * 0.26, -d * 0.28]} castShadow>
              <boxGeometry args={[w * 0.34, 0.11, 0.34]} />
              <meshStandardMaterial color={sofaFabric} roughness={0.9} />
            </mesh>
            <mesh position={[w * 0.23, h * 0.26, -d * 0.28]} castShadow>
              <boxGeometry args={[w * 0.34, 0.11, 0.34]} />
              <meshStandardMaterial color={sofaFabric} roughness={0.9} />
            </mesh>
          </group>
        ) : item.category === 'table' ? (
          <group>
            {/* Tabletop */}
            <mesh position={[0, h * 0.42, 0]} castShadow receiveShadow>
              <boxGeometry args={[w, 0.06, d]} />
              <meshStandardMaterial color={oakWood} roughness={0.62} />
            </mesh>
            {/* 4 Corner Legs */}
            {[
              [-w * 0.43, -d * 0.41],
              [w * 0.43, -d * 0.41],
              [-w * 0.43, d * 0.41],
              [w * 0.43, d * 0.41],
            ].map(([lx, lz], idx) => (
              <mesh key={idx} position={[lx, -0.03, lz]} castShadow>
                <boxGeometry args={[0.055, h * 0.88, 0.055]} />
                <meshStandardMaterial color={oakWood} roughness={0.68} />
              </mesh>
            ))}
          </group>
        ) : item.category === 'lock' ? (
          <group>
            <mesh castShadow>
              <boxGeometry args={[w, h, d]} />
              <meshStandardMaterial color="#2c323d" metalness={0.45} roughness={0.35} />
            </mesh>
            <mesh ref={lockBoltRef} position={[0, h * 0.08, d * 0.56]}>
              <boxGeometry args={[w * 0.42, h * 0.14, d * 0.28]} />
              <meshStandardMaterial
                color={lockLocked ? '#94a3b8' : '#e59a3c'}
                metalness={0.58}
                roughness={0.3}
              />
            </mesh>
            <mesh position={[0, 0.06, d * 0.52]}>
              <circleGeometry args={[0.03, 16]} />
              <meshStandardMaterial
                color={lockLocked ? '#10b981' : '#e59a3c'}
                emissive={lockLocked ? '#10b981' : '#e59a3c'}
                emissiveIntensity={1.4}
              />
            </mesh>
          </group>
        ) : (
          <group>
            <mesh castShadow receiveShadow>
              <boxGeometry args={[w, h, d]} />
              <meshStandardMaterial color={item.category === 'appliance' ? (isNight ? '#536071' : '#eef0f2') : oakWood} roughness={0.72} />
            </mesh>
            <mesh position={[0, h * 0.47, 0]} castShadow>
              <boxGeometry args={[w * 1.015, 0.04, d * 1.015]} />
              <meshStandardMaterial color={isNight ? '#8a735a' : '#d7b58c'} roughness={0.58} />
            </mesh>
          </group>
        )}

        {showPlanHandles && isSelected && (
          <group position={[0, floorLocalY + 0.012, 0]}>
            {[
              { pos: [0, 0, d * 0.5 + 0.07] as [number, number, number], size: [w + 0.18, 0.012, 0.024] as [number, number, number] },
              { pos: [0, 0, -d * 0.5 - 0.07] as [number, number, number], size: [w + 0.18, 0.012, 0.024] as [number, number, number] },
              { pos: [w * 0.5 + 0.07, 0, 0] as [number, number, number], size: [0.024, 0.012, d + 0.18] as [number, number, number] },
              { pos: [-w * 0.5 - 0.07, 0, 0] as [number, number, number], size: [0.024, 0.012, d + 0.18] as [number, number, number] },
            ].map((edge, index) => (
              <mesh key={index} position={edge.pos}>
                <boxGeometry args={edge.size} />
                <meshBasicMaterial color="#e59a3c" />
              </mesh>
            ))}
            <mesh position={[0, 0, d * 0.5 + 0.22]}>
              <boxGeometry args={[0.018, 0.01, 0.18]} />
              <meshBasicMaterial color="#e59a3c" />
            </mesh>
            <mesh
              position={[0, 0, d * 0.5 + 0.39]}
              rotation={[-Math.PI / 2, 0, 0]}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onRotate?.(item.id);
              }}
            >
              <circleGeometry args={[0.12, 20]} />
              <meshBasicMaterial color="#e59a3c" />
            </mesh>
            <mesh position={[0, 0.006, d * 0.5 + 0.39]} rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry args={[0.105, 0.14, 24]} />
              <meshBasicMaterial color="#fff7e8" />
            </mesh>
          </group>
        )}

        {/* Single Minimal Translucent Floating Callout ONLY on Selected Item */}
        {isSelected && (
          <Html
            position={[0, h * 0.5 + 0.36, 0]}
            center
            zIndexRange={[20, 0]}
            style={{ pointerEvents: 'none' }}
          >
            <div className="floating-device-callout">
              <span className={`callout-status-dot ${dotClass}`} />
              <span className="callout-label">
                {item.name}
                {calloutMetric ? ` · ${calloutMetric}` : ''}
              </span>
            </div>
          </Html>
        )}
      </group>
    );
  }
);

FurnitureNode3D.displayName = 'FurnitureNode3D';
