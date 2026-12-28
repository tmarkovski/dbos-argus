/**
 * Inputs, outputs and errors, fetched when somebody looks at them: they can be large, so
 * the page itself comes without them.
 */
import { getContext, setContext } from "svelte";

export type Payload = {
  /** As it is in the database. */
  raw: string;
  /** As indented JSON. null when the server can't read it. */
  decoded: string | null;
  serialization: string | null;
};
export type Field = "input" | "output" | "error";

type Answer = Record<string, string | null>;

export async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The server answered ${response.status} ${response.statusText}`);
  return (await response.json()) as T;
}

class Payloads {
  /** Show values as stored. Kept while moving from one to the next. */
  asStored = $state(false);
  #answers = new Map<string, Promise<Answer>>();

  /** `state` tells answers of the same address apart, before and after a run is done. */
  async get(url: string, field: Field, state = ""): Promise<Payload | null> {
    const key = `${state} ${url}`;
    let answer = this.#answers.get(key);
    if (!answer) {
      answer = fetchJson<Answer>(url);
      this.#answers.set(key, answer);
      answer.catch(() => this.#answers.delete(key));
    }
    const { [field]: raw, [`${field}_decoded`]: decoded, serialization } = await answer;
    return raw === null ? null : { raw, decoded, serialization };
  }
}

const KEY = Symbol("payloads");
/** For everything on one page, so that what was seen once is there at once. */
export const providePayloads = (): Payloads => setContext(KEY, new Payloads());
export const usePayloads = (): Payloads => getContext(KEY);

const runUrl = (id: string) => `api/workflows/${encodeURIComponent(id)}`;
export const inputUrl = (id: string) => `${runUrl(id)}/input`;
export const resultUrl = (id: string) => `${runUrl(id)}/result`;
export const stepResultUrl = (id: string, step: number) => `${runUrl(id)}/steps/${step}/result`;
export const streamUrl = (id: string, key: string, limit: number) =>
  `${runUrl(id)}/streams?key=${encodeURIComponent(key)}&limit=${limit}`;
