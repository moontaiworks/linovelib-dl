import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FakeSite } from "./helpers/fake-site.ts";

import { main } from "../src/cli/main.ts";
import { VirtualClock } from "./helpers/clock.ts";
import { sampleSite } from "./helpers/sample-book.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "linovelib-dl-cli-"));
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

async function cli(site: FakeSite, ...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const clock = new VirtualClock();
  const code = await main(
    ["--cache-dir", join(dir, "cache"), ...argv],
    { stderr: (text) => err.push(text), stdout: (text) => out.push(text) },
    { fetch: site.fetch, now: clock.nowFn, sleep: clock.sleep },
  );
  return { code, stderr: err.join(""), stdout: out.join("") };
}

describe("cli", () => {
  it("prints only the JSON result on stdout with --json; logs go to stderr", async () => {
    const site = await sampleSite();
    const result = await cli(
      site,
      "download",
      "9001",
      "--out",
      join(dir, "out"),
      "--volumes",
      "2",
      "--json",
    );
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout) as {
      volumes: { volumeId: string }[];
    };
    expect(parsed.volumes.map((volume) => volume.volumeId)).toEqual(["200"]);
    expect(result.stderr).toContain("volume 2/2");
    expect(await readdir(join(dir, "out"))).toHaveLength(1);
  });

  it("shows book info", async () => {
    const site = await sampleSite();
    const result = await cli(
      site,
      "info",
      "https://tw.linovelib.com/novel/9001.html",
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Test Book (9001)");
    expect(result.stdout).toMatch(
      / {2}1 {2}Test Book 1 Volume 100 {2}\(3 chapters\)/,
    );
  });

  it("lists and cleans the cache", async () => {
    const site = await sampleSite();
    await cli(
      site,
      "download",
      "9001",
      "--out",
      join(dir, "out"),
      "--volumes",
      "1",
      "--quiet",
    );
    expect((await cli(site, "cache", "ls")).stdout).toMatch(
      /^9001\t.+\t3 chapters\tTest Book\n$/,
    );
    expect((await cli(site, "cache", "clean", "9001")).code).toBe(0);
    expect((await cli(site, "cache", "ls")).stdout).toBe(
      "The cache is empty.\n",
    );
  });

  it("keeps the commands and options the README documents", async () => {
    const site = await sampleSite();
    const options = async (...command: string[]): Promise<string[]> => {
      const { code, stdout } = await cli(site, ...command, "--help");
      expect(code).toBe(0);
      return [...stdout.matchAll(/^ {2}(?:-\w, )?(--[a-z-]+)/gm)].map(
        (match) => match[1] ?? "",
      );
    };
    expect(await options()).toEqual([
      "--version",
      "--cache-dir",
      "--user-agent",
      "--verbose",
      "--quiet",
      "--help",
    ]);
    expect(await options("info")).toEqual(["--json", "--help"]);
    expect(await options("download")).toEqual([
      "--volumes",
      "--out",
      "--interval",
      "--force",
      "--json",
      "--help",
    ]);
    expect(await options("cache", "ls")).toEqual(["--json", "--help"]);
    expect(await options("cache", "clean")).toEqual(["--all", "--help"]);
    expect(site.requests).toEqual([]);
  });

  it("exits with 2 and a hint on bad input", async () => {
    const site = await sampleSite();
    const result = await cli(
      site,
      "download",
      "https://example.com/novel/1.html",
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(
      "only https://tw.linovelib.com is supported",
    );
    expect((await cli(site, "download", "9001", "--volumes", "9")).code).toBe(
      2,
    );
    expect((await cli(site, "download", "9001", "--interval", "-5")).code).toBe(
      2,
    );
  });

  it("exits with 1 when the site refuses", async () => {
    const site = await sampleSite();
    site.override(
      () => new Response("<title>Just a moment...</title>", { status: 403 }),
    );
    const result = await cli(site, "info", "9001");
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/verification page[\s\S]*hint:/);
  });
});
