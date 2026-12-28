/** Where things live. The console uses hash routes, so every link starts with #. */
import type { Range } from "./api";

export type RunFilters = {
  q?: string | null;
  name?: string | null;
  queue?: string | null;
  version?: string | null;
  range?: Range | null;
  show?: "unfinished" | "failed" | "finished" | "unread" | null;
};

function withParams(path: string, params: Record<string, string | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

const DEFAULT_RANGE: Range = "24h";
const unlessDefault = (range: Range | null | undefined) => (range === DEFAULT_RANGE ? null : range);

export function parseRange(value: string | null): Range {
  return value === "1h" || value === "7d" || value === "30d" ? value : DEFAULT_RANGE;
}

export const overviewHref = (range?: Range) => withParams("#/", { range: unlessDefault(range) });
export const nowHref = "#/now/";
export const runsHref = (filters: RunFilters = {}) =>
  withParams("#/runs/", { ...filters, range: unlessDefault(filters.range) });
/** What is picked on the page of a run: that run or one below it, and a step of it. */
export type Selection = { run: string; step: number | null };
export const runHref = (id: string, view: "graph" | null = null, picked?: Selection) =>
  withParams(`#/runs/${encodeURIComponent(id)}/`, {
    view,
    run: picked?.run,
    step: picked?.step?.toString(),
  });
export const workflowsHref = (range?: Range) =>
  withParams("#/workflows/", { range: unlessDefault(range) });
/** Names can hold slashes, dots and colons; IDs too. */
export const workflowHref = (name: string, range?: Range) =>
  withParams(`#/workflows/${encodeURIComponent(name)}/`, { range: unlessDefault(range) });
export const queuesHref = (
  select?: { queue?: string | null; schedule?: string | null },
  range?: Range,
) => withParams("#/queues/", { ...select, range: unlessDefault(range) });
