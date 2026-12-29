/** The overview's time range, remembered for as long as the browser tab is open. */
import type { Range } from "./api";
import { parseRange } from "./links";

const KEY = "argus.overview-range";
const DEFAULT: Range = "1h";

function load(): Range {
  try {
    return parseRange(sessionStorage.getItem(KEY), DEFAULT);
  } catch {
    return DEFAULT;
  }
}

let range = $state<Range>(load());

export const overviewRange = {
  get current(): Range {
    return range;
  },
  set current(next: Range) {
    range = next;
    try {
      sessionStorage.setItem(KEY, next);
    } catch {
      // Storage can be unavailable, as in private mode. The choice lasts until reload.
    }
  },
};
