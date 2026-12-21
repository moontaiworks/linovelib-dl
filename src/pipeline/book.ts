import type {
  BookInfo,
  Catalog,
  ChapterPage,
  ChapterRef,
  VolumeRef,
} from "../model.ts";
import type { BookStore } from "../store/book-store.ts";
import type { Session } from "./session.ts";

import { bookInfoUrl } from "../site/urls.ts";

/** Refreshes the catalog and book info, keeping what the site no longer shows. */
export async function refreshBook(
  session: Session,
  store: BookStore,
): Promise<Catalog> {
  const catalog = await session.client.fetchCatalog(store.bookId);
  store.setCatalog(mergeCatalog(store.catalog, catalog));

  const fetched = await session.client.fetchBookInfo(store.bookId);
  const info: BookInfo = {
    ...store.info,
    ...fetched,
    bookId: store.bookId,
    tags: fetched?.tags.length ? fetched.tags : (store.info?.tags ?? []),
    title: fetched?.title ?? store.info?.title ?? `Book ${store.bookId}`,
    url: bookInfoUrl(store.bookId),
  };
  store.setInfo(info);
  await store.save();
  return store.catalog ?? catalog;
}

/** Fills book info gaps (title, author, cover) from a chapter page's ReadParams. */
export function enrichInfoFromPage(store: BookStore, page: ChapterPage): void {
  const info = store.info;
  if (!info) return;
  const next: BookInfo = { ...info };
  let changed = false;
  if (page.author && !next.author) {
    next.author = page.author;
    changed = true;
  }
  if (page.bookTitle && next.title === `Book ${store.bookId}`) {
    next.title = page.bookTitle;
    changed = true;
  }
  if (page.coverUrl && !next.coverUrl) {
    next.coverUrl = page.coverUrl;
    changed = true;
  }
  if (changed) store.setInfo(next);
}

/**
 * Keeps chapter links resolved in an earlier run when the new catalog shows
 * the same chapter as a `javascript:` placeholder again.
 */
function mergeCatalog(previous: Catalog | undefined, next: Catalog): Catalog {
  if (!previous) return next;
  const oldVolumes = new Map(
    previous.volumes.map((volume) => [volume.volumeId, volume]),
  );

  return {
    ...next,
    volumes: next.volumes.map((volume): VolumeRef => {
      const old = oldVolumes.get(volume.volumeId);
      if (!old) return volume;
      return {
        ...volume,
        chapters: volume.chapters.map((chapter, index): ChapterRef => {
          const known = old.chapters[index];
          return chapter.kind === "unresolved" &&
            known?.kind === "resolved" &&
            known.title === chapter.title
            ? known
            : chapter;
        }),
      };
    }),
  };
}
