/**
 * Installs the packed package into a temporary project, as users get it, and
 * checks that the public entry point exports the documented API and that the
 * `linovelib-dl` bin starts through the symlink npm creates.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const dir = await mkdtemp(join(tmpdir(), "linovelib-dl-package-"));

try {
  const { stdout: packed } = await run(
    "npm",
    ["pack", "--ignore-scripts", "--json", "--pack-destination", dir],
    {
      cwd: root,
    },
  );
  const [{ filename }] = JSON.parse(packed) as [{ filename: string }];
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  await run(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      join(dir, filename),
    ],
    { cwd: dir },
  );

  const bin = join(dir, "node_modules", ".bin", "linovelib-dl");
  const { stdout: help } = await run(bin, ["--help"]);
  if (!help.includes("Usage: linovelib-dl"))
    throw new Error(`unexpected --help output:\n${help}`);
  const { stdout: version } = await run(bin, ["--version"]);

  await writeFile(
    join(dir, "check.mjs"),
    `import * as api from "@moontaiworks/linovelib-dl";
for (const name of ["downloadBook", "getBookOverview", "listCachedBooks", "cleanCache", "parseChapterPage", "buildVolumeEpub"]) {
  if (typeof api[name] !== "function") throw new Error("missing export: " + name);
}`,
  );
  await run("node", [join(dir, "check.mjs")], { cwd: dir });

  process.stdout.write(
    `package ok: ${filename}, bin reports ${version.trim()}\n`,
  );
} finally {
  await rm(dir, { force: true, recursive: true });
}
