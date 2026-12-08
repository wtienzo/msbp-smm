"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import type { HashtagGraphEdge, HashtagGraphNode } from "@/lib/smm/hashtag-graph";

export interface HashtagSphereCanvasProps {
  nodes: HashtagGraphNode[];
  edges: HashtagGraphEdge[];
  selectedTagId: string | null;
  onSelectTag: (id: string) => void;
}

interface SpherePoint {
  node: HashtagGraphNode;
  x: number;
  y: number;
  z: number;
}

interface ProjectedNode {
  node: HashtagGraphNode;
  sx: number;
  sy: number;
  z: number;
  depth01: number;
  fontSize: number;
  halfW: number;
  halfH: number;
}

const DEFAULT_ROT_X = -0.22;
const DEFAULT_ROT_Y = 0.42;
const AUTO_SPIN_SPEED = 0.0032;
const INERTIA_DAMPING = 0.93;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function buildFibonacciPoints(nodes: HashtagGraphNode[]): SpherePoint[] {
  const count = nodes.length;
  if (count === 0) return [];
  if (count === 1) {
    return [{ node: nodes[0], x: 0, y: 0, z: 1 }];
  }

  return nodes.map((node, index) => {
    const y = 1 - ((index + 0.5) / count) * 2;
    const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = GOLDEN_ANGLE * index;
    return {
      node,
      x: Math.cos(theta) * radiusAtY,
      y,
      z: Math.sin(theta) * radiusAtY,
    };
  });
}

