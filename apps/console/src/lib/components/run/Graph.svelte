<script lang="ts">
  // Who started whom. Loaded on demand, for the layout engine is larger than the rest of
  // the console.
  import {
    SvelteFlow,
    ViewportPortal,
    type Node,
    type useSvelteFlow,
    type Viewport,
  } from "@xyflow/svelte";
  import { untrack } from "svelte";
  import type { RunDetail } from "$lib/api";
  import type { Run } from "$lib/family";
  import { graphOf, MORE_AT_ONCE } from "$lib/graph";
  import { place, type Placed } from "$lib/graph-layout";
  import type { Selection } from "$lib/links";
  import { familyInShort } from "$lib/run-story";
  import { setGraph } from "./graph-context";
  import GraphCard from "./GraphCard.svelte";
  import GraphView from "./GraphView.svelte";

  let {
    detail,
    root,
    now,
    selected,
    select,
  }: {
    detail: RunDetail;
    root: Run;
    now: number;
    selected: Selection;
    select: (to: Selection) => void;
  } = $props();

  let opened = $state<Record<string, number>>({});
  const graph = $derived(graphOf(root, detail, now, opened));
  const cards = $derived(new Map(graph.cards.map((c) => [c.id, c])));
  setGraph({
    get now() {
      return now;
    },
    get selected() {
      return selected;
    },
    card: (id) => cards.get(id),
    select: (to) => select(to),
    open: (id) => (opened[id] = (opened[id] ?? 0) + MORE_AT_ONCE),
  });

  // Laid out again only when the cards or arrows change, not whenever a clock ticks.
  const outline = $derived(
    JSON.stringify([
      graph.cards.map((c) => [c.id, c.width, c.full, c.arrival]),
      graph.arrows.map((a) => [a.id, a.leaves, a.failed]),
    ]),
  );
  let placed = $state.raw<Placed | null>(null);
  let problem = $state<string | null>(null);
  $effect(() => {
    void outline;
    let current = true;
    place(untrack(() => graph)).then(
      (result) => {
        if (current) placed = result;
      },
      (e: Error) => {
        if (current) problem = e.message;
      },
    );
    return () => (current = false);
  });
  const nodes = $derived.by((): Node[] => {
    if (!placed) return [];
    return [...placed.at].flatMap(([id, position]) => {
      const card = cards.get(id);
      if (!card) return [];
      return [{ id, type: "card", position, data: {}, width: card.width, height: card.full }];
    });
  });

  // --- the canvas -------------------------------------------------------------------

  let width = $state(0);
  let windowHeight = $state(0);
  /** By touch the canvas scrolls like the page does. Dragging it would trap the finger. */
  const touch = $derived(width < 640);
  const LEAST = 0.5;
  const MOST = 1.5;
  let flow = $state.raw<ReturnType<typeof useSvelteFlow> | null>(null);
  let viewport = $state.raw<Viewport>({ x: 0, y: 0, zoom: 1 });
  const { zoom } = $derived(viewport);
  let scroller = $state<HTMLElement | null>(null);

  const tallest = $derived(Math.max(420, windowHeight * 0.8));
  const height = $derived(placed ? Math.min(placed.height * zoom, tallest) : 400);

  /** The canvas with one point of the graph in the middle, as far as there is graph
   * around it. A graph that fits is in the middle itself. */
  function around(x: number, y: number, zoom: number): Viewport {
    if (!placed) return { x: 0, y: 0, zoom };
    const along = (all: number, room: number, middle: number) =>
      all <= room ? (room - all) / 2 : Math.min(0, Math.max(room - all, room / 2 - middle * zoom));
    const [w, h] = [placed.width * zoom, placed.height * zoom];
    return {
      x: along(w, touch ? Math.max(width, w) : width, x),
      y: along(h, touch ? h : Math.min(h, tallest), y),
      zoom,
    };
  }

  // At first all of it if that stays readable, else with what is picked in the middle.
  // Later whatever is in the middle stays there, also when cards are added.
  let shown = false;
  $effect(() => {
    if (!flow || !placed || width === 0) return;
    void touch;
    const { width: w, at } = placed;
    untrack(() => {
      if (shown) {
        zoomTo(zoom);
        return;
      }
      shown = true;
      const fits = Math.min(1, width / w);
      const id = graph.cards.find((c) =>
        c.kind === "run" ? c.id === selected.run : c.runs.some((r) => r.id === selected.run),
      )?.id;
      const card = cards.get(id ?? root.id);
      const { x, y } = at.get(id ?? root.id) ?? { x: 0, y: 0 };
      const size = touch || fits < 0.8 ? 1 : fits;
      // Of a card that is too tall, the head.
      const half = Math.min((card?.full ?? 0) / 2, tallest / 2 / size - 24);
      flow?.setViewport(around(x + (card?.width ?? 0) / 2, y + half, size));
      if (touch) scroller?.scrollTo({ left: 0 });
    });
  });
  function zoomTo(next: number) {
    const x = (width / 2 - viewport.x) / zoom;
    const y = (height / 2 - viewport.y) / zoom;
    flow?.setViewport(around(x, y, next));
  }
  /** To the next quarter up or down. */
  const zoomBy = (step: number) =>
    zoomTo(Math.min(MOST, Math.max(LEAST, Math.round((zoom + step) * 4) / 4)));
  const button = "h-8 w-9 rounded-md text-base hover:bg-panel disabled:opacity-40 disabled:hover:bg-transparent";
