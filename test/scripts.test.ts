import { describe, expect, it } from "vitest";

import { anonymize } from "../scripts/anonymize-fixture.ts";
import { parseChapterPage, parseReadParams } from "../src/site/chapter-page.ts";
import { isTruncatedChapterHtml } from "../src/site/classify.ts";
import { fixture, LIVE_RULES } from "./helpers/fixtures.ts";

const PAGE_URL = "https://tw.linovelib.com/novel/2848/142749.html";

describe("anonymize-fixture", () => {
  it("keeps what the parsers need and replaces every name", async () => {
    const source = (await fixture("chapter/2848-142749.html")).replace(
      /Paragraph 0(\d\d)/g,
      "原文 $1",
    );
    const output = anonymize(source, "chapter");

    expect(output).not.toMatch(/原文|Placeholder Book|Placeholder Author/);
    const params = parseReadParams(output);
    expect(params).toMatchObject({
      articlename: "Placeholder articlename",
      chapterid: "142749",
      url_next: "/novel/2848/142750.html",
    });

    const before = parseChapterPage(
      await fixture("chapter/2848-142749.html"),
      PAGE_URL,
      LIVE_RULES,
    );
    const after = parseChapterPage(output, PAGE_URL, LIVE_RULES);
    expect(after.blocks).toEqual(before.blocks);
  });

  it("keeps the truncated shape recognisable", async () => {
    const output = anonymize(
      await fixture("chapter/2848-142749.truncated.html"),
      "chapter",
    );
    expect(isTruncatedChapterHtml(output)).toBe(true);
  });

  it("numbers catalog chapters and volumes", () => {
    const output = anonymize(
      `<div class="catalog-volume"><div class="chapter-bar"><a href="/novel/1/vol_2.html"><h3>某卷</h3></a></div>
       <li class="jsChapter"><a href="/novel/1/3.html"><span class="chapter-index">某章</span></a></li></div>
       <div class="other">其他書名</div>`,
      "catalog",
    );
    expect(output).toContain("Volume 01");
    expect(output).toContain("Chapter 001");
    expect(output).toContain("Text 001");
    expect(output).not.toMatch(/某|其他/);
  });
});
