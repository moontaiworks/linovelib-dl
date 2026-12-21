# linovelib-dl

Download novels from [tw.linovelib.com](https://tw.linovelib.com) as EPUB
files, one per volume.

> **For personal use only.** The novels are copyrighted by their authors and
> publishers. Use this tool to keep a private copy of what you can already read
> on the site, and do not share the files it produces. It does not unlock
> paid, VIP or login-only content, and it stops when the site asks for human
> verification.

## Features

- One EPUB 3 file per volume, with cover, title page, author, description,
  tags, table of contents (EPUB 3 navigation and an EPUB 2 NCX) and
  illustrations. Files pass W3C EPUBCheck.
- Paragraph order restored exactly as the site's reader shows it.
- A local cache of every page and image: an interrupted download continues
  where it stopped, and running it again on a series that is still being
  published fetches only the new chapters and rebuilds only the volumes that
  changed.
- As fast as the site allows: chapter text and illustrations come from
  different hosts and are fetched in parallel; the request rate adapts to what
  each host accepts, backs off when the site starts limiting requests, and the
  safe speed found is remembered on your machine.
- Usable as a command or as a library.

## Requirements

Node.js 24 or newer.

## Command line

```sh
npx @moontaiworks/linovelib-dl info 2848
npx @moontaiworks/linovelib-dl download 2848 --volumes 1-3 --out books
```

A book can be given by its id or by any of its URLs, such as
`https://tw.linovelib.com/novel/2848.html`.

| Command                 | What it does                                                   |
| ----------------------- | -------------------------------------------------------------- |
| `info <book>`           | Shows the book's details and numbered volumes.                 |
| `download <book>`       | Downloads volumes and writes the EPUB files.                   |
| `cache ls`              | Lists cached books and their size.                             |
| `cache clean <book...>` | Deletes the cache of the given books (`--all` for everything). |

Options of `download`:

| Option                 | Default  | Meaning                                                              |
| ---------------------- | -------- | -------------------------------------------------------------------- |
| `-v, --volumes <list>` | all      | Volume positions from `info`, e.g. `1-3,5` or `4-`.                  |
| `-o, --out <dir>`      | `.`      | Where the EPUB files go.                                             |
| `--interval <ms>`      | adaptive | Fixed wait between requests to a host instead of adapting the speed. |
| `--force`              |          | Rebuild EPUB files even when nothing changed.                        |
| `--json`               |          | Print the result as JSON on stdout.                                  |

Global options: `--cache-dir <dir>`, `--user-agent <ua>`, `--verbose`,
`--quiet`.

Files are named `<position> <volume title> <book id>-<volume id>.epub`, for
example `001 Some Title 1 2848-142747.epub`.

Progress and warnings go to stderr; with `--json`, stdout holds only the
result. Exit codes: `0` success, `1` the download failed (run it again to
continue), `2` invalid input.

### Cache

The cache lives in the platform's cache directory
(`~/.cache/linovelib-dl` on Linux, `~/Library/Caches/linovelib-dl` on macOS,
`%LOCALAPPDATA%\linovelib-dl\Cache` on Windows), or in
`LINOVELIB_DL_CACHE_DIR` / `--cache-dir` when set.

### When the site limits requests

When requests come too fast, the site answers with shortened chapter pages.
The downloader recognises them, pauses the host (30 seconds at first, longer
if it keeps happening), slows down and continues. If the site keeps limiting
requests for an hour, the run stops; everything fetched so far is kept, so run
the same command again later.

## Library

```ts
import { downloadBook, getBookOverview } from "@moontaiworks/linovelib-dl";

const overview = await getBookOverview({ book: "2848" });
const result = await downloadBook({
  book: "2848",
  volumes: "1",
  outDir: "books",
});
```

The parsers (`parseCatalog`, `parseChapterPage`, `parseReaderRules`, ...) and
the EPUB builder (`buildVolumeEpub`) are exported for use on pages you fetch
yourself.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
