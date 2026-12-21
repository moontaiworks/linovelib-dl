import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  createVolumeEpubFiles,
  DEFAULT_TRUNCATED_PAGE_RETRY_DELAYS_MS,
  downloadChapter,
  formatCliHelp,
  isTruncatedReaderPage,
  parseChapterPage,
  parseCliOptions,
  parseReaderRules,
  streamCatalogVolumes,
  TruncatedReaderPageError,
  walkPagesFrom,
} from "../dist/index.js";

// 2848-142749.truncated.html is the cut-down page tw.linovelib.com served for
// chapter 142749 when requested too often (HTTP 200): one <p> holding the
// lines separated by <br>, cut off after about 1000 characters, without the
// chapter's illustration. Its structure, line count and blank lines are kept,
// 2848-142755_4.truncated.html is the same variant of an 18-line short page:
// its text fits in 1000 characters, but it is still one <p> split by <br>.
// Their structure, line count and blank lines are kept, every line is replaced
// by a placeholder "Line NNN" (see AGENTS.md).
const fixture = (name) =>
  readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const PAGE_URL = "https://tw.linovelib.com/novel/2848/142749.html";
const SHORT_PAGE_URL = "https://tw.linovelib.com/novel/2848/142755_4.html";
const READER_SCRIPT_URL = "https://tw.linovelib.com/themes/zhmb/js/ekx58hr4e3.js";

const fakeSleep = () => {
  const waits = [];
  return { waits, sleep: async (ms) => void waits.push(ms) };
};

/** Serves each URL's responses in order, repeating the last one. */
const sequenceFetch = (responses) => {
  const calls = [];
  const fetchHtml = async (url) => {
    calls.push(url);
    const queue = responses.get(url);
    if (!queue) throw new Error(`unexpected fetch ${url}`);
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  return { calls, fetchHtml };
};

test("the short truncated page is detected by its structure", async () => {
  const html = await fixture("2848-142755_4.truncated.html");
  const rules = parseReaderRules(await fixture("reader-rules.js.txt"));

  assert.equal(isTruncatedReaderPage(html), true);
  assert.throws(() => parseChapterPage(html, SHORT_PAGE_URL, rules), TruncatedReaderPageError);
});

test("the truncated page fixture is detected", async () => {
  const html = await fixture("2848-142749.truncated.html");
  const rules = parseReaderRules(await fixture("reader-rules.js.txt"));

  assert.equal(isTruncatedReaderPage(html), true);
  assert.throws(() => parseChapterPage(html, PAGE_URL, rules), (error) => {
    assert.ok(error instanceof TruncatedReaderPageError);
    assert.equal(error.url, PAGE_URL);
    return true;
  });
});

test("full pages are not taken for truncated ones", async () => {
  // 142749 has 91 paragraphs and an illustration, 142755_4 is an 18-paragraph
  // short page.
  assert.equal(isTruncatedReaderPage(await fixture("2848-142749.html")), false);
  assert.equal(isTruncatedReaderPage(await fixture("2848-142755_4.html")), false);
});

test("a single-paragraph page without line breaks is not taken for truncated", async () => {
  const html = (await fixture("2848-142755_4.html")).replace(
    /(<div id="acontent" class="acontent">)[\s\S]*?(<\/div>)/,
    "$1\n<p>Paragraph 001</p>\n$2",
  );
  assert.equal(isTruncatedReaderPage(html), false);
});

test("a truncated page is fetched again after a wait and the full page is kept", async () => {
  const truncated = await fixture("2848-142749.truncated.html");
  const full = await fixture("2848-142749.html");
  const { calls, fetchHtml } = sequenceFetch(
    new Map([
      [PAGE_URL, [truncated, truncated, full]],
      [READER_SCRIPT_URL, [await fixture("reader-rules.js.txt")]],
    ]),
  );
  const { waits, sleep } = fakeSleep();
  const logs = [];

  const pages = [];
  for await (const page of walkPagesFrom(PAGE_URL, {
    fetchHtml,
    maxPages: 1,
    truncatedPageRetry: { delaysMs: [100, 200, 300], sleep, log: (m) => logs.push(m) },
  })) {
    pages.push(page);
  }

  assert.equal(calls.filter((url) => url === PAGE_URL).length, 3);
  assert.deepEqual(waits, [100, 200]);
  assert.equal(logs.length, 2);
  assert.match(logs[0], /truncated page for https:\/\/tw\.linovelib\.com\/novel\/2848\/142749\.html/);
  assert.match(logs[0], /retry 1\/3/);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].lines.filter((line) => line.startsWith("Paragraph ")).length, 91);
  assert.ok(pages[0].content.some((node) => node.type === "img"));
});

