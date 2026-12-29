/**
 * The theme somebody picked, kept in this browser, and whether that comes to
 * light or dark. `app.html` reads the same key before the first paint.
 */
import { MediaQuery } from "svelte/reactivity";

export type Theme = "system" | "light" | "dark";
const KEY = "theme";

function load(): Theme {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

let picked = $state<Theme>(load());
const prefersDark = new MediaQuery("(prefers-color-scheme: dark)");

export const theme = {
  get picked(): Theme {
    return picked;
  },
  set picked(next: Theme) {
    picked = next;
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Storage can be unavailable, as in private mode. The choice lasts until reload.
    }
  },
  /** Follows the operating system for as long as the choice is "system". */
  get dark(): boolean {
    return picked === "dark" || (picked === "system" && prefersDark.current);
  },
  /** For when another tab changed it. */
  reload() {
    picked = load();
  },
};
