import type { BookInfo } from "../model.ts";
import type { SessionOptions } from "./session.ts";

import { parseBookId } from "../site/urls.ts";
import { BookStore } from "../store/book-store.ts";
import { refreshBook } from "./book.ts";
import { openSession } from "./session.ts";

export interface VolumeOverview {
  chapters: number;
  /** Chapters already downloaded into the cache. */
  downloadedChapters: number;
  position: number;
  title: string;
  /** Chapters the catalog lists without a link; resolved while downloading. */
  unresolvedChapters: number;
  url: string;
  volumeId: string;
}

export interface BookOverview {
  info: BookInfo;
  volumes: VolumeOverview[];
}

/** Reads the book's metadata and catalog (two requests) and reports what is cached. */
export async function getBookOverview(
  options: SessionOptions & { book: string },
): Promise<BookOverview> {
  const bookId = parseBookId(options.book);
  const session = await openSession(options);
  const store = await BookStore.open(session.cacheDir, bookId);
  try {
    const catalog = await refreshBook(session, store);
    return {
      info: store.info as BookInfo,
      volumes: catalog.volumes.map((volume, index) => ({
        chapters: volume.chapters.length,
        downloadedChapters: volume.chapters.filter(
          (chapter) =>
            chapter.kind === "resolved" &&
            store.chapter(chapter.chapterId) !== undefined,
        ).length,
        position: index + 1,
        title: volume.title,
        unresolvedChapters: volume.chapters.filter(
          (chapter) => chapter.kind === "unresolved",
        ).length,
        url: volume.url,
        volumeId: volume.volumeId,
      })),
    };
  } finally {
    await session.close();
  }
}
