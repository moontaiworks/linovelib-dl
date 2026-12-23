import { describe, expect, it } from "vitest";

import { anonymize } from "../scripts/anonymize-fixture.ts";
import {
  chapterProblem,
  illustrationUrls,
  imageProblem,
  measure,
} from "../scripts/measure-pacing.ts";
import { parseChapterPage, parseReadParams } from "../src/site/chapter-page.ts";
import { isTruncatedChapterHtml } from "../src/site/classify.ts";
import { sha256 } from "../src/store/machine-store.ts";
import { TINY_PNG, truncatedChapterHtml } from "./helpers/fake-site.ts";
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

  it("replaces names in attributes, links, comments and inline scripts", () => {
    const output = anonymize(
      `<head><meta property="og:novel:author" content="某人">
       <meta property="og:novel:author_url" content="https://x.test/author/%E6%9F%90.html">
       <meta property="og:novel:status" content="連載"></head>
       <body><!-- 某書 --><a href="/author/某人.html" data-name="某書">某人</a>
       <a href="/tag/%E6%9F%90%E6%A8%99%E7%B1%A4.html">某標籤</a>
       <a href="/illustratorarticle/Some-Name.html">Some-Name</a>
       <img src="/files/system/avatar/12/12345.jpg?v=2">
       <img src="/files/42.jpg"><script>var name = "某書";</script></body>`,
      "info",
    );
    expect(output).not.toMatch(/某|%E6|Some-Name|12345/);
    expect(output).toContain("/author/placeholder.html");
    expect(output).toContain("/tag/placeholder.html");
    expect(output).toContain('content="連載"');
    expect(output).toContain('src="/files/42.jpg"');
  });
});

describe("measure-pacing", () => {
  it("shortens the interval until a request gets a bad answer", async () => {
    const asked: string[] = [];
    const result = await measure({
      minMs: 50,
      request: (url, intervalMs) => {
        asked.push(`${intervalMs} ${url}`);
        return Promise.resolve(intervalMs < 700 ? "HTTP 429" : undefined);
      },
      requestsPerStep: 3,
      startMs: 1000,
      urls: ["a", "b"],
    });
    expect(asked).toEqual([
      "1000 a",
      "1000 b",
      "1000 a",
      "800 b",
      "800 a",
      "800 b",
      "640 a",
    ]);
    expect(result).toMatchObject({
      lastSafeIntervalMs: 800,
      limitedAtMs: 640,
      limitedBy: "request 1 of the step: HTTP 429 (a)",
    });
    expect(result.steps.map((step) => step.intervalMs)).toEqual([1000, 800]);
  });

  it("stops at the smallest interval when nothing limits it", async () => {
    const result = await measure({
      minMs: 90,
      request: () => Promise.resolve(undefined),
      requestsPerStep: 1,
      startMs: 100,
      urls: ["a"],
    });
    expect(result).toMatchObject({ lastSafeIntervalMs: 90, limitedBy: null });
  });

  it("asks the image host for illustrations only, not for covers", () => {
    const catalog = {
      bookId: "1",
      volumes: [
        {
          chapters: [],
          coverUrl: "https://img.test/cover/1.jpg",
          title: "Volume",
          url: "https://a.test/vol_1.html",
          volumeId: "1",
        },
      ],
    };
    expect(
      illustrationUrls(catalog, [
        "https://img.test/cover/1.jpg",
        "https://img.test/1/2.jpg",
      ]),
    ).toEqual(["https://img.test/1/2.jpg"]);
  });

  it("recognises truncated pages and images that are not the real ones", async () => {
    const response = <T>(body: T, status = 200) => ({
      body,
      headers: new Headers(),
      status,
      url: "https://img.test/1.jpg",
    });
    expect(chapterProblem(response(truncatedChapterHtml("1")))).toMatch(
      /truncated/,
    );
    expect(
      chapterProblem(response(await fixture("chapter/2848-142749.html"))),
    ).toBeUndefined();

    expect(imageProblem(response(TINY_PNG))).toBeUndefined();
    expect(imageProblem(response(TINY_PNG), sha256(TINY_PNG))).toBeUndefined();
    expect(imageProblem(response(TINY_PNG), "other")).toMatch(/different/);
    expect(imageProblem(response(TINY_PNG, 403))).toMatch(/HTTP 403/);
    expect(imageProblem(response(new Uint8Array(3)))).toMatch(/not an image/);
  });
});