test("a page that stays truncated stops the download with its URL and a suggestion", async () => {
  const truncated = await fixture("2848-142749.truncated.html");
  const { calls, fetchHtml } = sequenceFetch(
    new Map([
      [PAGE_URL, [truncated]],
      [READER_SCRIPT_URL, [await fixture("reader-rules.js.txt")]],
    ]),
  );
  const { waits, sleep } = fakeSleep();

  await assert.rejects(
    downloadChapter(
      { bookId: "2848", chapterId: "142749" },
      { fetchHtml, truncatedPageRetry: { delaysMs: [100, 200], sleep, log: () => {} } },
    ),
    (error) => {
      assert.ok(error instanceof TruncatedReaderPageError);
      assert.match(error.message, /https:\/\/tw\.linovelib\.com\/novel\/2848\/142749\.html/);
      assert.match(error.message, /truncated/);
      assert.match(error.message, /wait a while before running again/);
      // No interval given: the 250 ms default is quoted, and the suggestion
      // never goes below one second.
      assert.match(error.message, /current 250 ms/);
      assert.match(error.message, /--request-interval-ms 1000 or more/);
      return true;
    },
  );
  assert.equal(calls.filter((url) => url === PAGE_URL).length, 3);
  assert.deepEqual(waits, [100, 200]);
});

test("the suggested interval follows the current --request-interval-ms", async () => {
  const truncated = await fixture("2848-142749.truncated.html");
  const { sleep } = fakeSleep();
  const messageFor = async (requestIntervalMs) => {
    const { fetchHtml } = sequenceFetch(new Map([[PAGE_URL, [truncated]]]));
    try {
      for await (const _page of walkPagesFrom(PAGE_URL, {
        fetchHtml,
        maxPages: 1,
        requestIntervalMs,
        truncatedPageRetry: { delaysMs: [1], sleep, log: () => {} },
      })) {
        // drain
      }
    } catch (error) {
      return error.message;
    }
    assert.fail("expected the walk to stop");
  };

  assert.match(await messageFor(250), /current 250 ms, e\.g\. --request-interval-ms 1000 or more/);
  assert.match(await messageFor(3000), /current 3000 ms, e\.g\. --request-interval-ms 6000 or more/);
  assert.match(await messageFor(8000), /current 8000 ms, e\.g\. --request-interval-ms 16000 or more/);
});

test("truncated pages are retried twice, after 10 s and 30 s, by default", async () => {
  assert.deepEqual(DEFAULT_TRUNCATED_PAGE_RETRY_DELAYS_MS, [10_000, 30_000]);
  const truncated = await fixture("2848-142749.truncated.html");
  const { calls, fetchHtml } = sequenceFetch(new Map([[PAGE_URL, [truncated]]]));
  const { waits, sleep } = fakeSleep();

  await assert.rejects(async () => {
    for await (const _page of walkPagesFrom(PAGE_URL, {
      fetchHtml,
      maxPages: 1,
      truncatedPageRetry: { sleep, log: () => {} },
    })) {
      // drain
    }
  }, /still truncated after 2 retries/);
  assert.deepEqual(waits, [10_000, 30_000]);
  assert.equal(calls.length, 3);
});

test("the retry notice goes to stderr by default", async () => {
  const truncated = await fixture("2848-142749.truncated.html");
  const { fetchHtml } = sequenceFetch(
    new Map([
      [PAGE_URL, [truncated, await fixture("2848-142749.html")]],
      [READER_SCRIPT_URL, [await fixture("reader-rules.js.txt")]],
    ]),
  );
  const { sleep } = fakeSleep();
  const written = [];
  const originalWrite = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return true;
  };
  try {
    for await (const _page of walkPagesFrom(PAGE_URL, {
      fetchHtml,
      maxPages: 1,
      truncatedPageRetry: { delaysMs: [100], sleep },
    })) {
      // drain
    }
  } finally {
    process.stderr.write = originalWrite;
  }
  assert.equal(written.length, 1);
  assert.match(written[0], /truncated page for .*142749\.html.*retry 1\/1/);
});

