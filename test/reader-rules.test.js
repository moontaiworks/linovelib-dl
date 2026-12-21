import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  createReaderRulesLoader,
  createVolumeEpubFiles,
  downloadChapter,
  findReaderScriptUrls,
  parseChapterPage,
  parseReaderRules,
  ReaderRulesError,
  streamCatalogVolumes,
  walkPagesFrom,
} from "../dist/index.js";

// Fixtures under test/fixtures keep the HTML structure, ReadParams, paragraph
// count, empty paragraphs, image positions and server-side shuffled order of
// tw.linovelib.com pages (book 2848), but every paragraph is replaced by a
// made-up placeholder "Paragraph NNN", numbered by its position in the served
// HTML, and titles, author and meta are placeholders too. Test data must never
// contain novel text from the site (see AGENTS.md).
// *.expected.txt hold the visible paragraph order: 2848-142749.expected.txt
// matches headless Chromium rendering the live page, and
// 2848-142749.seed-changed.expected.txt comes from running the site's own
// reader script with the seed constants of reader-rules-seed-changed.js.txt.
const fixture = (name) =>
  readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const expectedLines = async (name) =>
  (await fixture(name)).trimEnd().split("\n");

const PAGE_URL = "https://tw.linovelib.com/novel/2848/142749.html";
const SHORT_PAGE_URL = "https://tw.linovelib.com/novel/2848/142755_4.html";
const READER_SCRIPT_URL = "https://tw.linovelib.com/themes/zhmb/js/ekx58hr4e3.js";

const visibleOrder = (page) =>
  page.content
    .filter((node) => node.type !== "br")
    .map((node) => (node.type === "img" ? node.src : node.text))
    .filter(Boolean);

const LIVE_RULES = {
  fixedParagraphCount: 20,
  seedMultiplier: 872,
  seedOffset: 255,
  lcgMultiplier: 9302,
  lcgIncrement: 49397,
  lcgModulus: 233280,
};

test("parseReaderRules reads the live JIEQI_READER_RULES block", async () => {
  assert.deepEqual(parseReaderRules(await fixture("reader-rules.js.txt")), LIVE_RULES);
});

test("parseChapterPage restores the paragraph order a browser shows", async () => {
  const rules = parseReaderRules(await fixture("reader-rules.js.txt"));
  const page = parseChapterPage(await fixture("2848-142749.html"), PAGE_URL, rules);

  assert.deepEqual(visibleOrder(page), await expectedLines("2848-142749.expected.txt"));
  // The spot reported in #161: the last fixed paragraph is followed by the
  // 86th served paragraph, as the browser shows it.
  const index = page.lines.indexOf("Paragraph 020");
  assert.equal(page.lines[index + 1], "Paragraph 086");
});

test("a changed seed in the reader script is read and used to restore", async () => {
  const script = await fixture("reader-rules-seed-changed.js.txt");
  const rules = parseReaderRules(script);

  assert.deepEqual(rules, { ...LIVE_RULES, seedMultiplier: 368, seedOffset: 51 });

  const page = parseChapterPage(await fixture("2848-142749.html"), PAGE_URL, rules);
  const expected = await expectedLines("2848-142749.seed-changed.expected.txt");
  assert.deepEqual(visibleOrder(page), expected);
  assert.notDeepEqual(expected, await expectedLines("2848-142749.expected.txt"));
});

test("parseReaderRules fails when the rules block is missing", () => {
  assert.throws(
    () => parseReaderRules("function zation(){}"),
    (error) =>
      error instanceof ReaderRulesError &&
      /could not read the paragraph order restore rules: JIEQI_READER_RULES_BEGIN block not found/.test(
        error.message,
      ),
  );
});

test("parseReaderRules fails when the seed formula has an unexpected shape", async () => {
  const script = (await fixture("reader-rules.js.txt")).replace(
    /Number\((_0x\w+)\)\*/,
    "Math.abs($1)*",
  );

  assert.throws(() => parseReaderRules(script), /seed formula .* not found/);
});

test("parseChapterPage refuses to restore without rules instead of guessing", async () => {
  const html = await fixture("2848-142749.html");
  assert.throws(
    () => parseChapterPage(html, PAGE_URL),
    ReaderRulesError,
  );
});

test("walkPagesFrom fails with a rules error when the reader script has no rules", async () => {
  const fetched = [];
  const html = await fixture("2848-142749.html");

  await assert.rejects(
    async () => {
      for await (const _page of walkPagesFrom(PAGE_URL, {
        maxPages: 1,
        fetchHtml: async (url) => {
          fetched.push(url);
          return url === PAGE_URL ? html : "/* no rules here */";
        },
      })) {
        // consume
      }
    },
    (error) =>
      error instanceof ReaderRulesError &&
      error.message.includes("no reader script with JIEQI_READER_RULES_BEGIN"),
  );
  assert.ok(fetched.includes(READER_SCRIPT_URL));
});

test("findReaderScriptUrls takes the script path from the page, last same-site script first", async () => {
  const urls = findReaderScriptUrls(await fixture("2848-142749.html"), PAGE_URL);

  assert.equal(urls[0], READER_SCRIPT_URL);
  assert.ok(urls.every((url) => url.startsWith("https://tw.linovelib.com/")));
});

