"use client";

import { useMemo, useRef, useState } from "react";
import { Line, OrbitControls, Text } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type {
  PipelineStageInfo,
  PipelineStageState,
} from "@/components/DependencyGraph2D";
import type {
  DependencyGraph,
  DependencyNode,
  NodeHealth,
} from "@/types/repodoctor";

const HEALTH_COLOR: Record<NodeHealth, string> = {
  healthy: "#10b981",
  warning: "#f59e0b",
  bug: "#f43f5e",
};

const STAGE_COLOR: Record<PipelineStageState, string> = {
  pending: "#334155",
  active: "#22d3ee",
  done: "#10b981",
  failed: "#f43f5e",
};

interface PositionedNode {
  node: DependencyNode;
  position: [number, number, number];
}

function compute3DPositions(nodes: DependencyNode[]): PositionedNode[] {
  const count = nodes.length;
  if (count === 0) return [];

  return nodes.map((node, i) => {
    // Golden-angle spiral on a flattened neon plane below the pipeline
    const angle = i * 2.3999632297;
    const radius = 1.6 + Math.sqrt(i + 1) * 1.15;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const y =
      node.health === "bug"
        ? 0.45
        : node.health === "warning"
        ? 0.1
        : -0.3 + Math.sin(i * 0.7) * 0.25;
    return { node, position: [x, y, z] };
  });
}

function LinkParticles({
  segments,
}: {
  segments: Array<{ start: [number, number, number]; end: [number, number, number]; color: string }>;
}) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useFrame(({ clock }) => {
    const mesh = meshRef.current;
    if (!mesh || segments.length === 0) return;
    const t = clock.getElapsedTime();

    segments.forEach((seg, idx) => {
      const progress = (t * 0.45 + idx * 0.17) % 1;
      const x = seg.start[0] + (seg.end[0] - seg.start[0]) * progress;
      const y = seg.start[1] + (seg.end[1] - seg.start[1]) * progress;
      const z = seg.start[2] + (seg.end[2] - seg.start[2]) * progress;
      dummy.position.set(x, y, z);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      mesh.setMatrixAt(idx, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });

  if (segments.length === 0) return null;

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, segments.length]}>
      <sphereGeometry args={[0.075, 8, 8]} />
      <meshBasicMaterial color="#38bdf8" />
    </instancedMesh>
  );
}

function Pipeline3DHeader({ stages }: { stages: PipelineStageInfo[] }) {
  const positions: [number, number, number][] = useMemo(
    () => stages.map((_, idx) => [(idx - 2) * 2.8, 3.6, -1.5]),
    [stages]
  );

  const pipelineSegments = useMemo(
    () =>
      positions.slice(0, -1).map((start, idx) => ({
        start,
        end: positions[idx + 1],
        color: STAGE_COLOR[stages[idx].state],
      })),
    [positions, stages]
  );

  return (
    <group>
      {stages.map((stage, idx) => {
        const pos = positions[idx];
        const color = STAGE_COLOR[stage.state];
        return (
          <group key={stage.id} position={pos}>
            <mesh>
              <octahedronGeometry args={[0.38, 0]} />
              <meshStandardMaterial
                color={color}
                emissive={color}
                emissiveIntensity={stage.state === "active" ? 1.8 : 0.7}
                roughness={0.25}
                metalness={0.5}
              />
            </mesh>
            <Text
              position={[0, 0.68, 0]}
              fontSize={0.26}
              color="#e2e8f0"
              anchorX="center"
              anchorY="middle"
            >
              {stage.label}
            </Text>
          </group>
        );
      })}

      {pipelineSegments.map((seg, idx) => (
        <Line
          key={idx}
          points={[seg.start, seg.end]}
          color={seg.color}
          lineWidth={2}
          transparent
          opacity={0.75}
        />
      ))}

      <LinkParticles segments={pipelineSegments} />
    </group>
  );
}

function CameraFlyThrough({
  enabled,
  targets,
  controlsRef,
}: {
  enabled: boolean;
  targets: PositionedNode[];
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
}) {
  const { camera } = useThree();
  const desiredCam = useMemo(() => new THREE.Vector3(), []);
  const desiredLook = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ clock }) => {
    if (!enabled || targets.length === 0) return;
    const t = clock.getElapsedTime() * 0.35;
    const idx = Math.floor(t) % targets.length;
    const nodePos = targets[idx].position;

    desiredCam.set(
      nodePos[0] + Math.cos(t * 0.8) * 3.8,
      nodePos[1] + 2.4,
      nodePos[2] + Math.sin(t * 0.8) * 3.8
    );
    desiredLook.set(nodePos[0], nodePos[1], nodePos[2]);

    camera.position.lerp(desiredCam, 0.03);
    if (controlsRef.current) {
      controlsRef.current.target.lerp(desiredLook, 0.05);
      controlsRef.current.update();
    }
  });

  return null;
}

