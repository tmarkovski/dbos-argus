/** Running text with names out of the user's code in it, set in the code font. */
export type Words = (string | { code: string; href?: string; title?: string })[];

export const plainText = (words: Words): string =>
  words.map((w) => (typeof w === "string" ? w : w.code)).join("");