test("the reader script is fetched once for a whole multi-volume run", async () => {
  const chapterHtml = await fixture("2848-142749.html");
  const shortHtml = await fixture("2848-142755_4.html");
  const script = await fixture("reader-rules.js.txt");
  const catalog = `
    <div class="catalog-volume">
      <div class="chapter-bar"><a href="/novel/2848/vol_1.html"><h3>Vol 1</h3></a></div>
      <ul><li class="jsChapter"><a href="/novel/2848/142749.html">序章</a></li></ul>
    </div>
    <div class="catalog-volume">
      <div class="chapter-bar"><a href="/novel/2848/vol_2.html"><h3>Vol 2</h3></a></div>
      <ul><li class="jsChapter"><a href="/novel/2848/142755.html">六章</a></li></ul>
    </div>`;
  const pages = {
    "https://tw.linovelib.com/novel/2848/catalog": catalog,
    [PAGE_URL]: chapterHtml,
    "https://tw.linovelib.com/novel/2848/142755.html": shortHtml,
    [READER_SCRIPT_URL]: script,
  };
  const fetched = [];
  const volumes = [];

  for await (const volume of streamCatalogVolumes(
    { bookId: "2848" },
    {
      fetchHtml: async (url) => {
        fetched.push(url);
        if (!(url in pages)) throw new Error(`unexpected fetch ${url}`);
        return pages[url];
      },
    },
  )) {
    volumes.push(volume);
  }

  assert.equal(volumes.length, 2);
  assert.equal(fetched.filter((url) => url === READER_SCRIPT_URL).length, 1);
  assert.deepEqual(
    visibleOrder(volumes[0].chapters[0].pages[0]),
    await expectedLines("2848-142749.expected.txt"),
  );
});

test("createReaderRulesLoader reports the script URL when its rules are malformed", async () => {
  const load = createReaderRulesLoader(async (url) =>
    url === READER_SCRIPT_URL
      ? "/* JIEQI_READER_RULES_BEGIN */ (function(){})(); /* JIEQI_READER_RULES_END */"
      : "",
  );

  await assert.rejects(
    load(await fixture("2848-142749.html"), PAGE_URL),
    (error) =>
      error instanceof ReaderRulesError &&
      error.message.includes(READER_SCRIPT_URL) &&
      error.message.includes("seed formula"),
  );
});

// Behaviour that must not change.

test("pages with at most the fixed paragraph count keep their server order", async () => {
  const html = await fixture("2848-142755_4.html");
  const page = parseChapterPage(html, SHORT_PAGE_URL, LIVE_RULES);

  assert.ok(page.content.filter((node) => node.type === "p").length <= 20);
  assert.deepEqual(visibleOrder(page), await expectedLines("2848-142755_4.expected.txt"));
});

test("images and line breaks keep their positions while paragraphs are restored", async () => {
  const rules = LIVE_RULES;
  const page = parseChapterPage(await fixture("2848-142749.html"), PAGE_URL, rules);
  const positions = (nodes) =>
    nodes.flatMap((node, index) => (node.type === "p" ? [] : [`${index}:${node.type}`]));
  const unshuffled = parseChapterPage(await fixture("2848-142749.html"), PAGE_URL, {
    ...rules,
    fixedParagraphCount: 1_000,
  });

  assert.deepEqual(positions(page.content), positions(unshuffled.content));
  assert.ok(page.content.some((node) => node.type === "img"));
});

test("downloadChapter keeps its JSON result shape", async () => {
  const pages = {
    [PAGE_URL]: await fixture("2848-142749.html"),
    [READER_SCRIPT_URL]: await fixture("reader-rules.js.txt"),
  };
  const result = await downloadChapter(
    { bookId: "2848", chapterId: "142749" },
    { fetchHtml: async (url) => pages[url] },
  );
  const json = JSON.parse(JSON.stringify(result));

  assert.deepEqual(Object.keys(json), ["bookId", "pages"]);
  assert.equal(json.pages.length, 1);
  assert.deepEqual(Object.keys(json.pages[0]), [
    "url",
    "title",
    "volumeTitle",
    "readParams",
    "previousUrl",
    "nextUrl",
    "indexUrl",
    "nextLinkLabel",
    "content",
    "lines",
    "text",
  ]);
});

test("EPUB keeps the placeholder and source link for images that failed to download", async () => {
  const page = parseChapterPage(await fixture("2848-142749.html"), PAGE_URL, LIVE_RULES);
  const files = createVolumeEpubFiles({
    bookId: "2848",
    title: "test",
    identifier: "linovelib-2848-142747",
    chapters: [{ title: "序章", pages: [page] }],
  });
  const chapter = files.find((file) => file.path === "OEBPS/chapters/chapter-001.xhtml").content;

  assert.match(chapter, /照片載入失敗/);
  assert.match(
    chapter,
    /<a href="https:\/\/img3\.readpai\.com\/2\/2848\/142748\/192119\.jpg">https:\/\/img3\.readpai\.com\/2\/2848\/142748\/192119\.jpg<\/a>/,
  );
});
