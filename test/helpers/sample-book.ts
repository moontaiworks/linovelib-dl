import type { FakeBook } from "./fake-site.ts";

import { FakeSite } from "./fake-site.ts";
import { fixture } from "./fixtures.ts";

/** Two volumes: multi-page chapters, illustrations and a `javascript:` catalog link. */
export const SAMPLE_BOOK: FakeBook = {
  bookId: "9001",
  volumes: [
    {
      chapters: [
        { id: "101", pages: [{ images: [1, 2], paragraphs: 3 }] },
        {
          id: "102",
          pages: [
            { paragraphs: 30 },
            { images: [3], paragraphs: 25 },
            { paragraphs: 5 },
          ],
        },
        { id: "103", pages: [{ paragraphs: 22 }], unresolvedInCatalog: true },
      ],
      id: "100",
    },
    {
      chapters: [
        { id: "201", pages: [{ paragraphs: 40 }, { paragraphs: 2 }] },
        { id: "202", pages: [{ images: [4], paragraphs: 21 }] },
      ],
      id: "200",
    },
  ],
};

export async function sampleSite(
  book: FakeBook = SAMPLE_BOOK,
): Promise<FakeSite> {
  return new FakeSite(
    structuredClone(book),
    await fixture("reader-rules/reader-rules.js.txt"),
  );
}
