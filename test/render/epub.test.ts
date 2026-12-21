import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import type { EpubVolumeInput } from "../../src/render/epub/build.ts";

import {
  buildVolumeEpub,
  volumeIdentifier,
} from "../../src/render/epub/build.ts";
import { safeFileName, volumeFileName } from "../../src/render/filename.ts";
import { TINY_PNG } from "../helpers/fake-site.ts";

const INPUT: EpubVolumeInput = {
  book: {
    author: "Test Author",
    bookId: "1",
    description: "First line.\nSecond <line> & more.",
    tags: ["Tag A", "Tag B"],
    title: "Test Book",
    url: "https://tw.linovelib.com/novel/1.html",
  },
  chapters: [
    {
      blocks: [
        { kind: "paragraph", text: "Hello & <world>" },
        { kind: "break" },
        { kind: "image", url: "https://img3.readpai.com/a.png" },
        { kind: "image", url: "https://img3.readpai.com/missing.png" },
        { align: "center", kind: "paragraph", text: "Centered" },
      ],
      title: "Chapter One",
    },
    {
      blocks: [{ kind: "paragraph", text: "Bye\u0001" }],
      title: "Chapter Two",
    },
  ],
  cover: { data: TINY_PNG, extension: ".png", mediaType: "image/png" },
  images: new Map([
    [
      "https://img3.readpai.com/a.png",
      { data: TINY_PNG, extension: ".png", mediaType: "image/png" },
    ],
  ]),
  modified: new Date("2026-12-22T01:02:03.456Z"),
  volume: {
    position: 3,
    title: "Test Book 3",
    url: "https://tw.linovelib.com/novel/1/vol_5.html",
    volumeId: "5",
  },
};

function files(): Record<string, string> {
  const entries = unzipSync(buildVolumeEpub(INPUT));
  return Object.fromEntries(
    Object.entries(entries).map(([name, data]) => [
      name,
      name.endsWith(".png") ? "" : new TextDecoder().decode(data),
    ]),
  );
}

describe("buildVolumeEpub", () => {
  it("stores the mimetype first and uncompressed", () => {
    const zip = buildVolumeEpub(INPUT);
    // Local file header: signature, then compression method at byte 8.
    expect(new TextDecoder().decode(zip.subarray(30, 38))).toBe("mimetype");
    expect(zip[8]).toBe(0);
    expect(new TextDecoder().decode(zip.subarray(38, 58))).toBe(
      "application/epub+zip",
    );
  });

  it("writes complete package metadata with a stable identifier", () => {
    const opf = files()["OEBPS/content.opf"]!;
    expect(volumeIdentifier(INPUT.volume.url)).toBe(
      volumeIdentifier(INPUT.volume.url),
    );
    expect(opf).toContain(
      `<dc:identifier id="pub-id">${volumeIdentifier(INPUT.volume.url)}</dc:identifier>`,
    );
    expect(opf).toContain('<dc:title id="title">Test Book 3</dc:title>');
    expect(opf).toContain('<dc:creator id="creator">Test Author</dc:creator>');
    expect(opf).toContain(
      "<dc:description>First line.\nSecond &lt;line&gt; &amp; more.</dc:description>",
    );
    expect(opf).toContain("<dc:subject>Tag B</dc:subject>");
    expect(opf).toContain(
      '<meta property="dcterms:modified">2026-12-22T01:02:03Z</meta>',
    );
    expect(opf).toContain(
      '<meta refines="#series" property="group-position">3</meta>',
    );
    expect(opf).toContain('properties="cover-image"');
    expect(opf).toMatch(
      /<spine toc="ncx">\s*<itemref idref="cover"\/>\s*<itemref idref="title-page"\/>/,
    );
  });

  it("renders chapters with escaped text, images and placeholders", () => {
    const chapter = files()["OEBPS/text/chapter-0001.xhtml"]!;
    expect(chapter).toContain("<p>Hello &amp; &lt;world&gt;</p>");
    expect(chapter).toContain('<img src="../images/image-0001.png" alt=""/>');
    expect(chapter).toContain("[Illustration unavailable]");
    expect(chapter).toContain('<p class="center">Centered</p>');
    expect(files()["OEBPS/text/chapter-0002.xhtml"]).toContain("<p>Bye</p>");
  });

  it("lists every chapter in the nav document and the NCX", () => {
    const all = files();
    for (const name of ["OEBPS/nav.xhtml", "OEBPS/toc.ncx"]) {
      expect(all[name]).toContain("text/chapter-0001.xhtml");
      expect(all[name]).toContain("Chapter Two");
    }
  });
});

describe("file names", () => {
  it("prefix the catalog position and end with the ids", () => {
    expect(volumeFileName(1, "測試書名 1 測試卷名", "2013", "72288")).toBe(
      "001 測試書名 1 測試卷名 2013-72288.epub",
    );
    expect(safeFileName('A<B>:"C"/?')).toBe("A_B___C___");
    expect(safeFileName("  ...  ")).toBe("untitled");
  });
});
