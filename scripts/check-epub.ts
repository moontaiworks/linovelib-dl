/**
 * Builds sample EPUB files from the simulated site used by the tests and
 * validates them with W3C EPUBCheck. Fails on any error or warning.
 *
 *   EPUBCHECK_JAR=path/to/epubcheck.jar pnpm epub:check
 *
 * Without EPUBCHECK_JAR the jar is looked up in .epubcheck/ (see CONTRIBUTING.md).
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { downloadBook } from "../src/pipeline/download.ts";
import { VirtualClock } from "../test/helpers/clock.ts";
import { SAMPLE_BOOK, sampleSite } from "../test/helpers/sample-book.ts";

const run = promisify(execFile);

async function findJar(): Promise<string> {
  if (process.env.EPUBCHECK_JAR) return process.env.EPUBCHECK_JAR;
  const root = join(import.meta.dirname, "..", ".epubcheck");
  for (const entry of await readdir(root, { recursive: true }).catch(
    () => [],
  )) {
    if (entry.endsWith("epubcheck.jar")) return join(root, entry);
  }
  throw new Error(
    "EPUBCheck not found: set EPUBCHECK_JAR or unpack it into .epubcheck/",
  );
}

const jar = await findJar();
const dir = await mkdtemp(join(tmpdir(), "linovelib-dl-epubcheck-"));
try {
  const site = await sampleSite();
  const clock = new VirtualClock();
  const result = await downloadBook({
    book: SAMPLE_BOOK.bookId,
    cacheDir: join(dir, "cache"),
    fetch: site.fetch,
    now: clock.nowFn,
    outDir: join(dir, "out"),
    sleep: clock.sleep,
  });

  let failed = false;
  for (const volume of result.volumes) {
    try {
      const { stdout } = await run("java", [
        "-jar",
        jar,
        "--failonwarnings",
        volume.path,
      ]);
      const summary =
        stdout.split("\n").find((line) => /No errors|Messages:/.test(line)) ??
        stdout.trim();
      process.stdout.write(`${summary.trim()}  ${volume.path}\n`);
    } catch (error) {
      failed = true;
      const output = error as { stderr?: string; stdout?: string };
      process.stderr.write(`${output.stdout ?? ""}${output.stderr ?? ""}\n`);
    }
  }
  if (failed) process.exitCode = 1;
} finally {
  await rm(dir, { force: true, recursive: true });
}
