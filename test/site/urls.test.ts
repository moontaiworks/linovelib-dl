import { describe, expect, it } from "vitest";

import { UsageError } from "../../src/errors.ts";
import {
  chapterIdFromUrl,
  pageNumberFromUrl,
  parseBookId,
} from "../../src/site/urls.ts";

describe("parseBookId", () => {
  it.each([
    ["2848", "2848"],
    [" 2848 ", "2848"],
    ["https://tw.linovelib.com/novel/2848.html", "2848"],
    ["https://tw.linovelib.com/novel/2848/catalog", "2848"],
    ["https://tw.linovelib.com/novel/2848/142749_2.html", "2848"],
    ["https://tw.linovelib.com/novel/2848/vol_142747.html", "2848"],
  ])("reads %s", (input, expected) => {
    expect(parseBookId(input)).toBe(expected);
  });

  it.each([
    "abc",
    "https://example.com/novel/1.html",
    "https://tw.linovelib.com/top",
  ])("rejects %s", (input) => {
    expect(() => parseBookId(input)).toThrow(UsageError);
  });
});

describe("chapter URLs", () => {
  it("reads chapter ids and page numbers", () => {
    expect(chapterIdFromUrl("https://tw.linovelib.com/novel/1/23_4.html")).toBe(
      "23",
    );
    expect(
      pageNumberFromUrl("https://tw.linovelib.com/novel/1/23_4.html"),
    ).toBe(4);
    expect(pageNumberFromUrl("https://tw.linovelib.com/novel/1/23.html")).toBe(
      1,
    );
    expect(
      chapterIdFromUrl("https://tw.linovelib.com/novel/1/catalog"),
    ).toBeUndefined();
  });
});
