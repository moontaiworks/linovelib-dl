/** Collapses whitespace (including non-breaking spaces) and trims. */
export function normalizeText(value: string): string {
  return value
    .replace(/\u00a0/g, " ")
    .replace(/[ \t\r\n\f]+/g, " ")
    .trim();
}
