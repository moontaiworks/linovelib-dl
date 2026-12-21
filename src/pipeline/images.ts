import type { Logger } from "../logger.ts";
import type { BookStore } from "../store/book-store.ts";
import type { SiteClient } from "./site-client.ts";

import { RequestError } from "../errors.ts";

/**
 * Downloads images in the background while chapter pages are fetched. Each
 * URL is downloaded once; the image host's pacing keeps requests apart.
 */
export class ImageQueue {
  private readonly client: SiteClient;
  private finishedSinceSave = 0;
  private readonly log: Logger;
  private readonly pending = new Map<string, Promise<void>>();
  private readonly store: BookStore;

  constructor(client: SiteClient, store: BookStore, log: Logger) {
    this.client = client;
    this.store = store;
    this.log = log;
  }

  /** Starts downloading `url` unless it is stored or already queued. */
  enqueue(url: string): Promise<void> {
    const existing = this.pending.get(url);
    if (existing) return existing;

    const record = this.store.image(url);
    if (record?.status === "ok") {
      const done = Promise.resolve();
      this.pending.set(url, done);
      return done;
    }

    const task = this.download(url);
    // Failures surface through settle(); this keeps an early one from being
    // reported as an unhandled rejection before anyone waits for it.
    task.catch(() => undefined);
    this.pending.set(url, task);
    return task;
  }

  /** Waits for the given URLs. Failures are recorded, never thrown, except fatal ones. */
  async settle(urls: Iterable<string>): Promise<void> {
    await Promise.all([...urls].map((url) => this.enqueue(url)));
  }

  private async download(url: string): Promise<void> {
    try {
      const image = await this.client.fetchImage(url);
      await this.store.saveImage(
        url,
        image.data,
        image.mediaType,
        image.extension,
      );
      this.log.debug(`image ${url}`);
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      this.store.setImageMissing(url, error.message);
      this.log.warn(`image could not be downloaded: ${error.message}`);
    } finally {
      // The files are on disk already; saving the index every few images keeps
      // the manifest writes cheap while losing little on an interruption.
      if (++this.finishedSinceSave >= 20) {
        this.finishedSinceSave = 0;
        await this.store.save();
      }
    }
  }
}
