import { describe, expect, it } from "vitest";

import { defaultCacheDir } from "../../src/store/paths.ts";

describe("defaultCacheDir", () => {
  it("follows each platform's convention and the override", () => {
    expect(defaultCacheDir({}, "linux", "/home/a")).toBe(
      "/home/a/.cache/linovelib-dl",
    );
    expect(defaultCacheDir({ XDG_CACHE_HOME: "/x" }, "linux", "/home/a")).toBe(
      "/x/linovelib-dl",
    );
    expect(defaultCacheDir({}, "darwin", "/Users/a")).toBe(
      "/Users/a/Library/Caches/linovelib-dl",
    );
    expect(
      defaultCacheDir({ LINOVELIB_DL_CACHE_DIR: "/c" }, "linux", "/home/a"),
    ).toBe("/c");
  });
});
