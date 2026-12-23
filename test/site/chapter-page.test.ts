import { describe, expect, it } from "vitest";

import type { ChapterPage } from "../../src/model.ts";

import {
  parseChapterPage,
  parseReadParams,
} from "../../src/site/chapter-page.ts";
import {
  classifyResponse,
  isTruncatedChapterHtml,
} from "../../src/site/classify.ts";
import { parseReaderRules } from "../../src/site/reader-rules.ts";
import { expectedLines, fixture, LIVE_RULES } from "../helpers/fixtures.ts";

// *.expected.txt hold the visible paragraph order: 2848-142749.expected.txt
// matches headless Chromium rendering the live page, and the seed-changed file
// comes from running the site's own reader script with changed constants.
const PAGE_URL = "https://tw.linovelib.com/novel/2848/142749.html";
const SHORT_PAGE_URL = "https://tw.linovelib.com/novel/2848/142755_4.html";

function visibleOrder(page: ChapterPage): string[] {
  return page.blocks.flatMap((block) => {
    if (block.kind === "paragraph") return [block.text];
    if (block.kind === "image") return [block.url];
    return [];
  });
}

describe("parseChapterPage", () => {
  it("restores the paragraph order a browser shows", async () => {
    const page = parseChapterPage(
      await fixture("chapter/2848-142749.html"),
      PAGE_URL,
      LIVE_RULES,
    );
    expect(visibleOrder(page)).toEqual(
      await expectedLines("chapter/2848-142749.expected.txt"),
    );

    // The last fixed paragraph is followed by the 86th served paragraph.
    const lines = visibleOrder(page);
    expect(lines[lines.indexOf("Paragraph 020") + 1]).toBe("Paragraph 086");
  });

  it("uses the seed published by the reader script", async () => {
    const rules = parseReaderRules(
      await fixture("reader-rules/reader-rules-seed-changed.js.txt"),
    );
    const page = parseChapterPage(
      await fixture("chapter/2848-142749.html"),
      PAGE_URL,
      rules,
    );
    expect(visibleOrder(page)).toEqual(
      await expectedLines("chapter/2848-142749.seed-changed.expected.txt"),
    );
  });

  it("restores a later page of a multi-page chapter", async () => {
    const page = parseChapterPage(
      await fixture("chapter/2848-142755_4.html"),
      SHORT_PAGE_URL,
      LIVE_RULES,
    );
    expect(visibleOrder(page)).toEqual(
      await expectedLines("chapter/2848-142755_4.expected.txt"),
    );
    expect(page.chapterId).toBe("142755");
    expect(page.pageNumber).toBe(4);
  });

  it("reads navigation and book details from ReadParams", async () => {
    const page = parseChapterPage(
      await fixture("chapter/2848-142749.html"),
      PAGE_URL,
      LIVE_RULES,
    );
    expect(page).toMatchObject({
      author: "Placeholder Author",
      bookTitle: "Placeholder Book",
      chapterId: "142749",
      chapterTitle: "Chapter One",
      coverUrl: "https://tw.linovelib.com/files/article/image/2/2848/2848s.jpg",
      nextUrl: "https://tw.linovelib.com/novel/2848/142750.html",
      pageNumber: 1,
    });
  });

  it("keeps the illustration in its slot and turns <br> into single breaks", async () => {
    const page = parseChapterPage(
      await fixture("chapter/2848-142749.html"),
      PAGE_URL,
      LIVE_RULES,
    );
    const imageIndex = page.blocks.findIndex((block) => block.kind === "image");
    expect(page.blocks[imageIndex]).toEqual({
      kind: "image",
      url: "https://img3.readpai.com/2/2848/142748/192119.jpg",
    });
    expect(page.blocks[imageIndex - 1]).toEqual({ kind: "break" });
    expect(page.blocks[imageIndex + 1]).toEqual({ kind: "break" });
    const breaks = page.blocks.map((block) => block.kind).join(",");
    expect(breaks).not.toMatch(/break,break/);
    expect(page.blocks[0]?.kind).toBe("paragraph");
  });

  it("drops the next link when it points back to the catalog", () => {
    const html = `<script>var ReadParams={url_next:'/novel/1/catalog',url_index:'/novel/1/catalog',chapterid:'5',page:'1'}</script>
<h1 id="atitle">Last</h1><div id="acontent"><p>One</p></div>`;
    const page = parseChapterPage(
      html,
      "https://tw.linovelib.com/novel/1/5.html",
      LIVE_RULES,
    );
    expect(page.nextUrl).toBeUndefined();
  });

  it("treats markup-only paragraphs as shuffled blank lines", () => {
    const rules = { ...LIVE_RULES, fixedParagraphCount: 0 };
    const html = `<script>var ReadParams={chapterid:'7',page:'1'}</script>
<div id="acontent"><p>A</p><p>&nbsp;</p><p>B</p><p><br></p><p>C</p></div>`;
    const page = parseChapterPage(
      html,
      "https://tw.linovelib.com/novel/1/7.html",
      rules,
    );
    expect(
      page.blocks.filter((block) => block.kind === "paragraph"),
    ).toHaveLength(3);
  });

  it("refuses a page without ReadParams", () => {
    expect(() =>
      parseChapterPage("<div id='acontent'></div>", PAGE_URL, LIVE_RULES),
    ).toThrow(/ReadParams/);
  });
});

describe("parseReadParams", () => {
  it("reads quoted values and decodes entities and escapes", () => {
    expect(
      parseReadParams(
        `<script>var ReadParams={a:'x &amp; y',b:"q\\"t",c:'\\u4e2d'}</script>`,
      ),
    ).toEqual({ a: "x & y", b: 'q"t', c: "中" });
  });
});

describe("classifyResponse", () => {
  const response = (
    body: string,
    status = 200,
    headers: Record<string, string> = {},
  ) => ({
    body,
    headers: new Headers(headers),
    status,
  });

  it("recognises the truncated variant served when requests come too fast", async () => {
    for (const name of ["2848-142749", "2848-142755_4"]) {
      expect(
        isTruncatedChapterHtml(await fixture(`chapter/${name}.truncated.html`)),
      ).toBe(true);
      expect(
        isTruncatedChapterHtml(await fixture(`chapter/${name}.html`)),
      ).toBe(false);
      expect(
        classifyResponse(
          response(await fixture(`chapter/${name}.truncated.html`)),
          "chapter",
        ),
      ).toBe("truncated");
    }
  });

  it("separates retryable and refused degraded pages", () => {
    expect(classifyResponse(response("<p>內容加載失敗</p>"), "chapter")).toBe(
      "degraded",
    );
    expect(
      classifyResponse(response("<p>暫不支持電腦端閱讀</p>"), "chapter"),
    ).toBe("unsupportedClient");
  });

  it("recognises the site's own captcha page, served with HTTP 200", async () => {
    const page = response(await fixture("challenge/reader-captcha.html"));
    expect(classifyResponse(page, "chapter")).toBe("challenge");
    expect(classifyResponse(page, "other")).toBe("challenge");
  });

  it("recognises verification pages and missing pages", () => {
    expect(
      classifyResponse(
        response("<title>Just a moment...</title>", 403),
        "other",
      ),
    ).toBe("challenge");
    expect(
      classifyResponse(
        response("", 403, { "cf-mitigated": "challenge" }),
        "other",
      ),
    ).toBe("challenge");
    expect(classifyResponse(response("gone", 404), "chapter")).toBe("notFound");
    expect(classifyResponse(response("<p>ok</p>"), "other")).toBe("ok");
  });
});
