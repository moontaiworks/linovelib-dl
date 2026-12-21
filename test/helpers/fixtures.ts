import { readFile } from "node:fs/promises";

/**
 * Test data never contains novel text (see AGENTS.md). Files under
 * test/fixtures keep the HTML structure, ReadParams, paragraph count, image
 * positions and served order of real tw.linovelib.com pages, with every text
 * replaced by placeholders.
 */
export async function fixture(path: string): Promise<string> {
  return readFile(new URL(`../fixtures/${path}`, import.meta.url), "utf8");
}

export async function expectedLines(path: string): Promise<string[]> {
  return (await fixture(path)).trimEnd().split("\n");
}

/** The rules the live reader script published when the fixtures were taken. */
export const LIVE_RULES = {
  fixedParagraphCount: 20,
  lcgIncrement: 49397,
  lcgModulus: 233280,
  lcgMultiplier: 9302,
  seedMultiplier: 872,
  seedOffset: 255,
};
