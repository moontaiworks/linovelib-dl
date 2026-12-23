# Contributing

Install the pinned dependencies and run the complete validation suite before
submitting changes:

```sh
pnpm install
pnpm validate
```

`pnpm install` also installs a `commit-msg` hook that checks commit messages
with commitlint. Do not bypass it with `--no-verify`.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/). Body and
footer lines stay within 100 characters. CI checks every commit of a pull
request and every pushed commit.

## Tests

- `pnpm test` runs the offline test suite with vitest. Nothing in it reaches
  the network.
- Parser tests use anonymized captures of real pages under `test/fixtures/`.
  To add one, save the page from the site and convert it:

  ```sh
  pnpm fixture:anonymize chapter saved.html test/fixtures/chapter/<book>-<chapter>.html
  ```

  The types are `chapter`, `catalog`, `volume` and `info`. Read the output
  before committing it: no book, volume, chapter or author names, and no novel
  text, may remain (see AGENTS.md).

- Whole-download behaviour (resuming, throttling, serial updates, missing
  images) is tested against the simulated site in
  `test/helpers/fake-site.ts`.

## EPUB validation

`pnpm epub:check` builds sample EPUB files from the simulated site and runs
[W3C EPUBCheck](https://github.com/w3c/epubcheck) on them, failing on any
error or warning. It needs Java and EPUBCheck: unpack the official release
into `.epubcheck/` or set `EPUBCHECK_JAR`. CI does this on every run.

## Live checks

CI never talks to the site. On a machine that can reach it:

```sh
pnpm live:check <book> [volumes]
node scripts/measure-pacing.ts <book> 3000 100 --min 402
node scripts/measure-pacing.ts <book> 3000 100 --min 402 --host image --cache-dir <dir>
```

`live:check` downloads into a temporary, empty cache with the default pacing and
validates the result. It fails at the first throttled response. Its JSON output
shows how many requests each host got and how far apart they were.

`measure-pacing.ts` finds how fast the text host or the image host can be asked
before it starts limiting requests; its result sets the defaults in
`src/transport/policies.ts`. The commands above go from 3000 ms down to 402 ms
in 10 steps of 100 requests: at most 1,000 requests (and one for the catalog) in
about 23 minutes. The run stops at the first truncated or verification page and
prints what it measured so far as JSON on stdout; to go on later, pass the
interval it stopped at instead of 3000. With `--cache-dir` it keeps and reuses
the catalog, and reuses the image list of an earlier download, which the image
host needs. Run it last: once the site limits a machine it can take hours to
recover.

Both scripts can go through a SOCKS5 proxy with Node.js 26:

```sh
NODE_USE_ENV_PROXY=1 HTTPS_PROXY=socks5://127.0.0.1:1080 pnpm live:check <book>
```

Requests fail when the proxy is down; they never go out directly.

The `Live site check` workflow runs the same check on GitHub by hand.

## Releases

Merges to `main` release automatically after CI passes. release-it reads the
Conventional Commits since the last tag: `feat` increments the minor version;
`fix`, `perf`, `refactor` and `revert` the patch version; a breaking change
the major version. Documentation, test, CI, build, style and chore commits do
not release by themselves.

The release job updates `package.json` and `CHANGELOG.md`, creates the release
commit and the `vX.Y.Z` tag, publishes the GitHub Release and publishes the
package to npm with trusted publishing (OIDC, with provenance; no npm token is
stored). Do not edit versions, changelog entries or tags by hand. If npm
publishing fails after the tag was created, run the `CI and release` workflow
by hand with that tag as `republish_tag`.

From a clean `main` checkout with its upstream configured, preview the next
release without changing anything:

```sh
pnpm release:dry-run
```
