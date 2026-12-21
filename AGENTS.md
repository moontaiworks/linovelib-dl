# Agent guidelines

## Interface

- Node.js >= 24, ESM, TypeScript sources run directly by Node for scripts and
  compiled with `tsc` for the package. Imports use `.ts` extensions.
- Layers, each with one job; keep them independent:
  - `src/site/`: the only code that knows what tw.linovelib.com pages look
    like. Pure functions from HTML to the types in `src/model.ts`; no network,
    no files.
  - `src/transport/`: the only code that talks to the network. Per-host
    pacing, retries, cooldowns, timeouts.
  - `src/store/`: the cache on disk. Atomic writes, versioned schemas
    (`SCHEMA_VERSION`), validated with zod on read.
  - `src/render/`: output formats. Takes model types, never HTML.
  - `src/pipeline/`: wires the layers into `downloadBook`, `getBookOverview`
    and cache management.
  - `src/cli/`: a thin command-line shell over the pipeline.
- Logs go to stderr through the `Logger` interface; never use `console`.
  With `--json`, stdout holds exactly one JSON document.
- Never fall back to guessed values when the site's format changes: stop with
  a `SiteFormatError` and keep the raw page in the cache's `debug/` folder.
- Never solve or work around human verification pages, logins or paywalls.

## Test data

- Never put novel text from tw.linovelib.com (or any other site) into test
  data, fixtures, test assertions or commit messages — not full chapters and
  not truncated snippets either. This includes book, volume, chapter and
  author names, `<title>`, `<meta>` and `ReadParams` values.
- When a fixture is derived from a real page, keep its HTML structure,
  `ReadParams` ids, paragraph count, empty paragraphs, image positions and
  shuffled order, but replace every piece of novel text with made-up
  placeholder text. `pnpm fixture:anonymize` does this; review its output
  before committing.
- Tests never touch the network. Whole-download tests use the simulated site
  in `test/helpers/fake-site.ts`.

## Validation

Run `pnpm validate` after changes (format, lint, typecheck, tests, build and
an install check of the packed package). Run `pnpm epub:check` after changing
the EPUB output. Do not stage or commit automatically.
