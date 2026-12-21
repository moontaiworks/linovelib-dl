import * as cheerio from "cheerio";
import { absolutizeUrl } from "./html.js";
import { FetchHtml } from "./types.js";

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
  seedMultiplier: number;
  seedOffset: number;
  lcgMultiplier: number;
  lcgIncrement: number;
  lcgModulus: number;
}

export type LoadReaderRules = (html: string, pageUrl: string) => Promise<ReaderRules>;

const RULES_BEGIN = "JIEQI_READER_RULES_BEGIN";
const RULES_END = "JIEQI_READER_RULES_END";

export class ReaderRulesError extends Error {
  constructor(message: string) {
    super(`could not read the paragraph order restore rules: ${message}`);
    this.name = "ReaderRulesError";
  }
}

/**
 * Reads the shuffle rules from the reader script source. Throws
 * {@link ReaderRulesError} when the rules block is missing or does not have the
 * expected shape; there is deliberately no fallback to built-in constants, so a
 * site-side change stops the download instead of producing scrambled text.
 */
export function parseReaderRules(script: string): ReaderRules {
  const begin = script.indexOf(RULES_BEGIN);
  if (begin < 0) {
    throw new ReaderRulesError(`${RULES_BEGIN} block not found`);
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
    new RegExp(`var ${escapeRegExp(fixedName[1]!)}=${num}[;,]`, "g"),
    "fixed paragraph count value",
  );

  const rules: ReaderRules = {
    fixedParagraphCount: Number(fixedCount[1]),
    seedMultiplier: Number(seed[1]),
    seedOffset: Number(seed[2]),
    lcgMultiplier: Number(lcg[1]),
    lcgIncrement: Number(lcg[2]),
    lcgModulus: Number(lcg[3]),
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

    const url = absolutizeUrl(src, pageUrl);
    if (new URL(url).host === pageHost && !urls.includes(url)) {
      urls.push(url);
    }
  }

  return urls.reverse();
}

/**
 * Creates a loader that finds the reader script referenced by a chapter page,
 * fetches it and parses its rules. Each script URL is fetched at most once per
 * loader, so one loader shared by a whole run downloads the reader script once.
 */
export function createReaderRulesLoader(fetchText: FetchHtml): LoadReaderRules {
  const scripts = new Map<string, Promise<string>>();
  const rulesByUrl = new Map<string, ReaderRules>();

  const fetchScript = (url: string): Promise<string> => {
    let script = scripts.get(url);
    if (!script) {
      script = fetchText(url);
      scripts.set(url, script);
    }
    return script;
  };

  return async (html, pageUrl) => {
    const candidates = findReaderScriptUrls(html, pageUrl);

    for (const url of candidates) {
      const cached = rulesByUrl.get(url);
      if (cached) return cached;
    }

    const fetchErrors: string[] = [];

    for (const url of candidates) {
      let script: string;
      try {
        script = await fetchScript(url);
      } catch (error) {
        fetchErrors.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }

      if (typeof script !== "string" || !script.includes(RULES_BEGIN)) {
        continue;
      }

      let rules: ReaderRules;
      try {
        rules = parseReaderRules(script);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new ReaderRulesError(`${url}: ${reason.replace(/^could not read the paragraph order restore rules: /, "")}`);
      }

      rulesByUrl.set(url, rules);
      return rules;
    }

    throw new ReaderRulesError(
      `no reader script with ${RULES_BEGIN} referenced by ${pageUrl}` +
        (candidates.length ? ` (checked ${candidates.join(", ")})` : "") +
        (fetchErrors.length ? `; fetch errors: ${fetchErrors.join("; ")}` : ""),
    );
  };
}

function uniqueMatch(source: string, pattern: RegExp, label: string): RegExpExecArray {
  const matches = [...source.matchAll(pattern)];
  const distinct = new Set(matches.map((match) => match.slice(1).join(",")));

  if (matches.length === 0) {
    throw new ReaderRulesError(`${label} not found`);
  }
  if (distinct.size > 1) {
    throw new ReaderRulesError(`${label} is ambiguous`);
  }

  return matches[0] as RegExpExecArray;
}

/**
 * Folds the integer arithmetic an obfuscator emits (`0x1a*-0x3+0x2f`) into
 * decimal literals without evaluating any script code.
 */
export function foldConstants(source: string): string {
  let result = source.replace(/\b0x[0-9a-f]+\b/gi, (hex) => String(Number.parseInt(hex, 16)));
  const expression = "-?\\d+(?:[+\\-*]-?\\d+)*";
  const parenthesized = new RegExp(`(^|[^\\w$)\\]])\\((${expression})\\)`, "g");
  const bare = new RegExp(`([=(,:]|return )(-?\\d+(?:[+\\-*]-?\\d+)+)(?=[;,)\\]}])`, "g");

  for (let previous = ""; previous !== result; ) {
    previous = result;
    result = result
      .replace(bare, (_match, lead: string, expr: string) => `${lead}${evaluate(expr)}`)
      .replace(parenthesized, (_match, lead: string, expr: string) => `${lead}${evaluate(expr)}`)
      .replace(/\+-(\d)/g, "-$1")
      .replace(/--(\d)/g, "+$1");
  }

  return result;
}

function evaluate(expression: string): string {
  const tokens = expression.match(/-?\d+|[+\-*]/g) ?? [];
  const terms: number[] = [];
  let sign = 1;
  let product: number | null = null;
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
