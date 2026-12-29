/** Values out of the user's workflows, which arrive as JSON. */

/** On one line, as the server writes arguments: `done: 3`, `"paid"`. */
export function inLine(decoded: string | null, longest = 120): string | null {
  if (decoded === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(decoded);
  } catch {
    return shorten(decoded, longest);
  }
  const fields =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      : null;
  return shorten(fields && fields.length > 0 ? fields.join(", ") : JSON.stringify(value), longest);
}

function shorten(text: string, longest: number): string {
  return text.length > longest ? `${text.slice(0, longest - 1)}…` : text;
}

/** The numbers in a stream of values: the values themselves, or the field that is named
 * like the stream, or the only one with a number. null when there are none to draw. */
export function numbersIn(decoded: (string | null)[], key: string): number[] | null {
  if (decoded.length < 2) return null;
  const values: unknown[] = [];
  for (const text of decoded) {
    if (text === null) return null;
    try {
      values.push(JSON.parse(text));
    } catch {
      return null;
    }
  }
  const all = (pick: (value: unknown) => unknown): number[] | null => {
    const numbers = values.map(pick);
    return numbers.every((n) => typeof n === "number" && Number.isFinite(n)) ? (numbers as number[]) : null;
  };
  const plain = all((v) => v);
  if (plain) return plain;
  const [first] = values;
  if (first === null || typeof first !== "object" || Array.isArray(first)) return null;
  const numeric = Object.entries(first).filter(([, v]) => typeof v === "number");
  const field = key in first ? key : numeric.length === 1 ? numeric[0][0] : null;
  return field === null ? null : all((v) => (v as Record<string, unknown> | null)?.[field]);
}
