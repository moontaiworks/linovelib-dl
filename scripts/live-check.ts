/**
 * Checks the downloader against the live site. Run it on a machine that can
 * reach tw.linovelib.com; CI never talks to the site.
 *
 *   pnpm live:check <book> [volumes]   download into a temporary cache and validate the EPUB files
 *
 * Prints the volumes, the timing, every warning and the pace each host was asked
 * at. Fails at the first throttled response. With EPUBCHECK_JAR set (or
 * EPUBCheck unpacked in .epubcheck/) the EPUB files are validated too.
 */
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { downloadBook } from "../src/pipeline/download.ts";
import { RequestLog } from "./request-log.ts";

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

const requestLog = new RequestLog();
const logWarnings: string[] = [];

const seconds = () => (Date.now() - started) / 1000;
const result = await downloadBook({
  book,
  cacheDir: join(dir, "cache"),
  fetch: requestLog.fetch,
  logger: {
    debug: log("  "),
    info: log(""),
    warn: (message) => {
      logWarnings.push(message);
      log("warning: ")(message);
    },
  },
  outDir: join(dir, "out"),
  // The check fails at the first sign of throttling instead of waiting it out.
  throttleBudgetMs: 0,
  volumes,
}).catch((error: unknown) => {
  process.stdout.write(
    `${JSON.stringify({ error: String(error), hosts: requestLog.byHost(), logWarnings, seconds: seconds(), workDir: dir }, null, 2)}\n`,
  );
  process.exit(1);
});

const pages = result.volumes.reduce((sum, volume) => sum + volume.pages, 0);
process.stdout.write(
  `${JSON.stringify({ ...result, hosts: requestLog.byHost(), logWarnings, pagesPerMinute: Math.round((pages / seconds()) * 60), seconds: seconds(), workDir: dir }, null, 2)}\n`,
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
    // Java cannot open a file with a Chinese name under a POSIX locale, and
    // EPUBCheck then still reports "0 errors", so check a plainly named copy
    // and trust the exit code instead of the summary.
    const copy = join(dir, `volume-${volume.volumeId}.epub`);
    await copyFile(volume.path, copy);
    try {
      await promisify(execFile)("java", [
        "-jar",
        jar,
        "--failonwarnings",
        copy,
      ]);
      process.stdout.write(`EPUBCheck passed: ${volume.path}\n`);
    } catch (error) {
      const output = error as { stderr?: string; stdout?: string };
      process.stderr.write(
        `EPUBCheck failed: ${volume.path}\n${output.stdout ?? ""}${output.stderr ?? String(error)}\n`,
      );
      process.exitCode = 1;
    }
  }
}
