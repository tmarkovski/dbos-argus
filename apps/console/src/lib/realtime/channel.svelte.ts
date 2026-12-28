import { realtimeClient } from "./client.svelte";

export type Channel<T> = {
  /** Latest payload. The previous one stays until new params get an answer. */
  readonly data: T | null;
  readonly error: string | null;
  /** `data` answers params that have changed since. */
  readonly stale: boolean;
  /** The server answered at least once, even if with null. */
  readonly ready: boolean;
};

/**
 * Subscribe a component to a channel for as long as it is mounted, following
 * `params` as they change. Null params mean: nothing to subscribe to yet.
 */
export function useChannel<T>(
  channel: string,
  params: () => Record<string, unknown> | null = () => ({}),
): Channel<T> {
  // Raw: payloads run to thousands of rows and are replaced, never edited.
  let data = $state.raw<T | null>(null);
  let error = $state<string | null>(null);
  let stale = $state(false);
  let ready = $state(false);
  const key = $derived(JSON.stringify(params()));

  $effect(() => {
    const current = JSON.parse(key) as Record<string, unknown> | null;
    if (current === null) return;
    const apply = (payload: unknown) => {
      data = payload as T;
      error = null;
      stale = false;
      ready = true;
    };
    // A subscription of its own per set of params, so that a late answer to the
    // previous ones can't be taken for an answer to these.
    const handle = realtimeClient.subscribe(channel, current, {
      onSnapshot: apply,
      onUpdate: apply,
      onError: (_code, message) => (error = message),
    });
    return () => {
      handle.dispose();
      stale = true;
    };
  });

  return {
    get data() {
      return data;
    },
    get error() {
      return error;
    },
    get stale() {
      return stale;
    },
    get ready() {
      return ready;
    },
  };
}
