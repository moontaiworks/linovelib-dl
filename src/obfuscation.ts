import { ReaderRules } from "./reader-rules.js";
import { ContentNode } from "./types.js";

/**
 * Undoes the site's paragraph shuffle using the rules read from its reader
 * script (see {@link ReaderRules}).
 */
export function restoreParagraphOrder(
  nodes: ContentNode[],
  chapterId: string | undefined,
  rules: ReaderRules,
): ContentNode[] {
  const paragraphs = nodes
    .map((node, index) => ({ node, index }))
    .filter(({ node }) => isShuffledParagraph(node));

  if (paragraphs.length === 0 || !chapterId) {
    return nodes;
  }

  const order = createParagraphOrder(paragraphs.length, chapterId, rules);
  const restoredParagraphs: ContentNode[] = [];

  for (let index = 0; index < paragraphs.length; index++) {
    const targetIndex = order[index];
    if (targetIndex !== undefined) {
      restoredParagraphs[targetIndex] = paragraphs[index]!.node;
    }
  }

  const restoredNodes = nodes.slice();
  let paragraphIndex = 0;
  for (const { index } of paragraphs) {
    const restored = restoredParagraphs[paragraphIndex];
    if (restored) {
      restoredNodes[index] = restored;
    }
    paragraphIndex++;
  }

  return restoredNodes;
}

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

function seededShuffle(values: number[], seed: number, rules: ReaderRules): number[] {
  const shuffled = values.slice();
  let state = Number(seed);

  for (let index = shuffled.length - 1; index > 0; index--) {
    state = (state * rules.lcgMultiplier + rules.lcgIncrement) % rules.lcgModulus;
    const target = Math.floor((state / rules.lcgModulus) * (index + 1));
    const currentValue = shuffled[index]!;
    shuffled[index] = shuffled[target]!;
    shuffled[target] = currentValue;
  }

  return shuffled;
}

// The site counts a <p> as shuffled when its innerHTML is non-empty after
// removing whitespace, so markup-only paragraphs (e.g. `<p>&nbsp;</p>` or
// `<p><br></p>`) take part in the shuffle even though they carry no text.
function isShuffledParagraph(node: ContentNode): boolean {
  return node.type === "p" && innerHtml(node.raw).replace(/\s+/g, "").length > 0;
}

function innerHtml(raw: string): string {
  return raw.replace(/^<p\b[^>]*>/i, "").replace(/<\/p>\s*$/i, "");
}
