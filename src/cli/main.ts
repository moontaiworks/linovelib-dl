import {
  Command,
  CommanderError,
  InvalidArgumentError,
  Option,
} from "commander";
import { createRequire } from "node:module";

import type { Logger } from "../logger.ts";
import type { SessionOptions } from "../pipeline/session.ts";

import { LinovelibError, UsageError } from "../errors.ts";
import { cleanCache, listCachedBooks } from "../pipeline/cache.ts";
import { downloadBook } from "../pipeline/download.ts";
import { getBookOverview } from "../pipeline/overview.ts";
import { defaultCacheDir } from "../store/paths.ts";
import { formatBytes, printDownload, printOverview } from "./output.ts";

export interface CliIo {
  stderr: (text: string) => void;
  stdout: (text: string) => void;
}

interface GlobalOptions {
  cacheDir?: string;
  quiet?: boolean;
  userAgent?: string;
  verbose?: boolean;
}

const defaultIo: CliIo = {
  stderr: (text) => process.stderr.write(text),
  stdout: (text) => process.stdout.write(text),
};

/** Runs the CLI and returns the exit code: 0 on success, 1 on failure, 2 on bad usage. */
export async function main(
  argv: string[],
  io: CliIo = defaultIo,
  overrides: Partial<SessionOptions> = {},
): Promise<number> {
  const program = buildProgram(io, overrides);
  try {
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : 2;
    }
    if (error instanceof LinovelibError) {
      io.stderr(`error: ${error.message}\n`);
      if (error.hint) io.stderr(`hint: ${error.hint}\n`);
      return error instanceof UsageError ? 2 : 1;
    }
    io.stderr(
      `error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    return 1;
  }
}

function buildProgram(io: CliIo, overrides: Partial<SessionOptions>): Command {
  const program = new Command()
    .name("linovelib-dl")
    .description(
      "Download novels from tw.linovelib.com as one EPUB per volume.",
    )
    .version(packageVersion(), "-V, --version")
    .option(
      "--cache-dir <dir>",
      `cache directory (default: ${defaultCacheDir()})`,
    )
    .option("--user-agent <ua>", "User-Agent header to send")
    .option("--verbose", "log every request decision")
    .option("-q, --quiet", "only log warnings and errors")
    .exitOverride()
    .configureOutput({ writeErr: io.stderr, writeOut: io.stdout })
    .showHelpAfterError();

  const session = (command: Command): SessionOptions => {
    const global = command.optsWithGlobals<GlobalOptions>();
    return {
      cacheDir: global.cacheDir,
      logger: createLogger(io, global),
      userAgent: global.userAgent,
      ...overrides,
    };
  };

  program
    .command("info")
    .description("show a book's details and volumes")
    .argument("<book>", "book id or URL")
    .option("--json", "print the result as JSON on stdout")
    .action(
      async (book: string, options: { json?: boolean }, command: Command) => {
        const overview = await getBookOverview({ ...session(command), book });
        io.stdout(
          options.json
            ? `${JSON.stringify(overview)}\n`
            : printOverview(overview),
        );
      },
    );

  program
    .command("download")
    .description(
      "download volumes as EPUB files (resumes where the last run stopped)",
    )
    .argument("<book>", "book id or URL")
    .option(
      "-v, --volumes <list>",
      "volume positions from `info`, e.g. 1-3,5 or 4- (default: all)",
    )
    .option("-o, --out <dir>", "directory for the EPUB files", ".")
    .addOption(
      new Option(
        "--interval <ms>",
        "fixed wait between requests to a host, instead of adapting the speed",
      ).argParser(parseNonNegativeInteger),
    )
    .option("--force", "rebuild EPUB files even when nothing changed")
    .option("--json", "print the result as JSON on stdout")
    .action(
      async (
        book: string,
        options: {
          force?: boolean;
          interval?: number;
          json?: boolean;
          out: string;
          volumes?: string;
        },
        command: Command,
      ) => {
        const result = await downloadBook({
          ...session(command),
          book,
          force: options.force ?? false,
          intervalMs: options.interval,
          outDir: options.out,
          volumes: options.volumes,
        });
        io.stdout(
          options.json ? `${JSON.stringify(result)}\n` : printDownload(result),
        );
      },
    );

  const cache = program
    .command("cache")
    .description("manage the download cache");

  cache
    .command("ls")
    .description("list cached books")
    .option("--json", "print the result as JSON on stdout")
    .action(async (options: { json?: boolean }, command: Command) => {
      const cacheDir =
        command.optsWithGlobals<GlobalOptions>().cacheDir ?? overrides.cacheDir;
      const books = await listCachedBooks(cacheDir ?? defaultCacheDir());
      if (options.json) {
        io.stdout(`${JSON.stringify(books)}\n`);
        return;
      }
      if (books.length === 0) {
        io.stdout("The cache is empty.\n");
        return;
      }
      for (const book of books) {
        const label = book.unreadable
          ? "(unreadable cache)"
          : (book.title ?? "");
        io.stdout(
          `${book.bookId}\t${formatBytes(book.bytes)}\t${book.chapters} chapters\t${label}\n`,
        );
      }
    });

  cache
    .command("clean")
    .description("delete cached books")
    .argument("[books...]", "book ids or URLs")
    .option("--all", "delete the whole cache, including learned speeds")
    .action(
      async (books: string[], options: { all?: boolean }, command: Command) => {
        const cacheDir =
          command.optsWithGlobals<GlobalOptions>().cacheDir ??
          overrides.cacheDir;
        const removed = await cleanCache({
          all: options.all ?? false,
          books,
          cacheDir,
        });
        for (const path of removed) io.stderr(`removed ${path}\n`);
      },
    );

  return program;
}

function createLogger(io: CliIo, options: GlobalOptions): Logger {
  return {
    debug: (message) => {
      if (options.verbose) io.stderr(`${message}\n`);
    },
    info: (message) => {
      if (!options.quiet) io.stderr(`${message}\n`);
    },
    warn: (message) => io.stderr(`warning: ${message}\n`),
  };
}

function parseNonNegativeInteger(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new InvalidArgumentError("expected a whole number of milliseconds");
  }
  return Number(value);
}

function packageVersion(): string {
  const require = createRequire(import.meta.url);
  for (const path of ["../../package.json", "../../../package.json"]) {
    try {
      return (require(path) as { version: string }).version;
    } catch {
      // Try the next layout (source vs. dist).
    }
  }
  return "unknown";
}
