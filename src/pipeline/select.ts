import { UsageError } from "../errors.ts";

/**
 * Parses a 1-based volume selection such as `1-3,5` or `4-` into sorted,
 * unique positions within `1..count`.
 */
export function parseVolumeSelection(
  selection: string | undefined,
  count: number,
): number[] {
  if (selection === undefined || selection.trim() === "") {
    return range(1, count);
  }

  const positions = new Set<number>();
  for (const part of selection.split(",")) {
    const item = part.trim();
    const match = /^(\d+)?(?:(-)(\d+)?)?$/.exec(item);
    if (!item || !match || (match[1] === undefined && match[3] === undefined)) {
      throw new UsageError(`invalid volume selection: "${part}"`, {
        hint: "Use positions from `linovelib-dl info`, e.g. 1-3,5 or 4-",
      });
    }

    const start = match[1] === undefined ? 1 : Number(match[1]);
    const end = match[2]
      ? match[3] === undefined
        ? count
        : Number(match[3])
      : start;
    if (start < 1 || end < start || end > count) {
      throw new UsageError(`volume selection "${item}" is outside 1-${count}`);
    }
    for (const position of range(start, end)) positions.add(position);
  }

  return [...positions].sort((a, b) => a - b);
}

function range(start: number, end: number): number[] {
  return Array.from(
    { length: Math.max(0, end - start + 1) },
    (_, index) => start + index,
  );
}
