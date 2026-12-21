import type { BookInfo, ContentBlock } from "../../model.ts";

import { xmlAttr, xmlText } from "./xml.ts";

export const LANGUAGE = "zh-TW";

export const STYLESHEET = `@charset "UTF-8";
body {
  margin: 0 0.5em;
  line-height: 1.8;
  text-align: justify;
}
h1, h2 {
  font-weight: bold;
  line-height: 1.4;
  text-align: center;
  text-indent: 0;
}
h2 {
  margin: 1em 0 1.5em;
  font-size: 1.3em;
}
p {
  margin: 0;
  text-indent: 2em;
}
p.center {
  text-align: center;
  text-indent: 0;
}
p.gap {
  text-indent: 0;
}
p.missing {
  margin: 1em 0;
  text-align: center;
  text-indent: 0;
  font-size: 0.85em;
}
div.illustration {
  margin: 1em 0;
  text-align: center;
  text-indent: 0;
  page-break-inside: avoid;
}
div.illustration img {
  max-width: 100%;
  max-height: 95vh;
}
section.cover {
  margin: 0;
  padding: 0;
  text-align: center;
}
section.cover img {
  max-width: 100%;
  max-height: 100vh;
}
section.title-page {
  margin-top: 3em;
  text-align: center;
}
section.title-page p {
  margin: 0.8em 0;
  text-indent: 0;
}
section.title-page p.description {
  margin-top: 2em;
  text-align: left;
  text-indent: 2em;
}
`;

export interface ImageRef {
  href: string;
}

export function xhtmlDocument(title: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${LANGUAGE}" xml:lang="${LANGUAGE}">
<head>
<meta charset="UTF-8"/>
<title>${xmlText(title)}</title>
<link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
${body}
</body>
</html>
`;
}

export function coverBody(title: string, image: ImageRef): string {
  return `<section class="cover" epub:type="cover">
<img src="../${xmlAttr(image.href)}" alt="${xmlAttr(title)}"/>
</section>`;
}

export function titlePageBody(
  book: BookInfo,
  volumeTitle: string,
  sourceUrl: string,
): string {
  const lines = [
    `<h1>${xmlText(volumeTitle)}</h1>`,
    book.title !== volumeTitle ? `<p>${xmlText(book.title)}</p>` : "",
    book.author ? `<p>${xmlText(book.author)}</p>` : "",
    book.tags.length > 0 ? `<p>${xmlText(book.tags.join(" / "))}</p>` : "",
    ...(book.description ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => `<p class="description">${xmlText(line)}</p>`),
    `<p><a href="${xmlAttr(sourceUrl)}">${xmlText(sourceUrl)}</a></p>`,
  ];
  return `<section class="title-page" epub:type="titlepage">
${lines.filter(Boolean).join("\n")}
</section>`;
}

export function chapterBody(
  title: string,
  blocks: ContentBlock[],
  images: ReadonlyMap<string, ImageRef>,
): string {
  const content = blocks.map((block) => renderBlock(block, images)).join("\n");
  return `<section epub:type="chapter">
<h2>${xmlText(title)}</h2>
${content}
</section>`;
}

function renderBlock(
  block: ContentBlock,
  images: ReadonlyMap<string, ImageRef>,
): string {
  switch (block.kind) {
    case "break":
      return `<p class="gap">&#160;</p>`;
    case "image": {
      const image = images.get(block.url);
      return image
        ? `<div class="illustration"><img src="../${xmlAttr(image.href)}" alt=""/></div>`
        : `<p class="missing">[Illustration unavailable]</p>`;
    }
    case "paragraph":
      return block.align === "center"
        ? `<p class="center">${xmlText(block.text)}</p>`
        : `<p>${xmlText(block.text)}</p>`;
  }
}

export interface NavEntry {
  href: string;
  title: string;
}

export function navDocument(
  title: string,
  entries: NavEntry[],
  landmarks: { body: string; cover?: string },
): string {
  const items = entries
    .map(
      (entry) =>
        `<li><a href="${xmlAttr(entry.href)}">${xmlText(entry.title)}</a></li>`,
    )
    .join("\n");
  const landmarkItems = [
    landmarks.cover
      ? `<li><a epub:type="cover" href="${xmlAttr(landmarks.cover)}">Cover</a></li>`
      : "",
    `<li><a epub:type="bodymatter" href="${xmlAttr(landmarks.body)}">Start</a></li>`,
  ]
    .filter(Boolean)
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${LANGUAGE}" xml:lang="${LANGUAGE}">
<head>
<meta charset="UTF-8"/>
<title>${xmlText(title)}</title>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>${xmlText(title)}</h1>
<ol>
${items}
</ol>
</nav>
<nav epub:type="landmarks" id="landmarks" hidden="hidden">
<ol>
${landmarkItems}
</ol>
</nav>
</body>
</html>
`;
}

export function ncxDocument(
  identifier: string,
  title: string,
  entries: NavEntry[],
): string {
  const points = entries
    .map(
      (
        entry,
        index,
      ) => `<navPoint id="nav-${index + 1}" playOrder="${index + 1}">
<navLabel><text>${xmlText(entry.title)}</text></navLabel>
<content src="${xmlAttr(entry.href)}"/>
</navPoint>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${LANGUAGE}">
<head>
<meta name="dtb:uid" content="${xmlAttr(identifier)}"/>
<meta name="dtb:depth" content="1"/>
<meta name="dtb:totalPageCount" content="0"/>
<meta name="dtb:maxPageNumber" content="0"/>
</head>
<docTitle><text>${xmlText(title)}</text></docTitle>
<navMap>
${points}
</navMap>
</ncx>
`;
}

export const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
</rootfiles>
</container>
`;
