import { zipSync } from "fflate";

import type { BookInfo, ContentBlock } from "../../model.ts";
import type { ImageRef, NavEntry } from "./templates.ts";

import {
  chapterBody,
  CONTAINER_XML,
  coverBody,
  LANGUAGE,
  navDocument,
  ncxDocument,
  STYLESHEET,
  titlePageBody,
  xhtmlDocument,
} from "./templates.ts";
import { uuidV5FromUrl } from "./uuid.ts";
import { xmlAttr, xmlText } from "./xml.ts";

export interface EpubImage {
  data: Uint8Array;
  extension: string;
  mediaType: string;
}

export interface EpubChapter {
  blocks: ContentBlock[];
  title: string;
}

export interface EpubVolumeInput {
  book: BookInfo;
  chapters: EpubChapter[];
  cover?: EpubImage | undefined;
  /** Images by source URL; URLs missing here render as a placeholder. */
  images: ReadonlyMap<string, EpubImage>;
  /** Time written to `dcterms:modified`. */
  modified: Date;
  volume: {
    /** 1-based position of the volume in the book. */
    position: number;
    title: string;
    url: string;
    volumeId: string;
  };
}

interface ManifestItem {
  href: string;
  id: string;
  mediaType: string;
  properties?: string;
}

/** The identifier a volume keeps across rebuilds, so readers see the same book. */
export function volumeIdentifier(volumeUrl: string): string {
  return `urn:uuid:${uuidV5FromUrl(volumeUrl)}`;
}

/** Builds an EPUB 3 package (with an EPUB 2 NCX for older readers) for one volume. */
export function buildVolumeEpub(input: EpubVolumeInput): Uint8Array {
  const identifier = volumeIdentifier(input.volume.url);
  const files: Record<string, string | Uint8Array> = {};
  const manifest: ManifestItem[] = [];
  const spine: string[] = [];

  const add = (
    path: string,
    content: string | Uint8Array,
    item: Omit<ManifestItem, "href">,
  ): void => {
    files[`OEBPS/${path}`] = content;
    manifest.push({ ...item, href: path });
  };

  add("styles/book.css", STYLESHEET, { id: "css", mediaType: "text/css" });

  const imageRefs = new Map<string, ImageRef>();
  let imageIndex = 0;
  for (const [url, image] of input.images) {
    imageIndex++;
    const href = `images/image-${String(imageIndex).padStart(4, "0")}${image.extension}`;
    add(href, image.data, {
      id: `image-${imageIndex}`,
      mediaType: image.mediaType,
    });
    imageRefs.set(url, { href });
  }

  let coverHref: string | undefined;
  if (input.cover) {
    const href = `images/cover${input.cover.extension}`;
    add(href, input.cover.data, {
      id: "cover-image",
      mediaType: input.cover.mediaType,
      properties: "cover-image",
    });
    add(
      "text/cover.xhtml",
      xhtmlDocument(
        input.volume.title,
        coverBody(input.volume.title, { href }),
      ),
      {
        id: "cover",
        mediaType: "application/xhtml+xml",
      },
    );
    spine.push("cover");
    coverHref = "text/cover.xhtml";
  }

  add(
    "text/title.xhtml",
    xhtmlDocument(
      input.volume.title,
      titlePageBody(input.book, input.volume.title, input.volume.url),
    ),
    { id: "title-page", mediaType: "application/xhtml+xml" },
  );
  spine.push("title-page");

  const toc: NavEntry[] = [];
  input.chapters.forEach((chapter, index) => {
    const id = `chapter-${String(index + 1).padStart(4, "0")}`;
    const href = `text/${id}.xhtml`;
    add(
      href,
      xhtmlDocument(
        chapter.title,
        chapterBody(chapter.title, chapter.blocks, imageRefs),
      ),
      {
        id,
        mediaType: "application/xhtml+xml",
      },
    );
    spine.push(id);
    toc.push({ href, title: chapter.title });
  });

  const bodyHref = toc[0]?.href ?? "text/title.xhtml";
  add(
    "nav.xhtml",
    navDocument(input.volume.title, toc, {
      body: bodyHref,
      ...(coverHref ? { cover: coverHref } : {}),
    }),
    {
      id: "nav",
      mediaType: "application/xhtml+xml",
      properties: "nav",
    },
  );
  add("toc.ncx", ncxDocument(identifier, input.volume.title, toc), {
    id: "ncx",
    mediaType: "application/x-dtbncx+xml",
  });

  const opf = packageDocument(input, identifier, manifest, spine);
  const modified = input.modified;

  return zipSync({
    mimetype: [
      new TextEncoder().encode("application/epub+zip"),
      { level: 0, mtime: modified },
    ],
    "META-INF/container.xml": [encode(CONTAINER_XML), { mtime: modified }],
    "OEBPS/content.opf": [encode(opf), { mtime: modified }],
    ...Object.fromEntries(
      Object.entries(files).map(([path, content]) => [
        path,
        [
          encode(content),
          { level: isCompressed(path) ? 0 : 6, mtime: modified },
        ],
      ]),
    ),
  });
}

function packageDocument(
  input: EpubVolumeInput,
  identifier: string,
  manifest: ManifestItem[],
  spine: string[],
): string {
  const { book, volume } = input;
  const metadata = [
    `<dc:identifier id="pub-id">${xmlText(identifier)}</dc:identifier>`,
    `<dc:title id="title">${xmlText(volume.title)}</dc:title>`,
    `<dc:language>${LANGUAGE}</dc:language>`,
    book.author
      ? `<dc:creator id="creator">${xmlText(book.author)}</dc:creator>`
      : "",
    book.author
      ? `<meta refines="#creator" property="role" scheme="marc:relators">aut</meta>`
      : "",
    book.description
      ? `<dc:description>${xmlText(book.description)}</dc:description>`
      : "",
    ...book.tags.map((tag) => `<dc:subject>${xmlText(tag)}</dc:subject>`),
    `<dc:source>${xmlText(volume.url)}</dc:source>`,
    `<meta property="dcterms:modified">${formatModified(input.modified)}</meta>`,
    `<meta property="belongs-to-collection" id="series">${xmlText(book.title)}</meta>`,
    `<meta refines="#series" property="collection-type">series</meta>`,
    `<meta refines="#series" property="group-position">${volume.position}</meta>`,
    input.cover ? `<meta name="cover" content="cover-image"/>` : "",
  ].filter(Boolean);

  const items = manifest.map(
    (item) =>
      `<item id="${xmlAttr(item.id)}" href="${xmlAttr(item.href)}" media-type="${xmlAttr(item.mediaType)}"${
        item.properties ? ` properties="${item.properties}"` : ""
      }/>`,
  );
  const itemrefs = spine.map((id) => `<itemref idref="${xmlAttr(id)}"/>`);

  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="${LANGUAGE}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
${metadata.join("\n")}
</metadata>
<manifest>
${items.join("\n")}
</manifest>
<spine toc="ncx">
${itemrefs.join("\n")}
</spine>
</package>
`;
}

function encode(content: string | Uint8Array): Uint8Array {
  return typeof content === "string"
    ? new TextEncoder().encode(content)
    : content;
}

/** Images are already compressed; deflating them again only costs time. */
function isCompressed(path: string): boolean {
  return /\.(?:jpe?g|png|gif|webp)$/i.test(path);
}

function formatModified(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}
