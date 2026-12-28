import { getContext, setContext } from "svelte";
import type { Card } from "$lib/graph";
import type { Selection } from "$lib/links";

/** What the cards read. They sit inside the canvas's own components, so it can't be
 * handed to them one by one. */
export type GraphContext = {
  readonly now: number;
  readonly selected: Selection;
  card: (id: string) => Card | undefined;
  select: (to: Selection) => void;
  /** Shows more of what a card leaves out. */
  open: (id: string) => void;
};

const KEY = Symbol("graph");
export const setGraph = (context: GraphContext) => setContext(KEY, context);
export const getGraph = (): GraphContext => getContext(KEY);
