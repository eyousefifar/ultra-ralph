import { useEffect, useMemo, useRef } from "react";
import type { MemEdgeRowT, MemNodeT } from "@shared/contracts/memory";
import { MEM_H, MEM_W, fitMemory, layoutMemory, memoryCubic, wheelStrength, zoomAbout } from "@shared/memory/layout";

interface View {
  zoom: number;
  panX: number;
  panY: number;
}

export function MemCanvas({
  nodes,
  edges,
  onFocus,
}: {
  nodes: readonly MemNodeT[];
  edges: readonly MemEdgeRowT[];
  onFocus: (id: string) => void;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<View>({ zoom: 1, panX: 0, panY: 0 });
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;

  const positions = useMemo(() => {
    const layers: string[][] = [];
    for (const node of nodes) {
      const bucket = layers[node.depth] ?? [];
      bucket.push(node.id);
      layers[node.depth] = bucket;
    }
    return layoutMemory(layers.filter((layer) => layer.length > 0));
  }, [nodes]);

  let maxX = 640;
  let maxY = 420;
  for (const pos of Object.values(positions)) {
    maxX = Math.max(maxX, pos.x + MEM_W + 48);
    maxY = Math.max(maxY, pos.y + MEM_H + 48);
  }

  const apply = (): void => {
    const world = worldRef.current;
    if (!world) return;
    const { panX, panY, zoom } = viewRef.current;
    world.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  };

  const layoutKey = nodes.map((node) => node.id).join("\n");
  useEffect(() => {
    const canvas = canvasRef.current;
    const world = worldRef.current;
    if (!canvas || !world) return;
    const fitted = fitMemory(
      { w: canvas.clientWidth, h: canvas.clientHeight },
      {
        w: parseFloat(world.style.width) || world.offsetWidth || 1,
        h: parseFloat(world.style.height) || world.offsetHeight || 1,
      },
    );
    if (!fitted) {
      apply();
      return;
    }
    viewRef.current = {
      zoom: fitted.zoom,
      panX: fitted.panX,
      panY: fitted.panY,
    };
    apply();
  }, [layoutKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let pan: {
      id: number;
      x: number;
      y: number;
      panX: number;
      panY: number;
      node: string | null;
      moved: boolean;
    } | null = null;
    const onDown = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (event.button !== 0 || target?.closest(".zoom")) return;
      const node = (event.target as Element | null)?.closest?.(".m-node");
      pan = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        panX: viewRef.current.panX,
        panY: viewRef.current.panY,
        node: node instanceof HTMLElement ? (node.dataset.id ?? null) : null,
        moved: false,
      };
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        /* pointer already released */
      }
    };
    const onMove = (event: PointerEvent): void => {
      if (!pan || pan.id !== event.pointerId) return;
      const dx = event.clientX - pan.x;
      const dy = event.clientY - pan.y;
      if (!pan.moved && Math.hypot(dx, dy) < 4) return;
      pan.moved = true;
      canvas.classList.add("is-panning");
      viewRef.current.panX = pan.panX + dx;
      viewRef.current.panY = pan.panY + dy;
      apply();
    };
    const end = (event: PointerEvent): void => {
      if (!pan || event.pointerId !== pan.id) return;
      const pick = pan.moved ? null : pan.node;
      pan = null;
      canvas.classList.remove("is-panning");
      if (pick) onFocusRef.current(pick);
    };
    const onCancel = (): void => {
      pan = null;
      canvas.classList.remove("is-panning");
    };
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const next = zoomAbout(
        viewRef.current.zoom,
        Math.exp(-event.deltaY * wheelStrength(event.deltaMode)),
        { sx: event.clientX - rect.left, sy: event.clientY - rect.top },
        { x: viewRef.current.panX, y: viewRef.current.panY },
      );
      viewRef.current = { zoom: next.zoom, panX: next.panX, panY: next.panY };
      apply();
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", onCancel);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", end);
      canvas.removeEventListener("pointercancel", onCancel);
      canvas.removeEventListener("wheel", onWheel);
    };
  }, []);

  const focusId = focusIdOf(nodes);
  const step = (dir: 1 | -1): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const next = zoomAbout(
      viewRef.current.zoom,
      dir > 0 ? 1.15 : 1 / 1.15,
      { sx: canvas.clientWidth / 2, sy: canvas.clientHeight / 2 },
      { x: viewRef.current.panX, y: viewRef.current.panY },
    );
    viewRef.current = { zoom: next.zoom, panX: next.panX, panY: next.panY };
    apply();
  };

  const fit = (): void => {
    const canvas = canvasRef.current;
    const world = worldRef.current;
    if (!canvas || !world) return;
    const fitted = fitMemory(
      { w: canvas.clientWidth, h: canvas.clientHeight },
      {
        w: parseFloat(world.style.width) || 1,
        h: parseFloat(world.style.height) || 1,
      },
    );
    if (!fitted) return;
    viewRef.current = {
      zoom: fitted.zoom,
      panX: fitted.panX,
      panY: fitted.panY,
    };
    apply();
  };

  return (
    <div ref={canvasRef} className="mem-canvas" data-testid="mem-canvas">
      <div
        ref={worldRef}
        className="mem-world"
        data-testid="mem-world"
        style={{ width: maxX, height: maxY, transformOrigin: "0 0" }}
      >
        <svg className="mem-edges" width={maxX} height={maxY} viewBox={`0 0 ${maxX} ${maxY}`}>
          <defs>
            <marker id="mem-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const source = positions[edge.source];
            const target = positions[edge.target];
            if (!source || !target) return null;
            return (
              <path
                key={edge.id}
                d={memoryCubic(source, target)}
                className={edge.type === "SUPERSEDES" ? "edge-line supersedes" : "edge-line"}
              />
            );
          })}
        </svg>
        {nodes.map((node) => {
          const pos = positions[node.id];
          if (!pos) return null;
          return (
            <button
              key={node.id}
              type="button"
              className={`m-node${node.closed ? " closed" : ""}${node.id === focusId ? " on" : ""}`}
              data-id={node.id}
              data-testid={`mem-node-${node.id}`}
              style={{ left: pos.x, top: pos.y }}
            >
              <strong>{node.id}</strong>
              <span className="meta">{node.line}</span>
            </button>
          );
        })}
      </div>
      <div className="zoom" aria-label="Zoom">
        <button type="button" aria-label="Zoom in" onClick={() => step(1)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => step(-1)}>
          −
        </button>
        <button type="button" aria-label="Fit graph" onClick={fit}>
          ⌂
        </button>
      </div>
    </div>
  );
}

function focusIdOf(nodes: readonly MemNodeT[]): string {
  return nodes.find((node) => node.depth === 0)?.id ?? "";
}
