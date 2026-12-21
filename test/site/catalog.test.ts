import { describe, expect, it } from "vitest";

import { parseCatalog, parseVolumePage } from "../../src/site/catalog.ts";

// Synthetic markup that mirrors the catalog structure the parser relies on.
// Replace with an anonymized capture (`pnpm fixture:anonymize`) once one is taken.
const CATALOG_URL = "https://tw.linovelib.com/novel/2013/catalog";
const CATALOG = `
<div class="catalog-volume">
  <ul class="volume-chapters">
    <li class="chapter-bar chapter-li"><a href="/novel/2013/vol_72033.html"><h3>Test Book 1 Test Volume</h3></a></li>
    <li class="volume-cover chapter-li"><a href="/novel/2013/vol_72033.html"><div class="volume-cover-img"><img class="lazyload" data-src="https://img3.readpai.com/cover/2013/163854.jpg"></div></a></li>
    <li class="chapter-li jsChapter"><a href="/novel/2013/122012.html"><span class="chapter-index">Chapter A</span></a></li>
    <li class="chapter-li jsChapter"><a href="/novel/2013/72034.html"><span class="chapter-index"> Chapter
      B </span></a></li>
  </ul>
</div>
<div class="catalog-volume">
  <ul class="volume-chapters">
    <li class="chapter-bar chapter-li"><a href="/novel/2013/vol_72048.html"><h3>Test Book 2</h3></a></li>
    <li class="chapter-li jsChapter"><a href="/novel/2013/72049.html"><span class="chapter-index">Chapter C</span></a></li>
    <li class="chapter-li jsChapter"><a href="javascript:cid(1)"><span class="chapter-index">Chapter D</span></a></li>
  </ul>
</div>`;

describe("parseCatalog", () => {
  it("groups chapters by volume with ids, titles and covers", () => {
    const catalog = parseCatalog(CATALOG, CATALOG_URL, "2013");
    expect(catalog.volumes).toHaveLength(2);
    expect(catalog.volumes[0]).toEqual({
      chapters: [
        {
          chapterId: "122012",
          kind: "resolved",
          title: "Chapter A",
          url: "https://tw.linovelib.com/novel/2013/122012.html",
        },
        {
          chapterId: "72034",
          kind: "resolved",
          title: "Chapter B",
          url: "https://tw.linovelib.com/novel/2013/72034.html",
        },
      ],
      coverUrl: "https://img3.readpai.com/cover/2013/163854.jpg",
      title: "Test Book 1 Test Volume",
      url: "https://tw.linovelib.com/novel/2013/vol_72033.html",
      volumeId: "72033",
    });
  });

  it("keeps javascript: placeholders as unresolved chapters", () => {
    const catalog = parseCatalog(CATALOG, CATALOG_URL, "2013");
    expect(catalog.volumes[1]?.chapters[1]).toEqual({
      kind: "unresolved",
      rawHref: "javascript:cid(1)",
      title: "Chapter D",
    });
  });

  it("fails on a page without volumes", () => {
    expect(() => parseCatalog("<html></html>", CATALOG_URL, "2013")).toThrow(
      /no volumes/,
    );
  });
});

describe("parseVolumePage", () => {
  it("reads every chapter link", () => {
    const html = `<ul class="module-content">
      <li class="chapter-li jsChapter"><a href="/novel/2013/72049.html"><span class="chapter-title">Chapter C</span></a></li>
      <li class="chapter-li jsChapter"><a href="/novel/2013/72050.html"><span class="chapter-title">Chapter D</span></a></li>
    </ul>`;
    expect(
      parseVolumePage(
        html,
        "https://tw.linovelib.com/novel/2013/vol_72048.html",
      ),
    ).toEqual([
      {
        chapterId: "72049",
        kind: "resolved",
        title: "Chapter C",
        url: "https://tw.linovelib.com/novel/2013/72049.html",
      },
      {
        chapterId: "72050",
        kind: "resolved",
        title: "Chapter D",
        url: "https://tw.linovelib.com/novel/2013/72050.html",
      },
    ]);
  });
});
