import type { Look } from "$lib/timeline-rows";

/** How each kind of stretch is drawn. Lines sit on the middle of the row. */
export const LOOKS: Record<Look, string> = {
  held: "rounded-[2.5px] bg-bar text-canvas",
  beside: "rounded-[2.5px] bg-bar-2 text-ink",
  failed: "rounded-[2.5px] bg-fail text-on-state",
  running: "rounded-[2.5px] bg-run text-on-state",
  wait: "hatch rounded-[2.5px]",
  line: "bg-line-2",
  queued: "dashes",
};

export const isLine = (look: Look) => look === "line" || look === "queued";

export const LOOK_NAMES: Record<Look, string> = {
  held: "Held the run up",
  beside: "Ran alongside",
  failed: "Failed",
  running: "Not done yet",
  wait: "Waiting",
  line: "Waiting for a run",
  queued: "Queued",
};
