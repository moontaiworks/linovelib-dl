import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { UsageError } from "../errors.ts";
import { parseBookId } from "../site/urls.ts";
import { bookDir, BookStore } from "../store/book-store.ts";
import { isNotFound } from "../store/files.ts";
import { defaultCacheDir } from "../store/paths.ts";

export interface CachedBook {
  bookId: string;
  bytes: number;
  chapters: number;
  dir: string;
  title?: string | undefined;
  /** Set when the cache could not be read, e.g. after a format change. */
  unreadable?: boolean;
}

/** Lists the books in the cache with their size on disk. */
export async function listCachedBooks(
  cacheDir = defaultCacheDir(),
): Promise<CachedBook[]> {
  let ids: string[];
  try {
    ids = await readdir(join(cacheDir, "books"));
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }

  const books: CachedBook[] = [];
  for (const bookId of ids
    .filter((id) => /^\d+$/.test(id))
    .sort((a, b) => Number(a) - Number(b))) {
    const dir = bookDir(cacheDir, bookId);
    const bytes = await directorySize(dir);
    try {
      const store = await BookStore.open(cacheDir, bookId);
      const chapters = (store.catalog?.volumes ?? [])
        .flatMap((volume) => volume.chapters)
        .filter(
          (chapter) =>
            chapter.kind === "resolved" &&
            store.chapter(chapter.chapterId) !== undefined,
        ).length;
      books.push({ bookId, bytes, chapters, dir, title: store.info?.title });
    } catch {
      books.push({ bookId, bytes, chapters: 0, dir, unreadable: true });
    }
  }
  return books;
}

/** Deletes the cache of the given books, or the whole cache with `all`. Returns what was removed. */
export async function cleanCache(options: {
  all?: boolean;
  books?: string[];
  cacheDir?: string | undefined;
}): Promise<string[]> {
  const cacheDir = options.cacheDir ?? defaultCacheDir();
  if (options.all) {
    await rm(cacheDir, { force: true, recursive: true });
    return [cacheDir];
  }
  const books = options.books ?? [];
  if (books.length === 0) {
    throw new UsageError("name the books to remove, or pass --all");
  }

  const removed: string[] = [];
  for (const book of books) {
    const dir = bookDir(cacheDir, parseBookId(book));
    await rm(dir, { force: true, recursive: true });
    removed.push(dir);
  }
  return removed;
}

async function directorySize(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile())
      total += (await stat(join(entry.parentPath, entry.name))).size;
  }
  return total;
}
