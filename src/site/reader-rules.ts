import * as cheerio from "cheerio";

import { SiteFormatError } from "../errors.ts";

/**
 * Paragraph shuffle rules published by the site's reader script inside its
 * `JIEQI_READER_RULES_BEGIN` ... `JIEQI_READER_RULES_END` block.
 *
 * The first `fixedParagraphCount` paragraphs stay in place; the remaining ones
 * are shuffled by a Fisher-Yates pass driven by the LCG
 * `state = (state * lcgMultiplier + lcgIncrement) % lcgModulus`, seeded with
 * `chapterId * seedMultiplier + seedOffset`.
 */
export interface ReaderRules {
  fixedParagraphCount: number;
  lcgIncrement: number;
  lcgModulus: number;
  lcgMultiplier: number;
  seedMultiplier: number;
  seedOffset: number;
}

export const READER_RULES_MARKER = "JIEQI_READER_RULES_BEGIN";
const RULES_END = "JIEQI_READER_RULES_END";

/** The reader script does not contain rules in the expected shape. */
export class ReaderRulesError extends SiteFormatError {
  constructor(message: string) {
    super(`could not read the paragraph order rules: ${message}`, {
      hint: "The site changed its reader script; the downloader needs an update.",
    });
  }
}

/**
 * Reads the shuffle rules from the reader script source. There is deliberately
 * no fallback to built-in constants, so a site-side change stops the download
 * instead of producing scrambled text.
 */
export function parseReaderRules(script: string): ReaderRules {
  const begin = script.indexOf(READER_RULES_MARKER);
  if (begin < 0) {
    throw new ReaderRulesError(`${READER_RULES_MARKER} block not found`);
  }

  const end = script.indexOf(RULES_END, begin);
  const source = foldConstants(script.slice(begin, end < 0 ? undefined : end));
  const id = "[A-Za-z_$][\\w$]*";
  const num = "(-?\\d+)";

  const seed = uniqueMatch(
    source,
    new RegExp(`Number\\(${id}\\)\\*${num}([+-]\\d+)`, "g"),
    "seed formula (Number(chapterId) * a + b)",
  );
  const lcg = uniqueMatch(
    source,
    new RegExp(`\\(${id}\\*${num}([+-]\\d+)\\)%${num}`, "g"),
    "LCG step ((state * a + c) % m)",
  );
  const fixedName = uniqueMatch(
    source,
    new RegExp(`if\\(${id}>(${id})\\)\\{var ${id}=\\[\\]`, "g"),
    "fixed paragraph count check",
  );
  const fixedCount = uniqueMatch(
    source,
    new RegExp(`var ${escapeRegExp(group(fixedName, 1))}=${num}[;,]`, "g"),
    "fixed paragraph count value",
  );

  const rules: ReaderRules = {
    fixedParagraphCount: Number(group(fixedCount, 1)),
    lcgIncrement: Number(group(lcg, 2)),
    lcgModulus: Number(group(lcg, 3)),
    lcgMultiplier: Number(group(lcg, 1)),
    seedMultiplier: Number(group(seed, 1)),
    seedOffset: Number(group(seed, 2)),
  };

  for (const [key, value] of Object.entries(rules)) {
    if (!Number.isSafeInteger(value)) {
      throw new ReaderRulesError(`${key} is not an integer`);
    }
  }
  if (rules.fixedParagraphCount < 0 || rules.lcgModulus <= 0) {
    throw new ReaderRulesError("rule values are out of range");
  }

  return rules;
}

/**
 * Returns the reader script candidates referenced by a chapter page, most
 * likely first: same-site `<script src>` tags in reverse document order (the
 * reader script is loaded at the end of the body).
 */
export function findReaderScriptUrls(html: string, pageUrl: string): string[] {
  const $ = cheerio.load(html);
  const pageHost = new URL(pageUrl).host;
  const urls: string[] = [];

  for (const element of $("script[src]").toArray()) {
    const src = $(element).attr("src")?.trim();
    if (!src) continue;

    const url = new URL(src, pageUrl).href;
    if (new URL(url).host === pageHost && !urls.includes(url)) {
      urls.push(url);
    }
  }

  return urls.reverse();
}

/**
 * Folds the integer arithmetic an obfuscator emits (`0x1a*-0x3+0x2f`) into
 * decimal literals without evaluating any script code.
 */
export function foldConstants(source: string): string {
  let result = source.replace(/\b0x[0-9a-f]+\b/gi, (hex) =>
    String(Number.parseInt(hex, 16)),
  );
  const expression = "-?\\d+(?:[+\\-*]-?\\d+)*";
  const parenthesized = new RegExp(`(^|[^\\w$)\\]])\\((${expression})\\)`, "g");
  const bare = new RegExp(
    `([=(,:]|return )(-?\\d+(?:[+\\-*]-?\\d+)+)(?=[;,)\\]}])`,
    "g",
  );

  for (let previous = ""; previous !== result;) {
    previous = result;
    result = result
      .replace(
        bare,
        (_match, lead: string, expr: string) => `${lead}${evaluate(expr)}`,
      )
      .replace(
        parenthesized,
        (_match, lead: string, expr: string) => `${lead}${evaluate(expr)}`,
      )
      .replace(/\+-(\d)/g, "-$1")
      .replace(/--(\d)/g, "+$1");
  }

  return result;
}

function evaluate(expression: string): string {
  const tokens = expression.match(/-?\d+|[+\-*]/g) ?? [];
  const terms: number[] = [];
  let sign = 1;
  let product: null | number = null;
  let expectOperand = true;

  for (const token of tokens) {
    if (expectOperand) {
      const value = Number(token);
      product = product === null ? value : product * value;
      expectOperand = false;
    } else if (token === "*") {
      expectOperand = true;
    } else {
      terms.push(sign * (product ?? 0));
      sign = token === "-" ? -1 : 1;
      product = null;
      expectOperand = true;
    }
  }
  terms.push(sign * (product ?? 0));

  return String(terms.reduce((sum, term) => sum + term, 0));
}

function uniqueMatch(
  source: string,
  pattern: RegExp,
  label: string,
): RegExpExecArray {
  const matches = [...source.matchAll(pattern)];
  const distinct = new Set(matches.map((match) => match.slice(1).join(",")));
  const first = matches[0];

  if (!first) {
    throw new ReaderRulesError(`${label} not found`);
  }
  if (distinct.size > 1) {
    throw new ReaderRulesError(`${label} is ambiguous`);
  }

  return first;
}

function group(match: RegExpExecArray, index: number): string {
  const value = match[index];
  if (value === undefined) {
    throw new ReaderRulesError(`missing capture ${index}`);
  }
  return value;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
