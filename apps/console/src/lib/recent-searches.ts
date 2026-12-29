/** The last few things somebody searched for, kept in this browser only. */
const KEY = "argus.recent-searches";
const AT_MOST = 3;

/** `query` first. What was typed on the way to it goes. */
export function withSearch(searches: string[], query: string): string[] {
  const q = query.trim();
  if (q.length < 2) return searches;
  const lower = q.toLowerCase();
  const others = searches.filter((s) => !lower.startsWith(s.toLowerCase()));
  return [q, ...others].slice(0, AT_MOST);
}

export function loadSearches(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((s) => typeof s === "string").slice(0, AT_MOST) : [];
  } catch {
    return [];
  }
}

export function saveSearches(searches: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(searches));
  } catch {
    // Storage can be unavailable, as in private mode. Nothing depends on this.
  }
}