function rotatePoint(
  x: number,
  y: number,
  z: number,
  rotX: number,
  rotY: number
): { x: number; y: number; z: number } {
  const cosY = Math.cos(rotY);
  const sinY = Math.sin(rotY);
  const x1 = x * cosY - z * sinY;
  const z1 = x * sinY + z * cosY;

  const cosX = Math.cos(rotX);
  const sinX = Math.sin(rotX);
  const y2 = y * cosX - z1 * sinX;
  const z2 = y * sinX + z1 * cosX;

  return { x: x1, y: y2, z: z2 };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

export function HashtagSphereCanvas({
  nodes,
  edges,
  selectedTagId,
  onSelectTag,
}: HashtagSphereCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [showAllLinks, setShowAllLinks] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [autoSpin, setAutoSpin] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [hoveredTagId, setHoveredTagId] = useState<string | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 640, height: 460 });

  const spherePoints = useMemo(() => buildFibonacciPoints(nodes), [nodes]);

  const adjacencyMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const edge of edges) {
      if (!map.has(edge.source)) map.set(edge.source, new Set());
      if (!map.has(edge.target)) map.set(edge.target, new Set());
      map.get(edge.source)!.add(edge.target);
      map.get(edge.target)!.add(edge.source);
    }
    return map;
  }, [edges]);

  const maxCoOccurrence = useMemo(() => {
    let max = 1;
    for (const edge of edges) {
      if (edge.coOccurrenceCount > max) max = edge.coOccurrenceCount;
    }
    return max;
  }, [edges]);

  const rotRef = useRef({ x: DEFAULT_ROT_X, y: DEFAULT_ROT_Y });
  const velRef = useRef({ x: 0, y: 0 });
  const targetRotRef = useRef<{ x: number; y: number } | null>(null);
  const pointerRef = useRef<{
    active: boolean;
    pointerId: number | null;
    lastX: number;
    lastY: number;
    movedDistance: number;
  }>({
    active: false,
    pointerId: null,
    lastX: 0,
    lastY: 0,
    movedDistance: 0,
  });
  const projectedRef = useRef<ProjectedNode[]>([]);

  const stateRef = useRef({
    spherePoints,
    edges,
    adjacencyMap,
    maxCoOccurrence,
    selectedTagId,
    hoveredTagId,
    showAllLinks,
    autoSpin,
    prefersReducedMotion,
    canvasSize,
  });

  useEffect(() => {
    stateRef.current = {
      spherePoints,
      edges,
      adjacencyMap,
      maxCoOccurrence,
      selectedTagId,
      hoveredTagId,
      showAllLinks,
      autoSpin,
      prefersReducedMotion,
      canvasSize,
    };
  }, [
    spherePoints,
    edges,
    adjacencyMap,
    maxCoOccurrence,
    selectedTagId,
    hoveredTagId,
    showAllLinks,
    autoSpin,
    prefersReducedMotion,
    canvasSize,
  ]);

  // Respect prefers-reduced-motion: disable auto-spin by default when enabled
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

    const applyPreference = (matches: boolean) => {
      setPrefersReducedMotion(matches);
      if (matches) {
        setAutoSpin(false);
        velRef.current = { x: 0, y: 0 };
        targetRotRef.current = null;
      }
    };

    applyPreference(mediaQuery.matches);
    const handler = (event: MediaQueryListEvent) =>
      applyPreference(event.matches);
    mediaQuery.addEventListener("change", handler);
    return () => mediaQuery.removeEventListener("change", handler);
  }, []);

  // Observe container size for responsive HiDPI rendering
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(280, Math.round(rect.width));
      const height = Math.max(360, Math.min(500, Math.round(width * 0.72)));
      setCanvasSize((prev) =>
        prev.width === width && prev.height === height
          ? prev
          : { width, height }
      );
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Gently orient sphere toward externally selected node (when motion is allowed)
  useEffect(() => {
    if (!selectedTagId || pointerRef.current.active) return;
    const point = spherePoints.find((p) => p.node.id === selectedTagId);
    if (!point) return;

    const desiredY = Math.atan2(point.x, point.z);
    const cosY = Math.cos(desiredY);
    const sinY = Math.sin(desiredY);
    const z1 = point.x * sinY + point.z * cosY;
    const desiredX = Math.atan2(point.y, z1);

    if (prefersReducedMotion) {
      rotRef.current = { x: desiredX, y: desiredY };
      targetRotRef.current = null;
    } else {
      targetRotRef.current = { x: desiredX, y: desiredY };
    }
  }, [selectedTagId, spherePoints, prefersReducedMotion]);

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const {
      spherePoints: points,
      edges: currentEdges,
      adjacencyMap: adj,
      maxCoOccurrence: maxWeight,
      selectedTagId: currentSelectedId,
      hoveredTagId: currentHoveredId,
      showAllLinks: currentShowAll,
      canvasSize: size,
    } = stateRef.current;

    const dpr =
      typeof window !== "undefined"
        ? Math.min(window.devicePixelRatio || 1, 2)
        : 1;
    const targetW = Math.round(size.width * dpr);
    const targetH = Math.round(size.height * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const width = size.width;
    const height = size.height;
    const cx = width / 2;
    const cy = height / 2;
    const sphereRadius = Math.min(width, height) * 0.37;
    const rotX = rotRef.current.x;
    const rotY = rotRef.current.y;

    // Subtle paper-atelier backdrop gradient
    ctx.clearRect(0, 0, width, height);
    const bgGrad = ctx.createRadialGradient(
      cx,
      cy,
      sphereRadius * 0.1,
      cx,
      cy,
      Math.max(width, height) * 0.68
    );
    bgGrad.addColorStop(0, "#ffffff");
    bgGrad.addColorStop(0.62, "#f9f8f4");
    bgGrad.addColorStop(1, "#f1efe9");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Outer subtle sphere silhouette ring
    ctx.beginPath();
    ctx.arc(cx, cy, sphereRadius * 1.03, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(23, 25, 24, 0.06)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // 3D Sphere guide rings (equator + 2 orthogonal meridians)
    const drawGuideRing = (
      sampleFn: (angle: number) => { x: number; y: number; z: number }
    ) => {
      const steps = 64;
      ctx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const angle = (i / steps) * Math.PI * 2;
        const p = sampleFn(angle);
        const r = rotatePoint(p.x, p.y, p.z, rotX, rotY);
        const perspective = 3.2 / (3.2 - r.z * 0.72);
        const px = cx + r.x * sphereRadius * perspective;
        const py = cy + r.y * sphereRadius * perspective;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = "rgba(23, 25, 24, 0.065)";
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    drawGuideRing((a) => ({ x: Math.cos(a), y: 0, z: Math.sin(a) }));
    drawGuideRing((a) => ({ x: Math.cos(a), y: Math.sin(a), z: 0 }));
    drawGuideRing((a) => ({ x: 0, y: Math.sin(a), z: Math.cos(a) }));

    // Project all nodes
    const projected: ProjectedNode[] = [];
    const projectedById = new Map<string, ProjectedNode>();

    for (const pt of points) {
      const r = rotatePoint(pt.x, pt.y, pt.z, rotX, rotY);
      const perspective = 3.2 / (3.2 - r.z * 0.72);
      const sx = cx + r.x * sphereRadius * perspective;
      const sy = cy + r.y * sphereRadius * perspective;
      const depth01 = (r.z + 1) / 2;

      const clampedVelocity = Math.min(100, Math.max(0, pt.node.velocityScore));
      const baseFontSize = 12 + (clampedVelocity / 100) * 12; // 12px..24px
      const fontSize = Math.round(baseFontSize * (0.72 + depth01 * 0.34) * 10) / 10;

      ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const label = `#${pt.node.tag}`;
      const textWidth = ctx.measureText(label).width;
      const halfW = textWidth / 2 + 10;
      const halfH = fontSize * 0.65 + 4;

      const item: ProjectedNode = {
        node: pt.node,
        sx,
        sy,
        z: r.z,
        depth01,
        fontSize,
        halfW,
        halfH,
      };
      projected.push(item);
      projectedById.set(pt.node.id, item);
    }

    const focusId = currentHoveredId ?? currentSelectedId;
    const focusNeighbors = focusId ? adj.get(focusId) ?? new Set<string>() : null;

    // Draw curved quadratic co-occurrence edges
    for (const edge of currentEdges) {
      const a = projectedById.get(edge.source);
      const b = projectedById.get(edge.target);
      if (!a || !b) continue;

      const isFocusedEdge =
        focusId !== null &&
        (edge.source === focusId || edge.target === focusId);

      if (!isFocusedEdge && !currentShowAll) continue;

      const weightRatio = edge.coOccurrenceCount / maxWeight;
      const avgDepth = (a.depth01 + b.depth01) / 2;

      const midX = (a.sx + b.sx) / 2;
      const midY = (a.sy + b.sy) / 2;
      // Curve gently toward sphere center for natural spherical arc feel
      const ctrlX = midX + (cx - midX) * 0.22;
      const ctrlY = midY + (cy - midY) * 0.22;

      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.quadraticCurveTo(ctrlX, ctrlY, b.sx, b.sy);

      if (isFocusedEdge) {
        const alpha = 0.42 + weightRatio * 0.42 + avgDepth * 0.12;
        ctx.strokeStyle = `rgba(19, 93, 63, ${Math.min(0.92, alpha).toFixed(3)})`;
        ctx.lineWidth = 1.25 + weightRatio * 2.35;
      } else {
        const alpha = 0.08 + weightRatio * 0.1 + avgDepth * 0.06;
        ctx.strokeStyle = `rgba(19, 93, 63, ${Math.min(0.24, alpha).toFixed(3)})`;
        ctx.lineWidth = 0.75 + weightRatio * 0.9;
      }
      ctx.stroke();
    }

    // Sort back-to-front for painting
    projected.sort((a, b) => a.z - b.z);
    projectedRef.current = projected;

    for (const item of projected) {
      const isFocused = focusId === item.node.id;
      const isSelected = currentSelectedId === item.node.id;
      const isNeighbor =
        focusNeighbors !== null && focusNeighbors.has(item.node.id);
      const isDimmed = focusId !== null && !isFocused && !isNeighbor;

      const depthAlpha = 0.3 + item.depth01 * 0.7;
      const alpha = isFocused
        ? 1
        : isNeighbor
          ? Math.max(0.8, depthAlpha)
          : isDimmed
            ? depthAlpha * 0.28
            : depthAlpha;

      const label = `#${item.node.tag}`;
      const fontWeight = isFocused || isSelected ? 700 : isNeighbor ? 600 : 500;
      ctx.font = `${fontWeight} ${item.fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const measuredW = ctx.measureText(label).width;
      const padX = isFocused ? 10 : 7;
      const padY = isFocused ? 5 : 3;
      const pillW = measuredW + padX * 2;
      const pillH = item.fontSize + padY * 2;

      if (isFocused || isSelected) {
        ctx.save();
        ctx.globalAlpha = 1;
        drawRoundedRect(
          ctx,
          item.sx - pillW / 2,
          item.sy - pillH / 2,
          pillW,
          pillH,
          999
        );
        ctx.fillStyle = isFocused ? "#eaf4ee" : "#ffffff";
        ctx.fill();
        ctx.lineWidth = isFocused ? 1.5 : 1.1;
        ctx.strokeStyle = "#135d3f";
        ctx.stroke();

        ctx.fillStyle = "#0e4a31";
        ctx.fillText(label, item.sx, item.sy + 0.5);
        ctx.restore();
      } else {
        ctx.save();
        ctx.globalAlpha = alpha;

        if (isNeighbor) {
          drawRoundedRect(
            ctx,
            item.sx - pillW / 2,
            item.sy - pillH / 2,
            pillW,
            pillH,
            999
          );
          ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = "rgba(19, 93, 63, 0.32)";
          ctx.stroke();
        }

        ctx.fillStyle = isNeighbor
          ? "#171918"
          : isDimmed
            ? "#7b827d"
            : item.depth01 > 0.55
              ? "#171918"
              : "#585f5b";
        ctx.fillText(label, item.sx, item.sy + 0.5);
        ctx.restore();
      }
    }

    ctx.restore();
  }, []);

  // Animation loop with smooth inertia and automatic spin
  useEffect(() => {
    let rafId = 0;

    const tick = () => {
      const { autoSpin: spinning, hoveredTagId: hovering } = stateRef.current;

      if (!pointerRef.current.active) {
        if (targetRotRef.current) {
          const dx = targetRotRef.current.x - rotRef.current.x;
          let dy = targetRotRef.current.y - rotRef.current.y;
          // Shortest angular path around Y
          while (dy > Math.PI) dy -= Math.PI * 2;
          while (dy < -Math.PI) dy += Math.PI * 2;

          rotRef.current.x += dx * 0.12;
          rotRef.current.y += dy * 0.12;
          if (Math.abs(dx) < 0.004 && Math.abs(dy) < 0.004) {
            targetRotRef.current = null;
          }
        } else {
          if (
            Math.abs(velRef.current.x) > 0.0001 ||
            Math.abs(velRef.current.y) > 0.0001
          ) {
            rotRef.current.x += velRef.current.x;
            rotRef.current.y += velRef.current.y;
            velRef.current.x *= INERTIA_DAMPING;
            velRef.current.y *= INERTIA_DAMPING;
          } else if (spinning && !hovering) {
            rotRef.current.y += AUTO_SPIN_SPEED;
          }
        }
      }

      drawFrame();
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [drawFrame]);

  const hitTest = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    // Front-to-back hit-testing (projectedRef is sorted ascending by z)
    const items = projectedRef.current;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (
        x >= item.sx - item.halfW &&
        x <= item.sx + item.halfW &&
        y >= item.sy - item.halfH &&
        y <= item.sy + item.halfH
      ) {
        return item.node;
      }
    }
    return null;
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(event.pointerId);
    targetRotRef.current = null;
    velRef.current = { x: 0, y: 0 };
    pointerRef.current = {
      active: true,
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
      movedDistance: 0,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointerRef.current.active) {
      const dx = event.clientX - pointerRef.current.lastX;
      const dy = event.clientY - pointerRef.current.lastY;
      pointerRef.current.lastX = event.clientX;
      pointerRef.current.lastY = event.clientY;
      pointerRef.current.movedDistance += Math.hypot(dx, dy);

      const deltaY = dx * 0.0075;
      const deltaX = dy * 0.0075;
      rotRef.current.y += deltaY;
      rotRef.current.x += deltaX;
      velRef.current = { x: deltaX, y: deltaY };
      return;
    }

    const hit = hitTest(event.clientX, event.clientY);
    const nextHoverId = hit ? hit.id : null;
    setHoveredTagId((prev) => (prev === nextHoverId ? prev : nextHoverId));
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (canvas && pointerRef.current.pointerId === event.pointerId) {
      try {
        canvas.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore if capture was already released
      }
    }

    const wasClick = pointerRef.current.movedDistance < 6;
    pointerRef.current.active = false;
    pointerRef.current.pointerId = null;
    setIsDragging(false);

    if (wasClick) {
      const hit = hitTest(event.clientX, event.clientY);
      if (hit) {
        velRef.current = { x: 0, y: 0 };
        onSelectTag(hit.id);
      }
    }
  };

  const handlePointerCancel = (
    event: React.PointerEvent<HTMLCanvasElement>
  ) => {
    const canvas = canvasRef.current;
    if (canvas && pointerRef.current.pointerId === event.pointerId) {
      try {
        canvas.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore
      }
    }
    pointerRef.current.active = false;
    pointerRef.current.pointerId = null;
    setIsDragging(false);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    const step = 0.18;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      targetRotRef.current = null;
      rotRef.current.y -= step;
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      targetRotRef.current = null;
      rotRef.current.y += step;
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      targetRotRef.current = null;
      rotRef.current.x -= step;
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      targetRotRef.current = null;
      rotRef.current.x += step;
    }
  };

  const handleResetView = () => {
    targetRotRef.current = null;
    velRef.current = { x: 0, y: 0 };
    rotRef.current = { x: DEFAULT_ROT_X, y: DEFAULT_ROT_Y };
  };

  const hoveredNode = useMemo(
    () => nodes.find((n) => n.id === hoveredTagId) ?? null,
    [nodes, hoveredTagId]
  );

  return (
    <div className="card-surface flex flex-col overflow-hidden rounded-xl">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--ink)]">
            3D hashtag co-occurrence sphere
          </h2>
          <p className="text-xs text-[var(--ink-secondary)]">
            Drag to orbit and click any tag to inspect its co-occurring cluster.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink)]">
            <input
              type="checkbox"
              checked={showAllLinks}
              onChange={(e) => setShowAllLinks(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            Show all links
          </label>

          <button
            type="button"
            onClick={() => setAutoSpin((prev) => !prev)}
            className="btn-secondary !px-2.5 !py-1.5 !text-xs"
          >
            {autoSpin ? (
              <>
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                Pause spin
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                Resume spin
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleResetView}
            className="btn-secondary !px-2.5 !py-1.5 !text-xs"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset
          </button>
        </div>
      </div>

      {/* Canvas Stage */}
      <div
        ref={containerRef}
        className="relative w-full select-none bg-[var(--canvas)]"
        style={{ minHeight: "360px" }}
      >
        {nodes.length === 0 ? (
          <div className="flex h-[380px] flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-medium text-[var(--ink)]">
              No active hashtags match this filter
            </p>
            <p className="mt-1 max-w-sm text-xs text-[var(--ink-secondary)]">
              Add a hashtag to your watchlist or switch back to all categories to
              populate the 3D sphere.
            </p>
          </div>
        ) : (
          <>
            <canvas
              ref={canvasRef}
              tabIndex={0}
              onKeyDown={handleKeyDown}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              onPointerLeave={() => {
                if (!pointerRef.current.active) setHoveredTagId(null);
              }}
              aria-label={`Interactive 3D hashtag co-occurrence sphere displaying ${nodes.length} hashtags and ${edges.length} connections. Drag or use arrow keys to rotate, or switch to Table view for full keyboard navigation.`}
              style={{
                width: `${canvasSize.width}px`,
                height: `${canvasSize.height}px`,
                touchAction: "none",
              }}
              className={`block w-full focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)] ${
                isDragging
                  ? "cursor-grabbing"
                  : hoveredTagId
                    ? "cursor-pointer"
                    : "cursor-grab"
              }`}
            />

            {/* Subtle legend & live hover readout */}
            <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
              <div className="rounded-md border border-[var(--border)] bg-[var(--surface)]/92 px-2.5 py-1 backdrop-blur-xs">
                <span className="font-mono font-medium text-[var(--ink)] tabular-nums">
                  {nodes.length}
                </span>{" "}
                {nodes.length === 1 ? "tag" : "tags"},{" "}
                <span className="font-mono font-medium text-[var(--ink)] tabular-nums">
                  {edges.length}
                </span>{" "}
                {edges.length === 1 ? "co-occurrence link" : "co-occurrence links"}
                {prefersReducedMotion ? " (reduced motion active)" : ""}
              </div>

              {hoveredNode && (
                <div className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)]/95 px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--accent)] backdrop-blur-xs">
                  #{hoveredNode.tag} (velocity{" "}
                  {Math.round(hoveredNode.velocityScore)}/100)
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
