import { unzipSync } from "fflate";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DownloadOptions } from "../../src/pipeline/download.ts";
import type { FakeSite } from "../helpers/fake-site.ts";

import {
  SiteFormatError,
  SiteRefusedError,
  ThrottledError,
} from "../../src/errors.ts";
import { downloadBook } from "../../src/pipeline/download.ts";
import { getBookOverview } from "../../src/pipeline/overview.ts";
import { VirtualClock } from "../helpers/clock.ts";
import { fixture } from "../helpers/fixtures.ts";
import { SAMPLE_BOOK, sampleSite } from "../helpers/sample-book.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "linovelib-dl-test-"));
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

function options(
  site: FakeSite,
  extra: Partial<DownloadOptions> = {},
): DownloadOptions {
  const clock = new VirtualClock();
  return {
    book: SAMPLE_BOOK.bookId,
    cacheDir: join(dir, "cache"),
    fetch: site.fetch,
    now: clock.nowFn,
    outDir: join(dir, "out"),
    retryBaseMs: 10,
    sleep: clock.sleep,
    ...extra,
  };
}

async function chapterText(epubPath: string, index: number): Promise<string[]> {
  const files = unzipSync(await readFile(epubPath));
  const xhtml = new TextDecoder().decode(
    files[`OEBPS/text/chapter-${String(index).padStart(4, "0")}.xhtml`],
  );
  return [...xhtml.matchAll(/<p>([^<]*)<\/p>/g)].map((match) => match[1] ?? "");
}

const chapterRequests = (site: FakeSite) =>
  site.requests.filter((url) => /\/novel\/\d+\/\d+(?:_\d+)?\.html$/.test(url));

