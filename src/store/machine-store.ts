import { createHash } from "node:crypto";
import { join } from "node:path";

import type { ReaderRules } from "../site/reader-rules.ts";
import type { HostPacerState } from "../transport/host-pacer.ts";
import type { MachineState } from "./schema.ts";

import { StoreError } from "../errors.ts";
import { readJson, writeJsonAtomic } from "./files.ts";
import { machineStateSchema, SCHEMA_VERSION } from "./schema.ts";

/**
 * State that belongs to this machine rather than to a book: the request
 * intervals learned for each host and the parsed reader rules.
 */
export class MachineStore {
  private readonly path: string;
  private state: MachineState;

  private constructor(path: string, state: MachineState) {
    this.path = path;
    this.state = state;
  }

  static async open(cacheDir: string): Promise<MachineStore> {
    const path = join(cacheDir, "machine.json");
    const raw = await readJson(path);
    if (raw === undefined) {
      return new MachineStore(path, {
        pacing: {},
        readerRules: {},
        schemaVersion: SCHEMA_VERSION,
      });
    }

    const parsed = machineStateSchema.safeParse(raw);
    if (!parsed.success) {
      throw new StoreError(`the cache file ${path} has an unknown format`, {
        hint: "Delete it (it only holds learned speeds and can be rebuilt) or run `linovelib-dl cache clean --all`.",
      });
    }
    return new MachineStore(path, parsed.data);
  }

  learnedIntervals(): Record<string, number> {
    return Object.fromEntries(
      Object.entries(this.state.pacing).map(([host, value]) => [
        host,
        value.safeIntervalMs,
      ]),
    );
  }

  /** Returns rules parsed earlier from a reader script with exactly this content. */
  readerRules(script: string): ReaderRules | undefined {
    return this.state.readerRules[sha256(script)]?.rules;
  }

  async rememberPacing(states: Record<string, HostPacerState>): Promise<void> {
    const updatedAt = new Date().toISOString();
    for (const [host, state] of Object.entries(states)) {
      if (state.safeIntervalMs !== undefined) {
        this.state.pacing[host] = {
          safeIntervalMs: state.safeIntervalMs,
          updatedAt,
        };
      }
    }
    await this.save();
  }

  async rememberReaderRules(
    url: string,
    script: string,
    rules: ReaderRules,
  ): Promise<void> {
    this.state.readerRules[sha256(script)] = { rules, url };
    await this.save();
  }

  private async save(): Promise<void> {
    await writeJsonAtomic(this.path, this.state);
  }
}

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}
