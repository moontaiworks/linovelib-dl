import type { ReaderRules } from "./reader-rules.ts";

/**
 * Returns, for each shuffled paragraph in served order, the position it is
 * shown at. Mirrors the site's reader script.
 */
export function createParagraphOrder(
  length: number,
  chapterId: string,
  rules: ReaderRules,
): number[] {
  const indices = Array.from({ length }, (_, index) => index);
  if (length <= rules.fixedParagraphCount) {
    return indices;
  }

  const fixed = indices.slice(0, rules.fixedParagraphCount);
  const shuffled = seededShuffle(
    indices.slice(rules.fixedParagraphCount),
    Number.parseInt(chapterId, 10) * rules.seedMultiplier + rules.seedOffset,
    rules,
  );
  return fixed.concat(shuffled);
}

/**
 * Puts the shuffled items back in reading order. `isShuffled` selects the
 * items that take part in the shuffle; the others keep their slots.
 */
export function restoreOrder<T>(
  items: readonly T[],
  isShuffled: (item: T) => boolean,
  chapterId: string,
  rules: ReaderRules,
): T[] {
  const slots: number[] = [];
  items.forEach((item, index) => {
    if (isShuffled(item)) slots.push(index);
  });
  if (slots.length === 0) {
    return items.slice();
  }

  const order = createParagraphOrder(slots.length, chapterId, rules);
  const restored = new Array<T>(slots.length);
  slots.forEach((slot, servedIndex) => {
    const target = order[servedIndex];
    if (target !== undefined) restored[target] = items[slot] as T;
  });

  const result = items.slice();
  slots.forEach((slot, readingIndex) => {
    if (readingIndex in restored) result[slot] = restored[readingIndex] as T;
  });
  return result;
}

function seededShuffle(
  values: number[],
  seed: number,
  rules: ReaderRules,
): number[] {
  const shuffled = values.slice();
  let state = seed;

  for (let index = shuffled.length - 1; index > 0; index--) {
    state =
      (state * rules.lcgMultiplier + rules.lcgIncrement) % rules.lcgModulus;
    const target = Math.floor((state / rules.lcgModulus) * (index + 1));
    const current = shuffled[index] as number;
    shuffled[index] = shuffled[target] as number;
    shuffled[target] = current;
  }

  return shuffled;
}
