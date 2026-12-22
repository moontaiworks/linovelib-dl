import { describe, expect, it } from "vitest";

import { parseBookInfo } from "../../src/site/book-info.ts";
import { bookInfoHtml } from "../helpers/fake-site.ts";
import { fixture } from "../helpers/fixtures.ts";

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

  it("reads every field of a real page", async () => {
    const url = "https://tw.linovelib.com/novel/2848.html";
    const html = await fixture("info/2848.html");
    // The other names listed under the description are not part of it, and the
    // tags come from the category and the tag list.
    expect(parseBookInfo(html, url, "2848")).toEqual({
      author: "Meta 006",
      bookId: "2848",
      coverUrl: "https://tw.linovelib.com/files/article/image/2/2848/2848s.jpg",
      description: "Text 029\nText 030\nText 031",
      status: "completed",
      tags: [
        "Meta 005",
        "Text 018",
        "Text 019",
        "Text 020",
        "Text 021",
        "Text 022",
        "Text 023",
        "Text 024",
      ],
      title: "Meta 007",
      url,
    });
  });

  it("falls back to the visible title, author and cover without the meta tags", async () => {
    const html = (await fixture("info/2848.html")).replace(
      /<meta property=[^>]*>/g,
      "",
    );
    const info = parseBookInfo(
      html,
      "https://tw.linovelib.com/novel/2848.html",
      "2848",
    );
    expect(info).toMatchObject({ author: "Text 010", title: "Text 009" });
    expect(info.coverUrl).toMatch(/2848s\.jpg/);
    expect(info.status).toBeUndefined();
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