</script>

<svelte:window bind:innerHeight={windowHeight} />

<section aria-labelledby="who" class="min-w-0">
  <div class="mb-3.5 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
    <h2 id="who" class="text-[15px] font-semibold">{familyInShort(root)}</h2>
    <div role="group" aria-label="Zoom" class="bg-sunk flex items-center rounded-[9px] p-[3px] text-[13px]">
      <button type="button" class={button} disabled={zoom <= LEAST} onclick={() => zoomBy(-0.25)} aria-label="Zoom out"
        >−</button
      >
      <span aria-live="polite" class="w-12 text-center font-medium tabular-nums">{Math.round(zoom * 100)}%</span>
      <button type="button" class={button} disabled={zoom >= MOST} onclick={() => zoomBy(0.25)} aria-label="Zoom in"
        >+</button
      >
    </div>
  </div>

  <div bind:clientWidth={width} class="min-w-0">
    {#if problem}
      <p class="text-ink-2">The graph couldn’t be drawn. {problem}</p>
    {:else}
      <div
        bind:this={scroller}
        class="bg-sunk rounded-xl {touch ? 'overflow-auto' : 'overflow-hidden'}"
        style:height="{height}px"
      >
        {#if placed && width > 0}
          <div
            style:width={touch ? `${Math.max(width, placed.width * zoom)}px` : "100%"}
            style:height={touch ? `${placed.height * zoom}px` : "100%"}
          >
            <SvelteFlow
              {nodes}
              nodeTypes={{ card: GraphCard }}
              bind:viewport
              minZoom={LEAST}
              maxZoom={MOST}
              panOnDrag={!touch}
              zoomOnPinch={!touch}
              zoomOnScroll={false}
              zoomOnDoubleClick={false}
              preventScrolling={false}
              translateExtent={[
                [0, 0],
                [placed.width, placed.height],
              ]}
              nodesDraggable={false}
              nodesConnectable={false}
              nodesFocusable={false}
              elementsSelectable={false}
              deleteKey={null}
              selectionKey={null}
              onlyRenderVisibleElements={!touch}
              proOptions={{ hideAttribution: true }}
              style="background: transparent"
            >
              <GraphView bind:flow />
              <ViewportPortal target="back">
                <svg
                  width={placed.width}
                  height={placed.height}
                  class="pointer-events-none absolute top-0 left-0 overflow-visible"
                  aria-hidden="true"
                >
                  {#each placed.arrows as arrow (arrow.id)}
                    <path
                      d={arrow.line}
                      fill="none"
                      stroke={arrow.failed ? "var(--fail)" : "var(--dot)"}
                      stroke-width={arrow.failed ? 2.5 : 2}
                      stroke-linejoin="round"
                    />
                    <path d={arrow.head} fill={arrow.failed ? "var(--fail)" : "var(--dot)"} />
                  {/each}
                </svg>
              </ViewportPortal>
            </SvelteFlow>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</section>
