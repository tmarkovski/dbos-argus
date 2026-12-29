import { createSubscriber } from "svelte/reactivity";
import { realtimeClient } from "$lib/realtime";

/** The server's clock, ticking once a second while something on screen reads it. */
class Clock {
  #tick = createSubscriber((update) => {
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  });

  get now(): number {
    this.#tick();
    return realtimeClient.serverNow();
  }
}

export const clock = new Clock();