test("an EPUB volume is not produced from a page that stays truncated", async () => {
  const truncated = await fixture("2848-142749.truncated.html");
  const catalogUrl = "https://tw.linovelib.com/novel/2848/catalog";
  const catalog = `<html><body>
    <div class="catalog-volume">
      <div class="chapter-bar"><a href="/novel/2848/vol_142747.html"><h3>Placeholder Volume</h3></a></div>
      <ul><li class="jsChapter"><a href="/novel/2848/142749.html"><span class="chapter-index">Chapter One</span></a></li></ul>
    </div></body></html>`;
  const { fetchHtml } = sequenceFetch(
    new Map([
      [catalogUrl, [catalog]],
      [PAGE_URL, [truncated]],
      [READER_SCRIPT_URL, [await fixture("reader-rules.js.txt")]],
    ]),
  );
  const { sleep } = fakeSleep();

  const yielded = [];
  await assert.rejects(async () => {
    for await (const result of streamCatalogVolumes(
      { bookId: "2848", volumeId: "142747" },
      { fetchHtml, truncatedPageRetry: { delaysMs: [1], sleep, log: () => {} } },
    )) {
      yielded.push(createVolumeEpubFiles({
        bookId: "2848",
        title: result.volume.title,
        identifier: "x",
        chapters: result.chapters,
        imageAssets: new Map(),
      }));
    }
  }, TruncatedReaderPageError);
  assert.equal(yielded.length, 0);
});

test("the default request interval stays 250 ms under the same option name", () => {
  assert.equal(parseCliOptions(["--book-id", "2848"]).requestIntervalMs, 250);
  assert.equal(
    parseCliOptions(["--book-id", "2848", "--request-interval-ms", "5000"]).requestIntervalMs,
    5000,
  );
  assert.match(formatCliHelp(), /--request-interval-ms <ms> Wait at least ms between requests \(default: 250\)/);
});

test("a missing illustration still gets the placeholder and source link", async () => {
  const rules = parseReaderRules(await fixture("reader-rules.js.txt"));
  const page = parseChapterPage(await fixture("2848-142749.html"), PAGE_URL, rules);
  const image = page.content.find((node) => node.type === "img");

  const files = createVolumeEpubFiles({
    bookId: "2848",
    title: "Placeholder Volume",
    identifier: "linovelib-2848-142747",
    chapters: [{ title: "Chapter One", pages: [page] }],
  });
  const chapter = files.find((file) => file.path === "OEBPS/chapters/chapter-001.xhtml");

  assert.match(chapter.content, /照片載入失敗/);
  assert.ok(chapter.content.includes(`<a href="${image.src}">${image.src}</a>`));
});

test("the JSON download result keeps its shape", async () => {
  const { fetchHtml } = sequenceFetch(
    new Map([
      [PAGE_URL, [await fixture("2848-142749.html")]],
      [READER_SCRIPT_URL, [await fixture("reader-rules.js.txt")]],
    ]),
  );
  const result = await downloadChapter(
    { bookId: "2848", chapterId: "142749", maxPages: 1 },
    { fetchHtml },
  );

  assert.deepEqual(Object.keys(result).sort(), ["bookId", "pages"]);
  assert.deepEqual(Object.keys(result.pages[0]).sort(), [
    "content",
    "indexUrl",
    "lines",
    "nextLinkLabel",
    "nextUrl",
    "previousUrl",
    "readParams",
    "text",
    "title",
    "url",
    "volumeTitle",
  ]);
});

test("volumes finished before a page stays truncated are still yielded", async () => {
  const catalogUrl = "https://tw.linovelib.com/novel/2848/catalog";
  const catalog = `<html><body>
    <div class="catalog-volume">
      <div class="chapter-bar"><a href="/novel/2848/vol_142740.html"><h3>Placeholder Volume A</h3></a></div>
      <ul><li class="jsChapter"><a href="/novel/2848/142755_4.html"><span class="chapter-index">Chapter Six</span></a></li></ul>
    </div>
    <div class="catalog-volume">
      <div class="chapter-bar"><a href="/novel/2848/vol_142747.html"><h3>Placeholder Volume B</h3></a></div>
      <ul><li class="jsChapter"><a href="/novel/2848/142749.html"><span class="chapter-index">Chapter One</span></a></li></ul>
    </div></body></html>`;
  const { fetchHtml } = sequenceFetch(
    new Map([
      [catalogUrl, [catalog]],
      [SHORT_PAGE_URL, [await fixture("2848-142755_4.html")]],
      [PAGE_URL, [await fixture("2848-142749.truncated.html")]],
      [READER_SCRIPT_URL, [await fixture("reader-rules.js.txt")]],
    ]),
  );
  const { sleep } = fakeSleep();

  const finished = [];
  await assert.rejects(async () => {
    for await (const result of streamCatalogVolumes(
      { bookId: "2848" },
      { fetchHtml, truncatedPageRetry: { delaysMs: [1, 2], sleep, log: () => {} } },
    )) {
      finished.push(result.volume.volumeId);
    }
  }, /truncated page for https:\/\/tw\.linovelib\.com\/novel\/2848\/142749\.html/);
  assert.deepEqual(finished, ["142740"]);
});