function GraphScene({
  graph,
  stages,
  selectedNodeId,
  flyThrough,
  onUserInteract,
  onSelectNode,
}: {
  graph: DependencyGraph;
  stages: PipelineStageInfo[];
  selectedNodeId: string | null;
  flyThrough: boolean;
  onUserInteract: () => void;
  onSelectNode: (node: DependencyNode) => void;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const controlsRef = useRef<OrbitControlsImpl | null>(null);

  const positioned = useMemo(() => compute3DPositions(graph.nodes), [graph.nodes]);
  const posMap = useMemo(() => {
    const map = new Map<string, [number, number, number]>();
    for (const p of positioned) map.set(p.node.id, p.position);
    return map;
  }, [positioned]);

  const linkSegments = useMemo(() => {
    return graph.links
      .map((l) => {
        const start = posMap.get(l.source);
        const end = posMap.get(l.target);
        if (!start || !end) return null;
        return { start, end, color: "#0ea5e9" };
      })
      .filter(
        (
          x
        ): x is {
          start: [number, number, number];
          end: [number, number, number];
          color: string;
        } => x !== null
      );
  }, [graph.links, posMap]);

  return (
    <>
      <color attach="background" args={["#040711"]} />
      <fog attach="fog" args={["#040711", 14, 34]} />
      <ambientLight intensity={0.45} />
      <pointLight position={[8, 10, 8]} intensity={1.4} color="#38bdf8" />
      <pointLight position={[-8, 6, -6]} intensity={0.9} color="#818cf8" />

      <gridHelper args={[28, 28, "#1e293b", "#0f172a"]} position={[0, -1.6, 0]} />

      <Pipeline3DHeader stages={stages} />

      {/* Dependency links + moving particles */}
      {linkSegments.map((seg, idx) => (
        <Line
          key={idx}
          points={[seg.start, seg.end]}
          color="#1e40af"
          lineWidth={1.2}
          transparent
          opacity={0.55}
        />
      ))}
      <LinkParticles segments={linkSegments} />

      {/* File / Folder Nodes */}
      {positioned.map(({ node, position }) => {
        const isSelected = selectedNodeId === node.id;
        const isHovered = hoveredId === node.id;
        const color = HEALTH_COLOR[node.health];
        const radius = node.grouped ? 0.34 : 0.24;

        return (
          <group key={node.id} position={position}>
            <mesh
              onClick={(e) => {
                e.stopPropagation();
                onSelectNode(node);
              }}
              onPointerOver={(e) => {
                e.stopPropagation();
                setHoveredId(node.id);
                document.body.style.cursor = "pointer";
              }}
              onPointerOut={() => {
                setHoveredId(null);
                document.body.style.cursor = "auto";
              }}
              scale={isSelected || isHovered ? 1.35 : 1}
            >
              <sphereGeometry args={[radius, 20, 20]} />
              <meshStandardMaterial
                color={color}
                emissive={color}
                emissiveIntensity={isSelected ? 1.8 : 0.85}
                roughness={0.2}
                metalness={0.3}
              />
            </mesh>

            {isSelected && (
              <mesh rotation={[Math.PI / 2, 0, 0]}>
                <ringGeometry args={[radius + 0.12, radius + 0.18, 24]} />
                <meshBasicMaterial color="#22d3ee" side={THREE.DoubleSide} />
              </mesh>
            )}

            {(isSelected || isHovered || positioned.length <= 18) && (
              <Text
                position={[0, radius + 0.24, 0]}
                fontSize={0.18}
                color={isSelected ? "#22d3ee" : "#cbd5e1"}
                anchorX="center"
                anchorY="middle"
              >
                {node.label}
              </Text>
            )}
          </group>
        );
      })}

      <CameraFlyThrough
        enabled={flyThrough}
        targets={positioned}
        controlsRef={controlsRef}
      />

      <OrbitControls
        ref={controlsRef}
        enableDamping
        dampingFactor={0.08}
        onStart={onUserInteract}
      />
    </>
  );
}

export default function DependencyGraphCanvas({
  graph,
  stages,
  selectedNodeId,
  flyThrough,
  onUserInteract,
  onSelectNode,
}: {
  graph: DependencyGraph;
  stages: PipelineStageInfo[];
  selectedNodeId: string | null;
  flyThrough: boolean;
  onUserInteract: () => void;
  onSelectNode: (node: DependencyNode) => void;
}) {
  return (
    <div className="h-96 w-full overflow-hidden rounded-xl border border-slate-800/90 bg-[#040711]">
      <Canvas
        camera={{ position: [0, 5.2, 11.5], fov: 50 }}
        dpr={[1, 1.75]}
      >
        <GraphScene
          graph={graph}
          stages={stages}
          selectedNodeId={selectedNodeId}
          flyThrough={flyThrough}
          onUserInteract={onUserInteract}
          onSelectNode={onSelectNode}
        />
      </Canvas>
    </div>
  );
}
