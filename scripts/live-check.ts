/**
 * Checks the downloader against the live site. Run it on a machine that can
 * reach tw.linovelib.com; CI never talks to the site.
 *
 *   pnpm live:check <book> [volumes]   download into a temporary cache and validate the EPUB files
 *
 * Prints the volumes, the timing and every warning. With EPUBCHECK_JAR set (or
 * EPUBCheck unpacked in .epubcheck/) the EPUB files are validated too.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { downloadBook } from "../src/pipeline/download.ts";

const [book, volumes = "1"] = process.argv.slice(2);
if (!book) {
  process.stderr.write(
    "usage: pnpm live:check <book id or URL> [volumes, default 1]\n",
  );
  process.exit(2);
}

const dir = await mkdtemp(join(tmpdir(), "linovelib-dl-live-"));
const started = Date.now();
const log = (prefix: string) => (message: string) =>
  process.stderr.write(`${prefix}${message}\n`);

const result = await downloadBook({
  book,
  cacheDir: join(dir, "cache"),
  logger: { debug: log("  "), info: log(""), warn: log("warning: ") },
  outDir: join(dir, "out"),
  volumes,
});

const seconds = (Date.now() - started) / 1000;
const pages = result.volumes.reduce((sum, volume) => sum + volume.pages, 0);
process.stdout.write(
  `${JSON.stringify({ ...result, pagesPerMinute: Math.round((pages / seconds) * 60), seconds, workDir: dir }, null, 2)}\n`,
);

const jar =
  process.env.EPUBCHECK_JAR ??
  (
    await readdir(join(import.meta.dirname, "..", ".epubcheck"), {
      recursive: true,
    }).catch(() => [])
  )
    .filter((entry) => entry.endsWith("epubcheck.jar"))
    .map((entry) => join(import.meta.dirname, "..", ".epubcheck", entry))[0];
if (jar) {
  for (const volume of result.volumes) {
    const { stdout } = await promisify(execFile)("java", [
      "-jar",
      jar,
      volume.path,
    ]).catch((error: { stdout: string }) => error);
    process.stdout.write(
      `${stdout.split("\n").find((line) => /No errors|Messages:/.test(line)) ?? stdout}\n`,
    );
  }
}
