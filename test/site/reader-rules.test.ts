import { describe, expect, it } from "vitest";

import {
  findReaderScriptUrls,
  foldConstants,
  parseReaderRules,
  ReaderRulesError,
} from "../../src/site/reader-rules.ts";
import { fixture, LIVE_RULES } from "../helpers/fixtures.ts";

describe("parseReaderRules", () => {
  it("reads the live JIEQI_READER_RULES block", async () => {
    expect(
      parseReaderRules(await fixture("reader-rules/reader-rules.js.txt")),
    ).toEqual(LIVE_RULES);
  });

  it("reads a changed seed", async () => {
    const rules = parseReaderRules(
      await fixture("reader-rules/reader-rules-seed-changed.js.txt"),
    );
    expect(rules).toEqual({
      ...LIVE_RULES,
      seedMultiplier: 368,
      seedOffset: 51,
    });
  });

  it("fails when the rules block is missing", () => {
    expect(() => parseReaderRules("function zation(){}")).toThrow(
      ReaderRulesError,
    );
    expect(() => parseReaderRules("function zation(){}")).toThrow(
      /JIEQI_READER_RULES_BEGIN block not found/,
    );
  });

  it("fails when the seed formula has an unexpected shape", async () => {
    const script = (await fixture("reader-rules/reader-rules.js.txt")).replace(
      /Number\((_0x\w+)\)\*/,
      "Math.abs($1)*",
    );
    expect(() => parseReaderRules(script)).toThrow(/seed formula .* not found/);
  });
});

describe("foldConstants", () => {
  it("folds obfuscated integer arithmetic without evaluating code", () => {
    expect(foldConstants("var a=0x1a*-0x3+0x2f;")).toBe("var a=-31;");
    expect(foldConstants("f(0x10)")).toBe("f(16)");
  });
});

describe("findReaderScriptUrls", () => {
  it("lists same-site scripts, last first", async () => {
    const html = await fixture("chapter/2848-142749.html");
    const urls = findReaderScriptUrls(
      html,
      "https://tw.linovelib.com/novel/2848/142749.html",
    );
    expect(urls[0]).toBe(
      "https://tw.linovelib.com/themes/zhmb/js/ekx58hr4e3.js",
    );
    expect(urls).toContain(
      "https://tw.linovelib.com/scripts/darkmode.js?v711a1",
    );
    expect(
      urls.every((url) => url.startsWith("https://tw.linovelib.com/")),
    ).toBe(true);
  });
});
