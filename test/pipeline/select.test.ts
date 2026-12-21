import { describe, expect, it } from "vitest";

import { UsageError } from "../../src/errors.ts";
import { parseVolumeSelection } from "../../src/pipeline/select.ts";

describe("parseVolumeSelection", () => {
  it.each([
    [undefined, [1, 2, 3, 4, 5]],
    ["1-3,5", [1, 2, 3, 5]],
    ["4-", [4, 5]],
    ["-2", [1, 2]],
    ["2, 2,1", [1, 2]],
  ])("reads %s", (input, expected) => {
    expect(parseVolumeSelection(input, 5)).toEqual(expected);
  });

  it.each(["0", "6", "3-2", "a", "1,,2", "-"])("rejects %s", (input) => {
    expect(() => parseVolumeSelection(input, 5)).toThrow(UsageError);
  });
});
