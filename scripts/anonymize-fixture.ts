/**
 * Turns a page saved from tw.linovelib.com into a test fixture without any
 * novel text, keeping everything the parsers depend on: HTML structure,
 * ReadParams ids and URLs, the number and served order of paragraphs, empty
 * paragraphs, line breaks and image positions.
 *
 *   pnpm fixture:anonymize <chapter|catalog|volume|info> <saved.html> <fixture.html>
 *
 * Chapter paragraphs become `Paragraph NNN` (numbered by served position, so a
 * test can compare against the order a browser shows); lines of a truncated
 * page become `Line NNN`; chapter and volume titles become `Chapter NNN` and
 * `Volume NN`; every other text node becomes `Text NNN`. Review the output
 * before committing it.
 */
import type { AnyNode } from "domhandler";

import * as cheerio from "cheerio";
import { isTag, isText } from "domhandler";
import { readFile, writeFile } from "node:fs/promises";

type PageType = "catalog" | "chapter" | "info" | "volume";

const KEEP_PARAMS = new Set([
  "articleid",
  "chapterid",
  "chapterisvip",
  "page",
  "readtime",
  "subid",
  "url_articleinfo",
  "url_home",
  "url_image",
  "url_index",
  "url_next",
  "url_previous",
  "userid",
]);

export function anonymize(html: string, type: PageType): string {
  const $ = cheerio.load(html);
  const pad = (value: number, width = 3) => String(value).padStart(width, "0");

  $("title").text(`Placeholder ${type} page`);
  $('meta[name="keywords"], meta[name="description"]').attr("content", "");
  $("meta[property]").each((index, element) => {
    const property = $(element).attr("property") ?? "";
    if (!/image|url/.test(property))
      $(element).attr("content", `Meta ${pad(index + 1)}`);
  });
  $("[alt], [title]").removeAttr("alt").removeAttr("title");

  if (type === "chapter") {
    const content = $("#acontent").first();
    const paragraphs = content.children("p").toArray();
    const truncated =
      paragraphs.filter((p) => $(p).text().trim() !== "").length === 1 &&
      content.find("p br").length > 0;
    let counter = 0;
    if (truncated) {
      const paragraph = $(paragraphs.find((p) => $(p).text().trim() !== ""));
      paragraph.contents().each((_, node) => {
        if (isText(node) && node.data.trim() !== "")
          node.data = `Line ${pad(++counter)}`;
      });
    } else {
      for (const p of paragraphs) {
        const element = $(p);
        if (element.text().trim() !== "")
          element.text(`Paragraph ${pad(++counter)}`);
      }
    }
    $("#atitle").text("Chapter Title");
    $(".atitle h3").text("Placeholder Volume");
  }

  if (type === "catalog" || type === "volume") {
    let chapter = 0;
    $(".chapter-index, .chapter-title").each((_, element) => {
      $(element).text(`Chapter ${pad(++chapter)}`);
    });
    $(".chapter-bar h3").each((index, element) => {
      $(element).text(`Volume ${pad(index + 1, 2)}`);
    });
  }

  let generic = 0;
  const sweep = (node: AnyNode): void => {
    if (isTag(node)) {
      if (node.name === "script" || node.name === "style") return;
      for (const child of node.children) sweep(child);
      return;
    }
    if (
      isText(node) &&
      /[\p{L}\p{N}]/u.test(node.data) &&
      !/^(?:Paragraph|Line|Chapter|Volume) \d+$/.test(node.data.trim())
    ) {
      node.data = node.data.replace(/\S[\s\S]*\S|\S/, `Text ${pad(++generic)}`);
    }
  };
  for (const node of $("body").contents().toArray()) sweep(node);

  return $.html().replace(
    /(var\s+ReadParams\s*=\s*\{)([\s\S]*?)(\})/,
    (_match, open: string, body: string, close: string) => {
      const replaced = body.replace(
        /([A-Za-z_]\w*)\s*:\s*(['"])((?:\\.|(?!\2).)*)\2/g,
        (pair, key: string, quote: string) =>
          KEEP_PARAMS.has(key)
            ? pair
            : `${key}:${quote}Placeholder ${key}${quote}`,
      );
      return `${open}${replaced}${close}`;
    },
  );
}

if (import.meta.main) {
  const [type, input, output] = process.argv.slice(2);
  if (
    !type ||
    !input ||
    !output ||
    !["catalog", "chapter", "info", "volume"].includes(type)
  ) {
    process.stderr.write(
      "usage: pnpm fixture:anonymize <chapter|catalog|volume|info> <saved.html> <fixture.html>\n",
    );
    process.exit(2);
  }
  await writeFile(
    output,
    anonymize(await readFile(input, "utf8"), type as PageType),
  );
  process.stderr.write(`wrote ${output}; review it before committing\n`);
}