describe("downloadBook", () => {
  it("downloads every volume into an EPUB with the text in reading order", async () => {
    const site = await sampleSite();
    const result = await downloadBook(options(site));

    expect(result.title).toBe("Test Book");
    expect(
      result.volumes.map((volume) => [
        volume.position,
        volume.status,
        volume.chapters,
        volume.pages,
      ]),
    ).toEqual([
      [1, "written", 3, 5],
      [2, "written", 2, 3],
    ]);
    expect(await readdir(join(dir, "out"))).toEqual([
      "001 Test Book 1 Volume 100 9001-100.epub",
      "002 Test Book 2 Volume 200 9001-200.epub",
    ]);

    const first = result.volumes[0]!.path;
    expect(await chapterText(first, 2)).toEqual(site.expectedText("102"));
    expect(await chapterText(first, 3)).toEqual(site.expectedText("103"));
    expect(result.volumes[0]!.images).toBe(3);
    expect(result.warnings).toEqual([]);
  });

  it("fetches each page once and the reader script once", async () => {
    const site = await sampleSite();
    await downloadBook(options(site));
    const chapters = chapterRequests(site);
    expect(new Set(chapters).size).toBe(chapters.length);
    expect(chapters).toHaveLength(8);
    expect(
      site.requests.filter((url) => url.endsWith("ekx58hr4e3.js")),
    ).toHaveLength(1);
  });

  it("resolves javascript: catalog links from the volume page", async () => {
    const site = await sampleSite();
    await downloadBook(options(site, { volumes: "1" }));
    expect(site.requests).toContain(
      "https://tw.linovelib.com/novel/9001/vol_100.html",
    );
    expect(site.requests).toContain(
      "https://tw.linovelib.com/novel/9001/103.html",
    );
  });

  it("falls back to the previous chapter's next link when the volume page hides a chapter too", async () => {
    const book = structuredClone(SAMPLE_BOOK);
    book.volumes[0]!.chapters[2]!.unresolvedOnVolumePage = true;
    const site = await sampleSite(book);
    const result = await downloadBook(options(site, { volumes: "1" }));
    expect(await chapterText(result.volumes[0]!.path, 3)).toEqual(
      site.expectedText("103"),
    );
  });

  it("resumes after an interruption without fetching finished pages again", async () => {
    const site = await sampleSite();
    let chapterPages = 0;
    site.override((url) => {
      if (
        /\/\d+(?:_\d+)?\.html$/.test(url.pathname) &&
        !url.pathname.includes("vol_")
      ) {
        chapterPages++;
        if (chapterPages === 4) return new Response("gone", { status: 404 });
      }
      return undefined;
    });
    await expect(downloadBook(options(site))).rejects.toThrow(/not found/);
    const before = chapterRequests(site);

    const result = await downloadBook(options(site));
    const after = chapterRequests(site).slice(before.length);
    expect(after[0]).toBe(before.at(-1)); // continues with the page that failed
    expect(after).not.toContain(before[0]);
    expect(new Set(before.slice(0, -1)).isDisjointFrom(new Set(after))).toBe(
      true,
    );
    expect(await chapterText(result.volumes[0]!.path, 2)).toEqual(
      site.expectedText("102"),
    );
  });

  it("treats truncated pages as throttling: cools down, slows down and continues", async () => {
    const site = await sampleSite();
    site.truncate("/novel/9001/102_2.html", 2);
    const result = await downloadBook(options(site));
    expect(result.volumes).toHaveLength(2);
    expect(await chapterText(result.volumes[0]!.path, 2)).toEqual(
      site.expectedText("102"),
    );
    expect(
      chapterRequests(site).filter((url) => url.endsWith("102_2.html")),
    ).toHaveLength(3);
  });

  it("learns the safe interval and starts the next run from it", async () => {
    const site = await sampleSite();
    await downloadBook(
      options(site, {
        policies: {
          "tw.linovelib.com": {
            cooldownBaseMs: 1000,
            cooldownMaxMs: 1000,
            initialIntervalMs: 400,
            maxIntervalMs: 5000,
            minIntervalMs: 50,
            slowDownFactor: 1.5,
            speedUpAfter: 2,
            speedUpFactor: 0.5,
          },
        },
      }),
    );
    const machine = JSON.parse(
      await readFile(join(dir, "cache", "machine.json"), "utf8"),
    ) as {
      pacing: Record<string, { safeIntervalMs: number }>;
    };
    expect(machine.pacing["tw.linovelib.com"]?.safeIntervalMs).toBeLessThan(
      400,
    );
  });

  it("stops with a resumable error when the site keeps throttling", async () => {
    const site = await sampleSite();
    site.truncate("/novel/9001/101.html", 1000);
    await expect(
      downloadBook(options(site, { throttleBudgetMs: 120_000 })),
    ).rejects.toBeInstanceOf(ThrottledError);
  });

  it("stops at a verification page instead of trying to pass it", async () => {
    const site = await sampleSite();
    site.override((url) =>
      url.pathname.endsWith("/catalog")
        ? new Response("<title>Just a moment...</title>", { status: 403 })
        : undefined,
    );
    await expect(downloadBook(options(site))).rejects.toBeInstanceOf(
      SiteRefusedError,
    );
  });

  it("stops at the site's captcha page without retrying and keeps what it has", async () => {
    const captcha = await fixture("challenge/reader-captcha.html");
    const site = await sampleSite();
    let blocked = true;
    site.override((url) =>
      blocked && url.pathname === "/novel/9001/102_2.html"
        ? new Response(captcha, { headers: { "content-type": "text/html" } })
        : undefined,
    );
    await expect(downloadBook(options(site))).rejects.toBeInstanceOf(
      SiteRefusedError,
    );
    expect(chapterRequests(site)).toEqual([
      "https://tw.linovelib.com/novel/9001/101.html",
      "https://tw.linovelib.com/novel/9001/102.html",
      "https://tw.linovelib.com/novel/9001/102_2.html",
    ]);

    blocked = false;
    site.requests.length = 0;
    await downloadBook(options(site));
    expect(chapterRequests(site)[0]).toBe(
      "https://tw.linovelib.com/novel/9001/102_2.html",
    );
  });

  it("records an image that cannot be downloaded and reports it", async () => {
    const site = await sampleSite();
    site.override((url) =>
      url.pathname.endsWith("/2.jpg")
        ? new Response("missing", { status: 404 })
        : undefined,
    );
    const result = await downloadBook(options(site, { volumes: "1" }));
    expect(result.volumes[0]).toMatchObject({ images: 2, missingImages: 1 });
    expect(result.warnings.some((warning) => warning.includes("2.jpg"))).toBe(
      true,
    );
    const files = unzipSync(await readFile(result.volumes[0]!.path));
    expect(
      new TextDecoder().decode(files["OEBPS/text/chapter-0001.xhtml"]),
    ).toContain("Illustration unavailable");
  });

  it("on a rerun, fetches only new chapters and rebuilds only the volume that changed", async () => {
    const book = structuredClone(SAMPLE_BOOK);
    const site = await sampleSite(book);
    const first = await downloadBook(options(site));
    const firstVolumeStat = await stat(first.volumes[0]!.path);

    book.volumes[1]!.chapters.push({ id: "203", pages: [{ paragraphs: 4 }] });
    const updated = await sampleSite(book);
    const second = await downloadBook(options(updated));

    expect(second.volumes.map((volume) => volume.status)).toEqual([
      "unchanged",
      "written",
    ]);
    expect(chapterRequests(updated)).toEqual([
      "https://tw.linovelib.com/novel/9001/203.html",
    ]);
    expect((await stat(second.volumes[0]!.path)).mtimeMs).toBe(
      firstVolumeStat.mtimeMs,
    );
    expect(second.volumes[1]!.chapters).toBe(3);
  });

  it("downloads only the selected volumes", async () => {
    const site = await sampleSite();
    const result = await downloadBook(options(site, { volumes: "2" }));
    expect(result.volumes.map((volume) => volume.volumeId)).toEqual(["200"]);
    expect(
      chapterRequests(site).every((url) => /\/20\d(?:_\d+)?\.html$/.test(url)),
    ).toBe(true);
  });

  it("refuses a page that belongs to another chapter", async () => {
    const site = await sampleSite();
    site.override((url) =>
      url.pathname === "/novel/9001/101.html"
        ? site.fetchSync("/novel/9001/201.html")
        : undefined,
    );
    await expect(downloadBook(options(site))).rejects.toBeInstanceOf(
      SiteFormatError,
    );
  });
});

describe("getBookOverview", () => {
  it("lists volumes and what is already downloaded", async () => {
    const site = await sampleSite();
    await downloadBook(options(site, { volumes: "1" }));
    const overview = await getBookOverview({
      ...options(site),
      book: "https://tw.linovelib.com/novel/9001.html",
    });
    expect(overview.info).toMatchObject({
      author: "Test Author",
      status: "ongoing",
      title: "Test Book",
    });
    expect(
      overview.volumes.map((volume) => [
        volume.position,
        volume.chapters,
        volume.downloadedChapters,
      ]),
    ).toEqual([
      [1, 3, 3],
      [2, 2, 0],
    ]);
  });
});
