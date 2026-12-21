# Agent guidelines

## Test data

- Never put novel text from tw.linovelib.com (or any other site) into test data, fixtures, test assertions or commit messages — not full chapters and not truncated snippets either. This includes book, volume, chapter and author names, `<title>`, `<meta>` and `ReadParams` values.
- When a fixture is derived from a real page, keep its HTML structure, `ReadParams` ids, paragraph count, empty paragraphs, image positions and shuffled order, but replace every piece of novel text with made-up placeholder text (e.g. `Paragraph 001`, numbered by position, or `測試書名 1 測試卷名`).
