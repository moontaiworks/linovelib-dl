/**
 * Measures how fast a host can be asked before it starts limiting requests,
 * to set the defaults in src/transport/policies.ts. Run it on the machine the
 * defaults are for; it sends real requests.
 *
 *   node scripts/measure-pacing.ts <book> [startMs] [requestsPerStep]
 *
 * Walks the chapter pages of the book at a fixed interval, shortening the
 * interval by 20% after each step of requests, and stops at the first
 * truncated page. Prints the last interval that never triggered truncation.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ThrottledError } from "../src/errors.ts";
import { silentLogger } from "../src/logger.ts";
import { SiteClient } from "../src/pipeline/site-client.ts";
import { parseBookId } from "../src/site/urls.ts";
import { MachineStore } from "../src/store/machine-store.ts";
import { DEFAULT_POLICIES } from "../src/transport/policies.ts";
import { Transport } from "../src/transport/transport.ts";

const [book, start = "1500", perStep = "20"] = process.argv.slice(2);
if (!book) {
  process.stderr.write(
    "usage: node scripts/measure-pacing.ts <book> [startMs] [requestsPerStep]\n",
  );
  process.exit(2);
}

const machine = await MachineStore.open(
  await mkdtemp(join(tmpdir(), "linovelib-dl-measure-")),
);
let interval = Number(start);
let lastSafe: number | undefined;
const bookId = parseBookId(book);

const makeClient = (ms: number) =>
  new SiteClient(
    new Transport({
      fixedIntervalMs: ms,
      policies: DEFAULT_POLICIES,
      throttleBudgetMs: 0,
    }),
    machine,
    silentLogger,
  );

const catalog = await makeClient(interval).fetchCatalog(bookId);
const urls = catalog.volumes.flatMap((volume) =>
  volume.chapters.flatMap((chapter) =>
    chapter.kind === "resolved" ? [chapter.url] : [],
  ),
);
let cursor = 0;

for (;;) {
  const client = makeClient(interval);
  process.stderr.write(`trying ${interval} ms for ${perStep} requests\n`);
  try {
    for (let i = 0; i < Number(perStep); i++) {
      const url = urls[cursor++ % urls.length];
      if (url) await client.fetchChapterPage(url);
    }
  } catch (error) {
    if (!(error instanceof ThrottledError)) throw error;
    process.stdout.write(
      `${JSON.stringify({ host: "tw.linovelib.com", lastSafeIntervalMs: lastSafe, throttledAtMs: interval })}\n`,
    );
    break;
  }
  lastSafe = interval;
  interval = Math.round(interval * 0.8);
  if (interval < 50) {
    process.stdout.write(
      `${JSON.stringify({ host: "tw.linovelib.com", lastSafeIntervalMs: lastSafe, throttledAtMs: null })}\n`,
    );
    break;
  }
}
