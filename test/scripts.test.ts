import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { FakeBook } from "./helpers/fake-site.ts";

import { anonymize } from "../scripts/anonymize-fixture.ts";
import {
  chapterProblem,
  illustrationUrls,
  imageProblem,
  measure,
  run,
} from "../scripts/measure-pacing.ts";
import { RequestLog } from "../scripts/request-log.ts";
import { parseChapterPage, parseReadParams } from "../src/site/chapter-page.ts";
import { isTruncatedChapterHtml } from "../src/site/classify.ts";
import { sha256 } from "../src/store/machine-store.ts";
import { VirtualClock } from "./helpers/clock.ts";
import { TINY_PNG, truncatedChapterHtml } from "./helpers/fake-site.ts";
import { fixture, LIVE_RULES } from "./helpers/fixtures.ts";
import { sampleSite } from "./helpers/sample-book.ts";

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
        return Promise.resolve(
          intervalMs < 700
            ? { detail: "HTTP 429", kind: "limited" as const }
            : undefined,
        );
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
      stoppedAtMs: 640,
      stoppedBy: { detail: "HTTP 429 (a)", kind: "limited" },
    });
    expect(
      result.steps.map(({ complete, intervalMs, requests }) => [
        intervalMs,
        requests,
        complete,
      ]),
    ).toEqual([
      [1000, 3, true],
      [800, 3, true],
      [640, 0, false],
    ]);
  });

  it("stops at the smallest interval when nothing limits it", async () => {
    const result = await measure({
      minMs: 90,
      request: () => Promise.resolve(undefined),
      requestsPerStep: 1,
      startMs: 100,
      urls: ["a"],
    });
    expect(result).toMatchObject({ lastSafeIntervalMs: 90, stoppedBy: null });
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
    expect(chapterProblem(response(truncatedChapterHtml("1")))?.kind).toBe(
      "limited",
    );
    expect(chapterProblem(response("slow down", 429))?.kind).toBe("limited");
    expect(
      chapterProblem(response(await fixture("challenge/reader-captcha.html")))
        ?.kind,
    ).toBe("refused");
    expect(chapterProblem(response("", 500))?.kind).toBe("failed");
    expect(
      chapterProblem(response(await fixture("chapter/2848-142749.html"))),
    ).toBeUndefined();

    expect(imageProblem(response(TINY_PNG))).toBeUndefined();
    expect(imageProblem(response(TINY_PNG), sha256(TINY_PNG))).toBeUndefined();
    expect(imageProblem(response(TINY_PNG), "other")?.detail).toMatch(
      /different/,
    );
    expect(imageProblem(response(TINY_PNG, 429))?.kind).toBe("limited");
    expect(imageProblem(response(TINY_PNG, 403))?.detail).toMatch(/HTTP 403/);
    expect(imageProblem(response(new Uint8Array(3)))?.detail).toMatch(
      /not an image/,
    );
  });
});

