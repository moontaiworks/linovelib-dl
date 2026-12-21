/**
 * Format-neutral data shared by the site adapter, the store, the pipeline and
 * the renderers. Nothing here knows about HTML, HTTP or files.
 */

/** Book-level metadata, merged from the book info page and chapter pages. */
export interface BookInfo {
  author?: string;
  bookId: string;
  coverUrl?: string;
  description?: string;
  /** Whether the site marks the book as finished or still being serialized. */
  status?: "completed" | "ongoing";
  tags: string[];
  title: string;
  url: string;
}

/** A chapter as listed by the catalog or a volume page. */
export type ChapterRef =
  | { chapterId: string; kind: "resolved"; title: string; url: string }
  | { kind: "unresolved"; rawHref: string; title: string };

/** A volume as listed by the catalog. */
export interface VolumeRef {
  chapters: ChapterRef[];
  coverUrl?: string;
  title: string;
  url: string;
  volumeId: string;
}

/** The book's table of contents. */
export interface Catalog {
  bookId: string;
  volumes: VolumeRef[];
}

/** One piece of a chapter page's content, in reading order. */
export type ContentBlock =
  | { align?: "center"; kind: "paragraph"; text: string }
  | { kind: "break" }
  | { kind: "image"; url: string };

/** A parsed and order-restored chapter page. */
export interface ChapterPage {
  author?: string;
  blocks: ContentBlock[];
  bookTitle?: string;
  chapterId: string;
  chapterTitle: string;
  coverUrl?: string;
  nextUrl?: string;
  /** 1-based page number within the chapter. */
  pageNumber: number;
  url: string;
}
