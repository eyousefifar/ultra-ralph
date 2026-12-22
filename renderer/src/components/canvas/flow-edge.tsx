import {
  BaseEdge,
  type ConnectionLineComponentProps,
  type EdgeProps,
  type InternalNode,
  useInternalNode,
} from "@xyflow/react";
import { anchors, curve, curveHit, NODE_H, NODE_W } from "./canvas-curve";

/** A horizontal stroke has a zero-height box, so the click needs its own area. */
const HIT = 14;

function boxOf(node: InternalNode): {
  x: number;
  y: number;
  w: number;
  h: number;
} {
  return {
    x: node.internals.positionAbsolute.x,
    y: node.internals.positionAbsolute.y,
    w: node.measured.width ?? NODE_W,
    h: node.measured.height ?? NODE_H,
  };
}

export function FlowEdge({ source, target, selected, markerEnd }: EdgeProps) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  if (!sourceNode || !targetNode) return null;
  const from = boxOf(sourceNode);
  const to = boxOf(targetNode);
  const [x1, y1, x2, y2] = anchors(from.x, from.y, from.w, from.h, to.x, to.y, to.w, to.h);
  const hit = curveHit(x1, y1, x2, y2);
  return (
    <>
      <BaseEdge
        path={curve(x1, y1, x2, y2)}
        markerEnd={markerEnd}
        interactionWidth={20}
        style={{
          stroke: "var(--accent-ink)",
          strokeWidth: selected ? 2.5 : 1.5,
          strokeLinecap: "round",
        }}
      />
      <rect
        x={hit.x - HIT / 2}
        y={hit.y - HIT / 2}
        width={HIT}
        height={HIT}
        fill="transparent"
        stroke="none"
        pointerEvents="all"
      />
    </>
  );
}

export function FlowConnectionLine({ fromX, fromY, toX, toY }: ConnectionLineComponentProps) {
  return (
    <path
      d={curve(fromX, fromY, toX, toY)}
      fill="none"
      stroke="var(--accent-ink)"
      strokeWidth={1.5}
      strokeDasharray="4 3"
      markerEnd="url(#ultra-arrow)"
    />
  );
}

export const flowEdgeTypes = { flow: FlowEdge };