describe("measure-pacing on the text host", () => {
  const book = (chapters: number): FakeBook => ({
    bookId: "9001",
    volumes: [
      {
        chapters: Array.from({ length: chapters }, (_, index) => ({
          id: String(1001 + index),
          pages: [{ paragraphs: 3 }],
        })),
        id: "100",
      },
    ],
  });

  async function measureText(
    options: {
      answer?: (request: number) => Response | undefined;
      chapters?: number;
      stopped?: () => boolean;
    } = {},
  ) {
    const site = await sampleSite(book(options.chapters ?? 176));
    let chapterRequests = 0;
    site.override((url) =>
      /\/\d+\.html$/.test(url.pathname)
        ? options.answer?.(++chapterRequests)
        : undefined,
    );
    const clock = new VirtualClock();
    const starts: number[] = [];
    const lines: string[] = [];
    const report = await run({
      bookId: "9001",
      fetch: (input, init) => {
        starts.push(clock.now);
        return site.fetch(input, init);
      },
      host: "text",
      log: (line) => lines.push(line),
      minMs: 1920,
      now: clock.nowFn,
      requestsPerStep: 100,
      sleep: clock.sleep,
      startMs: 3000,
      ...(options.stopped ? { stopped: options.stopped } : {}),
    });
    return { lines, report, site, starts };
  }

  it("sends 100 chapter requests in every step, never faster than the step", async () => {
    const { lines, report, site, starts } = await measureText();
    expect(report).toMatchObject({
      lastSafeIntervalMs: 1920,
      steps: [
        { complete: true, intervalMs: 3000, requests: 100 },
        { complete: true, intervalMs: 2400, requests: 100 },
        { complete: true, intervalMs: 1920, requests: 100 },
      ],
      stoppedBy: null,
      totalRequests: 301,
      urls: 176,
    });
    expect(site.requests).toHaveLength(301);
    // No page is asked for twice within a step.
    expect(new Set(site.requests.slice(1, 101)).size).toBe(100);
    const gaps = starts.slice(1).map((at, index) => at - starts[index]!);
    expect(Math.min(...gaps.slice(0, 100))).toBeGreaterThanOrEqual(3000);
    expect(Math.min(...gaps.slice(100, 200))).toBeGreaterThanOrEqual(2400);
    expect(Math.min(...gaps.slice(200))).toBeGreaterThanOrEqual(1920);
    expect(lines[0]).toMatch(/3 steps .*at most 300 requests .*13 min/);
  });

  it("still sends 100 requests per step for a book with fewer chapters", async () => {
    const { lines, report } = await measureText({ chapters: 30 });
    expect(report.steps.map((step) => step.requests)).toEqual([100, 100, 100]);
    expect(lines[1]).toMatch(/30 addresses/);
  });

  it.each([
    ["a truncated page", "limited"],
    ["a verification page", "refused"],
  ])("stops at %s and reports what was measured", async (_name, kind) => {
    const captcha = await fixture("challenge/reader-captcha.html");
    const body = kind === "limited" ? truncatedChapterHtml("9001") : captcha;
    const { lines, report, site } = await measureText({
      answer: (request) => (request === 142 ? new Response(body) : undefined),
    });
    expect(report).toMatchObject({
      lastSafeIntervalMs: 3000,
      steps: [
        { complete: true, intervalMs: 3000, requests: 100 },
        { complete: false, intervalMs: 2400, requests: 41 },
      ],
      stoppedAtMs: 2400,
      stoppedBy: { kind },
      totalRequests: 143,
    });
    expect(site.requests).toHaveLength(143);
    expect(lines.at(-1)).toMatch(
      /stopped at 2400 ms after 41 of 100 good answers/,
    );
  });

  it("reports a verification page in place of the catalog", async () => {
    const captcha = await fixture("challenge/reader-captcha.html");
    const report = await run({
      bookId: "9001",
      fetch: () => Promise.resolve(new Response(captcha)),
      host: "text",
      log: () => undefined,
      minMs: 100,
      requestsPerStep: 1,
      startMs: 100,
    });
    expect(report).toMatchObject({
      steps: [],
      stoppedBy: { kind: "refused" },
      totalRequests: 1,
    });
  });

  it("goes on from the step it stopped at and asks for the catalog once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "linovelib-dl-test-"));
    try {
      const site = await sampleSite(book(120));
      const clock = new VirtualClock();
      const probe = { minMs: 1920, requestsPerStep: 1, startMs: 1920 };
      const rest = { minMs: 1536, requestsPerStep: 100, startMs: 1920 };
      const reports = [];
      for (const part of [probe, rest]) {
        reports.push(
          await run({
            bookId: "9001",
            cacheDir: dir,
            fetch: site.fetch,
            host: "text",
            log: () => undefined,
            now: clock.nowFn,
            sleep: clock.sleep,
            ...part,
          }),
        );
      }
      expect(reports.map((report) => report.totalRequests)).toEqual([2, 200]);
      expect(reports[1]?.steps.map((step) => step.intervalMs)).toEqual([
        1920, 1536,
      ]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("stays at one interval for 150 different pages, the chosen chapters first", async () => {
    const site = await sampleSite({
      bookId: "9001",
      volumes: [
        {
          chapters: Array.from({ length: 80 }, (_, index) => ({
            id: String(1001 + index),
            pages: [{ paragraphs: 3 }, { paragraphs: 3 }],
            unresolvedInCatalog: index === 4,
          })),
          id: "100",
        },
      ],
    });
    const clock = new VirtualClock();
    const starts: number[] = [];
    const report = await run({
      bookId: "9001",
      fetch: (input, init) => {
        starts.push(clock.now);
        return site.fetch(input, init);
      },
      first: ["1005", "1003"],
      host: "text",
      log: () => undefined,
      minMs: 6000,
      now: clock.nowFn,
      requestsPerStep: 150,
      sleep: clock.sleep,
      startMs: 6000,
    });
    expect(report).toMatchObject({
      steps: [{ complete: true, intervalMs: 6000, requests: 150 }],
      stoppedBy: null,
    });
    const pages = site.requests.slice(1).map((url) => url.split("/").at(-1));
    expect(new Set(pages).size).toBe(150);
    expect(pages.slice(0, 6)).toEqual([
      "1005.html",
      "1005_2.html",
      "1003.html",
      "1003_2.html",
      "1001.html",
      "1001_2.html",
    ]);
    const gaps = starts.slice(1).map((at, index) => at - starts[index]!);
    expect(new Set(gaps)).toEqual(new Set([6000]));
  });

  it("keeps the finished steps when interrupted", async () => {
    let checks = 0;
    const { report } = await measureText({ stopped: () => ++checks > 120 });
    expect(report).toMatchObject({
      lastSafeIntervalMs: 3000,
      stoppedBy: { kind: "user" },
      totalRequests: 121,
    });
  });
});

describe("request-log", () => {
  it("reports how many requests each host got and how far apart", async () => {
    const clock = new VirtualClock();
    const log = new RequestLog(
      (input) =>
        Promise.resolve(
          new Response("", {
            status: (input as string).endsWith("/bad") ? 429 : 200,
          }),
        ),
      clock.nowFn,
    );
    for (const [url, wait] of [
      ["https://a.test/1", 100],
      ["https://b.test/1", 200],
      ["https://a.test/2", 500],
      ["https://a.test/bad", 0],
    ] as const) {
      await log.fetch(url);
      await clock.sleep(wait);
    }
    expect(log.byHost()).toEqual({
      "a.test": {
        medianIntervalMs: 500,
        notOk: 1,
        requests: 3,
        shortestIntervalMs: 300,
      },
      "b.test": {
        medianIntervalMs: null,
        notOk: 0,
        requests: 1,
        shortestIntervalMs: null,
      },
    });
  });
});
