import { describe, expect, it } from "vitest";

import { parseBookInfo } from "../../src/site/book-info.ts";
import { bookInfoHtml } from "../helpers/fake-site.ts";

describe("parseBookInfo", () => {
  it("reads Open Graph metadata and the visible description and tags", () => {
    const info = parseBookInfo(
      bookInfoHtml("42"),
      "https://tw.linovelib.com/novel/42.html",
      "42",
    );
    expect(info).toEqual({
      author: "Test Author",
      bookId: "42",
      coverUrl: "https://img3.readpai.com/cover/42.jpg",
      description: "Line one.\nLine two.",
      status: "ongoing",
      tags: ["Tag A", "Tag B"],
      title: "Test Book",
      url: "https://tw.linovelib.com/novel/42.html",
    });
  });

  it("returns only what it finds", () => {
    expect(
      parseBookInfo(
        "<html></html>",
        "https://tw.linovelib.com/novel/1.html",
        "1",
      ),
    ).toEqual({
      bookId: "1",
      tags: [],
      url: "https://tw.linovelib.com/novel/1.html",
    });
  });
});
