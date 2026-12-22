import { describe, expect, it } from "vitest";

import { parseCatalog, parseVolumePage } from "../../src/site/catalog.ts";
import { fixture } from "../helpers/fixtures.ts";

// Anonymized captures of one book's catalog and of its second volume, which
// has a chapter the catalog shows without a link.
const BOOK_URL = "https://tw.linovelib.com/novel/2848";
const CATALOG_URL = `${BOOK_URL}/catalog`;
const VOLUME_URL = `${BOOK_URL}/vol_142747.html`;

describe("parseCatalog", () => {
  it("reads every volume of a real page with its id, title, cover and chapters", async () => {
    const catalog = parseCatalog(
      await fixture("catalog/2848.html"),
      CATALOG_URL,
      "2848",
    );
    expect(
      catalog.volumes.map((volume) => [
        volume.volumeId,
        volume.chapters.length,
      ]),
    ).toEqual([
      ["139403", 14],
      ["142747", 13],
      ["157609", 13],
      ["158356", 12],
      ["189085", 12],
      ["195789", 11],
      ["225061", 12],
      ["225074", 12],
      ["225087", 13],
      ["225382", 13],
      ["225395", 14],
      ["234618", 14],
      ["319052", 13],
      ["336576", 17],
    ]);
    expect(catalog.volumes[1]).toMatchObject({
      coverUrl: "https://img3.readpai.com/cover/2848/192113.jpg",
      title: "Volume 02",
      url: VOLUME_URL,
    });
    expect(catalog.volumes[1]?.chapters[0]).toEqual({
      chapterId: "142748",
      kind: "resolved",
      title: "Chapter 015",
      url: `${BOOK_URL}/142748.html`,
    });
  });

  it("keeps javascript: placeholders as unresolved chapters", async () => {
    const catalog = parseCatalog(
      await fixture("catalog/2848.html"),
      CATALOG_URL,
      "2848",
    );
    expect(catalog.volumes[1]?.chapters[8]).toEqual({
      kind: "unresolved",
      rawHref: "javascript:cid(1)",
      title: "Chapter 023",
    });
    const unresolved = catalog.volumes.flatMap((volume) =>
      volume.chapters.filter((chapter) => chapter.kind === "unresolved"),
    );
    expect(unresolved).toHaveLength(7);
  });

  it("fails on a page without volumes", () => {
    expect(() => parseCatalog("<html></html>", CATALOG_URL, "2848")).toThrow(
      /no volumes/,
    );
  });
});

describe("parseVolumePage", () => {
  it("reads every chapter link of a real page, including the one the catalog hides", async () => {
    const chapters = parseVolumePage(
      await fixture("volume/2848-142747.html"),
      VOLUME_URL,
    );
    expect(chapters).toHaveLength(13);
    expect(chapters.every((chapter) => chapter.kind === "resolved")).toBe(true);
    expect(chapters[8]).toEqual({
      chapterId: "142756",
      kind: "resolved",
      title: "Chapter 009",
      url: `${BOOK_URL}/142756.html`,
    });
  });
});
