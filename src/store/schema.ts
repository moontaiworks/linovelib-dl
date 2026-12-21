import { z } from "zod";

/** Bump when a cached file's shape changes incompatibly. */
export const SCHEMA_VERSION = 1;

const chapterRef = z.discriminatedUnion("kind", [
  z.object({
    chapterId: z.string(),
    kind: z.literal("resolved"),
    title: z.string(),
    url: z.string(),
  }),
  z.object({
    kind: z.literal("unresolved"),
    rawHref: z.string(),
    title: z.string(),
  }),
]);

const volumeRef = z.object({
  chapters: z.array(chapterRef),
  coverUrl: z.string().exactOptional(),
  title: z.string(),
  url: z.string(),
  volumeId: z.string(),
});

export const bookInfoSchema = z.object({
  author: z.string().exactOptional(),
  bookId: z.string(),
  coverUrl: z.string().exactOptional(),
  description: z.string().exactOptional(),
  status: z.enum(["completed", "ongoing"]).exactOptional(),
  tags: z.array(z.string()),
  title: z.string(),
  url: z.string(),
});

export const catalogSchema = z.object({
  bookId: z.string(),
  volumes: z.array(volumeRef),
});

const contentBlock = z.discriminatedUnion("kind", [
  z.object({
    align: z.literal("center").exactOptional(),
    kind: z.literal("paragraph"),
    text: z.string(),
  }),
  z.object({ kind: z.literal("break") }),
  z.object({ kind: z.literal("image"), url: z.string() }),
]);

export const chapterPageSchema = z.object({
  author: z.string().exactOptional(),
  blocks: z.array(contentBlock),
  bookTitle: z.string().exactOptional(),
  chapterId: z.string(),
  chapterTitle: z.string(),
  coverUrl: z.string().exactOptional(),
  nextUrl: z.string().exactOptional(),
  pageNumber: z.number().int().positive(),
  url: z.string(),
});

export const storedPageSchema = z.object({
  fetchedAt: z.string(),
  page: chapterPageSchema,
  schemaVersion: z.literal(SCHEMA_VERSION),
});

const chapterRecord = z.object({
  /** Chapter id the last page's "next" link pointed to, if it left the chapter. */
  nextChapterId: z.string().exactOptional(),
  /** URL the last page's "next" link pointed to, if it left the chapter. */
  nextChapterUrl: z.string().exactOptional(),
  pageCount: z.number().int().positive(),
});

const imageRecord = z.discriminatedUnion("status", [
  z.object({
    file: z.string(),
    mediaType: z.string(),
    status: z.literal("ok"),
  }),
  z.object({ error: z.string(), status: z.literal("missing") }),
]);

const outputRecord = z.object({ fingerprint: z.string(), path: z.string() });

export const manifestSchema = z.object({
  bookId: z.string(),
  catalog: catalogSchema.exactOptional(),
  /** Completed chapters by chapter id. */
  chapters: z.record(z.string(), chapterRecord),
  /** Downloaded images by source URL. */
  images: z.record(z.string(), imageRecord),
  info: bookInfoSchema.exactOptional(),
  /** Rendered files by volume id, to skip volumes that did not change. */
  outputs: z.record(z.string(), outputRecord),
  schemaVersion: z.literal(SCHEMA_VERSION),
  updatedAt: z.string(),
});

const readerRules = z.object({
  fixedParagraphCount: z.number().int(),
  lcgIncrement: z.number().int(),
  lcgModulus: z.number().int(),
  lcgMultiplier: z.number().int(),
  seedMultiplier: z.number().int(),
  seedOffset: z.number().int(),
});

export const machineStateSchema = z.object({
  /** Safe request intervals learned on this machine, by host. */
  pacing: z.record(
    z.string(),
    z.object({ safeIntervalMs: z.number(), updatedAt: z.string() }),
  ),
  /** Parsed reader rules by the SHA-256 of the reader script, with the URL it came from. */
  readerRules: z.record(
    z.string(),
    z.object({ rules: readerRules, url: z.string() }),
  ),
  schemaVersion: z.literal(SCHEMA_VERSION),
});

export type ImageRecord = z.infer<typeof imageRecord>;
export type MachineState = z.infer<typeof machineStateSchema>;
export type Manifest = z.infer<typeof manifestSchema>;
export type StoredPage = z.infer<typeof storedPageSchema>;
