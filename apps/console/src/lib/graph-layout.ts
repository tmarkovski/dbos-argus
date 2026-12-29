/** Where the cards of a graph go, and the way of the arrows between them. */
import ELK, { type ElkExtendedEdge, type ElkNode } from "elkjs/lib/elk.bundled.js";
import type { Arrow, Card, Graph } from "./graph";
import { groupBy } from "./group-by";

export type Placed = {
  width: number;
  height: number;
  at: Map<string, { x: number; y: number }>;
  arrows: { id: string; failed: boolean; line: string; head: string }[];
};

/** Around everything. */
const MARGIN = 24;
const HEAD_LENGTH = 9;
const LEVEL = 4;

const OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.padding": `[top=${MARGIN},left=${MARGIN},bottom=${MARGIN},right=${MARGIN}]`,
  "elk.spacing.nodeNode": "28",
  "elk.layered.spacing.nodeNodeBetweenLayers": "72",
  "elk.layered.spacing.edgeNodeBetweenLayers": "36",
  // From top to bottom in the order they were started, so that nothing crosses.
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
};

const elk = new ELK();

export async function place({ cards, arrows }: Graph): Promise<Placed> {
  const leaving = groupBy(arrows, (a) => a.from);
  const out = (await elk.layout({
    id: "graph",
    layoutOptions: OPTIONS,
    children: cards.map((card) => node(card, leaving.get(card.id) ?? [])),
    edges: arrows.map((a) => ({ id: a.id, sources: [port(a)], targets: [`${a.to} in`] })),
  })) as ElkNode & { edges?: ElkExtendedEdge[] };

  const failed = new Map(arrows.map((a) => [a.id, a.failed]));
  return {
    width: out.width ?? 0,
    height: out.height ?? 0,
    at: new Map((out.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }])),
    arrows: (out.edges ?? [])
      .flatMap((edge) => {
        const [section] = edge.sections ?? [];
        if (!section) return [];
        const { startPoint: start, bendPoints = [] } = section;
        // Straight on rather than a step of a few pixels.
        const level = Math.abs(section.endPoint.y - start.y) <= LEVEL;
        const end = { x: section.endPoint.x, y: level ? start.y : section.endPoint.y };
        const points = [start, ...(level ? [] : bendPoints), { x: end.x - HEAD_LENGTH + 1, y: end.y }];
        return [
          {
            id: edge.id,
            failed: failed.get(edge.id) ?? false,
            line: `M${points.map((p) => `${p.x} ${p.y}`).join("L")}`,
            head: `M${end.x - HEAD_LENGTH} ${end.y - 4.5}L${end.x} ${end.y}l${-HEAD_LENGTH} 4.5z`,
          },
        ];
      })
      // Red over gray where they share a way.
      .sort((a, b) => Number(a.failed) - Number(b.failed)),
  };
}

const port = (arrow: Arrow) => `${arrow.from} out ${arrow.leaves}`;

function node(card: Card, leaving: Arrow[]): ElkNode {
  const ports = new Map(leaving.map((a) => [port(a), a.leaves]));
  return {
    id: card.id,
    width: card.width,
    height: card.full,
    layoutOptions: { "elk.portConstraints": "FIXED_POS" },
    ports: [
      { id: `${card.id} in`, x: 0, y: card.arrival, width: 0, height: 0 },
      ...[...ports].map(([id, y]) => ({ id, x: card.width, y, width: 0, height: 0 })),
    ],
  };
}
