/**
 * Validity Frontmatter 2.0: TypeScript reference implementation.
 *
 * Spec: ../../spec/2.0.md
 * License: MIT. Copy this file into your project; there is nothing to install.
 *
 * Zero dependencies. No Node APIs, no filesystem, no clock reads except the caller's own.
 * Every function here is pure, so this runs unchanged in a browser, in Electron, in an
 * Obsidian plugin (desktop and mobile alike), in a service worker, or under Node.
 *
 * Conformance: version 2.0, Level 3 (bi-temporal evaluator). Levels 1 and 2 are the same code
 * paths with `recordedAt` and `knownAsOf` left unset.
 *
 * Two choices the specification leaves to the implementation, both documented in the README:
 *
 *   1. Millisecond resolution, because a JavaScript Date has no finer one. As section 5.4
 *      requires, a finer fraction never widens a window: a calendar `valid_until` closes at
 *      23:59:59.999, an instant start rounds up and an instant end rounds down.
 *   2. Fan-in among undated claims is broken by sorting on document id, which the spec leaves
 *      to the implementation and requires it to document. See `preferClaim`.
 */

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

/** The seven normative verdicts of specification section 9.1. */
export type Verdict =
  | "ok"
  | "invalid_metadata"
  | "not_yet_known"
  | "ambiguous_supersession"
  | "superseded"
  | "expired"
  | "not_yet_valid";

/** The three declared properties, after parsing. */
export interface ValidityProperties {
  /** Inclusive start of the validity window, or null when undeclared. */
  validFrom: Date | null;
  /** Inclusive end of the validity window, or null when undeclared. */
  validUntil: Date | null;
  /** References exactly as written, before normalisation. May be empty. */
  supersedes: string[];
  /**
   * Non-null when a declared property could not be parsed, or when the declared window is
   * empty. A document carrying this MUST evaluate to `invalid_metadata`, and the string is
   * the human-readable reason. It never empties `supersedes` (specification section 7.4).
   */
  invalid: string | null;
}

/**
 * One document, as the host application sees it.
 *
 * `id` must be unique within the corpus and stable. A root-relative path is the usual choice.
 * It is NOT the resolution key: two documents may share a resolution key, and detecting that
 * is exactly what section 6.4 is for.
 *
 * `recordedAt` is transaction time: the FIRST time this document was recorded in the corpus.
 * Leave it undefined for Level 2. Never take it from frontmatter (specification section 8.2).
 */
export interface ValidityDocument {
  id: string;
  validity: ValidityProperties;
  recordedAt?: Date | null;
}

/** One assertion that some document replaces another. */
export interface Claim {
  /** id of the document that declared `supersedes`. */
  by: string;
  /** Transaction time of the declaring document, or null when unknown. */
  assertedAt: Date | null;
}

export interface SupersessionGraph {
  /** superseded document id -> the documents claiming to replace it. */
  claims: Map<string, Claim[]>;
  /** Document ids that are the target of an ambiguous reference (section 6.4). */
  ambiguous: Set<string>;
  /** References that matched no document. Inert, but worth reporting to the author. */
  dangling: Array<{ from: string; reference: string }>;
  /** Self-references, which are always an authoring mistake (section 6.3). */
  selfClaims: Array<{ from: string; reference: string }>;
  /** document id -> its own window, which decides when it may replace another (section 9.3). */
  windows: Map<string, ValidityWindow>;
}

/** A document's window as read: both bounds, and why it cannot be read, if it cannot. */
export type ValidityWindow = Omit<ValidityProperties, "supersedes">;

export interface EvaluateOptions {
  /** Evaluation instant (valid time). Defaults to the moment of the call. */
  at?: Date;
  /**
   * Knowledge instant (transaction time). Leave unset for Level 2 evaluation.
   * Setting it enables `not_yet_known` and per-step edge filtering.
   */
  knownAsOf?: Date | null;
}

export interface Evaluation {
  verdict: Verdict;
  /** Terminal successor, set only when the verdict is `superseded`. */
  supersededBy: string | null;
  validFrom: Date | null;
  validUntil: Date | null;
  /** Human-readable justification. Stable in meaning, not in wording. */
  reason: string;
}

/* ------------------------------------------------------------------ *
 * Level 1: reading a frontmatter block
 * ------------------------------------------------------------------ */

/**
 * A mapping key: a quoted key, or a bare one, then a colon.
 *
 * A bare key may contain spaces (`date created:` is ordinary frontmatter) and may lead with a
 * digit or a non-ASCII letter. What it may not lead with is any character Markdown uses to
 * open a line: `#` `-` `*` `+` `>` `|` backtick and `[`. None of those is a plausible unquoted
 * key, and excluding them is what stops `**Warning**: text`, `[spec]: https://x` and
 * `> quoted: x` from reading as keys.
 *
 * `-` and `+` are readmitted when the next character is not a space, because a Markdown bullet
 * REQUIRES the space: `-k: x` is a mapping and `- k` is a list item. `*` gets no such reprieve,
 * since `*emphasis*: text` is ordinary Markdown.
 */
const KEY_LINE = /^(?:["'][^"']*["']|(?:[-+](?=\S)|[^\s:#\-*+`[>|])[^:]*)\s*:/;

/** YAML explicit key syntax. Neither `?` nor `:` opens a line in Markdown. */
const EXPLICIT_KEY = /^[?:](\s|$)/;

/** A block sequence item at column 0. Identical in text to a Markdown bullet. */
const SEQUENCE_ITEM = /^-(\s|$)/;

/** The closing bracket of a flow collection written across several lines. */
const FLOW_CLOSER = /^[\]}],?\s*$/;

/** A block sequence item together with its value. */
const SEQUENCE_VALUE = /^-\s+(.*)$/;

/** One `key: value` mapping line, with optional quoting around the key. */
const MAPPING_LINE = /^(?:"([^"]*)"|'([^']*)'|([^:]*?))\s*:\s*(.*)$/;

/**
 * Index of the line closing a real frontmatter block, or null when there is none.
 *
 * `---` opens a frontmatter block AND draws a thematic break. Testing only "line 0 is `---` and
 * some later line is `---`" pairs two rules that happen to sit either side of a section, and
 * everything between them is then silently deleted from the body.
 *
 * A block is recognised only when every line before the closing fence is a plausible member AND
 * at least one of them is a key. That last clause is what keeps two adjacent rules apart. Order
 * carries the weight: `- archive` and `# Notes` are a sequence item and a comment, and also a
 * bullet and a heading, with nothing in the text to tell them apart. A sequence belongs to the
 * key that opened it, so it counts only after one has been seen.
 *
 * Known limit, stated plainly because the rule reads more generously than it is: one key
 * unlocks the rest of the block. A prose section led by a key-shaped line is still paired. The
 * bar for "key shaped" is low, because allowing spaces inside a key means any sentence with a
 * colon in it qualifies. What this reliably protects is a section whose first non-blank line is
 * a heading, a bullet, a blockquote, a link reference definition, a table row, or a sentence
 * with no colon in it.
 */
export function frontmatterSpan(text: string): number | null {
  const lines = text.split("\n");
  if (lines.length === 0) return null;
  // Tolerate a UTF-8 BOM: editors add one, and a BOM that silently disabled frontmatter would
  // mean validity metadata lost with no signal.
  if (lines[0].replace(/^﻿/, "").trim() !== "---") return null;

  let seenKey = false;
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i];
    const stripped = raw.trim();
    if (stripped === "---") return seenKey ? i : null;
    if (stripped === "") continue;
    if (raw !== raw.replace(/^\s+/, "")) continue; // indented: a continuation
    if (KEY_LINE.test(stripped) || EXPLICIT_KEY.test(stripped)) {
      seenKey = true;
      continue;
    }
    if (
      seenKey &&
      (stripped.startsWith("#") || SEQUENCE_ITEM.test(stripped) || FLOW_CLOSER.test(stripped))
    ) {
      continue;
    }
    return null; // an implausible member: this is not a block
  }
  return null; // never closed
}

/** Strip one layer of matching quotes. `supersedes: "v1.md"` is a common YAML habit. */
function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/**
 * Parse the mapping lines of a frontmatter block into key -> values.
 *
 * Scalars and block sequences are both supported, so `supersedes: a` and a `supersedes:` key
 * followed by `- a` / `- b` lines both work. FLOW sequences are deliberately NOT parsed:
 * `supersedes: [name]` is a wikilink-style reference in this vocabulary, not a one-element
 * list, and specification section 6.1 strips those brackets during normalisation.
 */
function parseMapping(lines: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let currentKey: string | null = null;

  const push = (key: string, value: string) => {
    const existing = out.get(key);
    if (existing) existing.push(value);
    else out.set(key, [value]);
  };

  for (const raw of lines) {
    const stripped = raw.trim();
    if (stripped === "" || stripped.startsWith("#")) continue;

    const item = stripped.match(SEQUENCE_VALUE);
    if (item && currentKey !== null) {
      const value = unquote(item[1].trim());
      if (value !== "") push(currentKey, value);
      continue;
    }

    const pair = stripped.match(MAPPING_LINE);
    if (!pair) {
      currentKey = null;
      continue;
    }
    const key = (pair[1] ?? pair[2] ?? pair[3] ?? "").trim();
    const value = unquote(pair[4].trim());
    currentKey = key;
    if (value !== "") push(key, value);
  }
  return out;
}

/**
 * The date part of a bound (specification section 5.4): an extended calendar date whose month
 * and day may drop a leading zero, a basic calendar date, or an ISO week date in extended or
 * basic form. Matched as a prefix; what follows decides whether the value is a day or an instant.
 */
const DATE =
  /^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{4})(\d{2})(\d{2})|(\d{4})-W(\d{2})-(\d)|(\d{4})W(\d{2})(\d))/;

/** A time, extended or basic, with a fraction on the seconds only. */
const TIME =
  String.raw`(?:(\d{2})(?::(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?|(\d{2})(?:(\d{2})(?:(\d{2})(?:[.,](\d+))?)?)?)`;

/** An offset: `Z` or `z`, or a sign and hours, then minutes and seconds, extended or basic. */
const OFFSET = String.raw`(Z|z|[+-]\d{2}(?::\d{2}(?::\d{2})?|\d{2}(?:\d{2})?)?)`;

/** What follows the separator in an instant: the time, then its offset, then nothing. */
const TIME_OFFSET = new RegExp(`^${TIME}${OFFSET}$`);

/**
 * A time with nothing after it. Recognised only to give the refusal its precise reason, since a
 * date-time without an offset is the form section 5.4 most needs writers to fix.
 */
const TIME_ONLY = new RegExp(`^${TIME}$`);

/** The characters section 5.4 accepts between the date and the time. */
const SEPARATORS = new Set(["T", "t", " "]);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 00:00 UTC of a real Gregorian date, in epoch milliseconds, or null when it does not exist. */
function calendarDay(year: number, month: number, day: number): number | null {
  // setUTCFullYear rather than Date.UTC, because Date.UTC maps a two-digit year onto 1900 and
  // a four-digit regex still admits `0026`.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.getTime();
}

/**
 * 00:00 UTC of an ISO 8601 week date, or null when the week or the weekday does not exist.
 *
 * Week 1 is the week holding 4 January, and a week belongs to the year that holds its Thursday,
 * so week 53 exists only in a year whose 53rd Thursday is still in that year.
 */
function weekDay(year: number, week: number, weekday: number): number | null {
  if (week < 1 || weekday < 1 || weekday > 7) return null;
  const jan4 = calendarDay(year, 1, 4);
  if (jan4 === null) return null;
  const mondayOfWeek1 = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY;
  const monday = mondayOfWeek1 + (week - 1) * 7 * DAY;
  if (new Date(monday + 3 * DAY).getUTCFullYear() !== year) return null;
  return monday + (weekday - 1) * DAY;
}

/** 00:00 UTC of the date a `DATE` match names, or null when that date does not exist. */
function dayOf(m: RegExpMatchArray): number | null {
  const n = (i: number) => Number(m[i]);
  if (m[1] !== undefined) return calendarDay(n(1), n(2), n(3));
  if (m[4] !== undefined) return calendarDay(n(4), n(5), n(6));
  if (m[7] !== undefined) return weekDay(n(7), n(8), n(9));
  return weekDay(n(10), n(11), n(12));
}

/** Signed offset in milliseconds, or null when a field is out of range. */
function offsetOf(text: string): number | null {
  if (text === "Z" || text === "z") return 0;
  const digits = text.slice(1).replace(/:/g, "");
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2, 4) || "0");
  const seconds = Number(digits.slice(4, 6) || "0");
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const sign = text[0] === "-" ? -1 : 1;
  return sign * (hours * HOUR + minutes * MINUTE + seconds * 1000);
}

/**
 * Parse one validity bound as a UTC `Date`, by the grammar of specification section 5.4.
 *
 * A date alone is a UTC day: its first millisecond, or with `end` (a `valid_until`) its last.
 * A date, a separator, a time and an offset are exactly that instant whichever bound it is, and
 * `end` only picks the rounding of a fraction finer than a millisecond, so that the window never
 * widens: a start rounds up, an end rounds down.
 *
 * The grammar is forgiving about form: `2026-2-1`, `20261205`, `2026-W49-6`, a space or a lower
 * case `t` for the separator, a time without seconds, a basic time, a comma fraction, `z`, and
 * offsets such as `+0100`, `+01` or `+01:00:30` are all read. It throws on every value that would
 * need a guess, above all a date-time without an offset, which is never read as UTC or in any
 * other zone, and on every value that does not name a real date and time.
 */
export function parseValidityDate(value: string, end = false): Date {
  const text = value.trim();
  const refuse = (why: string): never => {
    throw new Error(`${why}, got ${JSON.stringify(value)}`);
  };

  const d = text.match(DATE);
  if (!d) return refuse("expected a date such as 2026-12-05, or a date-time with its offset");
  const day = dayOf(d);
  const rest = text.slice(d[0].length);

  if (rest === "") {
    if (day === null) return refuse("not a real calendar date");
    return new Date(day + (end ? DAY - 1 : 0));
  }

  if (!SEPARATORS.has(rest[0])) {
    return refuse("expected T, t or a space between the date and the time");
  }
  const t = rest.slice(1).match(TIME_OFFSET);
  if (!t) {
    if (TIME_ONLY.test(rest.slice(1))) {
      return refuse("a date-time needs its offset, such as Z or +01:00");
    }
    return refuse("expected a time such as 00:30:00 followed by an offset such as Z or +01:00");
  }
  if (day === null) return refuse("not a real calendar date");

  const ext = t[1] !== undefined;
  const hour = Number(ext ? t[1] : t[5]);
  const minute = Number((ext ? t[2] : t[6]) ?? "0");
  const second = Number((ext ? t[3] : t[7]) ?? "0");
  const fraction = (ext ? t[4] : t[8]) ?? "";
  const endOfDay = hour === 24 && minute === 0 && second === 0 && !/[1-9]/.test(fraction);
  if ((hour > 23 && !endOfDay) || minute > 59 || second > 59) {
    return refuse("time out of range");
  }

  const offset = offsetOf(t[9]);
  if (offset === null) return refuse("offset out of range");

  const wholeMs = Number(fraction.slice(0, 3).padEnd(3, "0"));
  const finer = /[1-9]/.test(fraction.slice(3));
  const ms = wholeMs + (finer && !end ? 1 : 0);

  const wallClock = day + hour * HOUR + minute * MINUTE + second * 1000 + ms;
  return new Date(wallClock - offset);
}

/** Read `valid_from` and `valid_until` from a parsed mapping. Never throws. */
function readWindow(mapping: Map<string, string[]>): ValidityWindow {
  const unbounded = { validFrom: null, validUntil: null };

  let validFrom: Date | null = null;
  let validUntil: Date | null = null;

  const rawFrom = mapping.get("valid_from")?.[0];
  const rawUntil = mapping.get("valid_until")?.[0];

  try {
    if (rawFrom !== undefined) validFrom = parseValidityDate(rawFrom, false);
  } catch (err) {
    return { ...unbounded, invalid: `bad valid_from: ${(err as Error).message}` };
  }
  try {
    if (rawUntil !== undefined) validUntil = parseValidityDate(rawUntil, true);
  } catch (err) {
    return { ...unbounded, invalid: `bad valid_until: ${(err as Error).message}` };
  }

  if (validFrom !== null && validUntil !== null && validFrom.getTime() > validUntil.getTime()) {
    return {
      validFrom,
      validUntil,
      invalid: "empty validity window: valid_from is after valid_until",
    };
  }

  return { validFrom, validUntil, invalid: null };
}

/**
 * Read the three validity properties out of a document's raw text.
 *
 * A document with no frontmatter block, or a block declaring none of the three keys, is
 * unconstrained. That is the normal case and is never an error.
 *
 * A malformed date, or a window whose start is after its end, sets `invalid`. The caller does
 * not have to check it: `evaluate` reports `invalid_metadata` for any document carrying one.
 *
 * `supersedes` is read whether or not the window can be (specification section 7.4). An
 * unreadable window decides the declaring document's own verdict and nothing else, so the
 * document it replaces is still reported `superseded` rather than served as `ok`.
 */
export function readValidity(text: string): ValidityProperties {
  const span = frontmatterSpan(text);
  if (span === null) {
    return { validFrom: null, validUntil: null, supersedes: [], invalid: null };
  }

  const mapping = parseMapping(text.split("\n").slice(1, span));
  return { ...readWindow(mapping), supersedes: mapping.get("supersedes") ?? [] };
}

/** Convenience: read validity and return the body with the frontmatter block removed. */
export function parseDocument(
  id: string,
  text: string,
  recordedAt?: Date | null,
): { document: ValidityDocument; body: string } {
  const span = frontmatterSpan(text);
  const body = span === null ? text : text.split("\n").slice(span + 1).join("\n");
  return {
    document: { id, validity: readValidity(text), recordedAt: recordedAt ?? null },
    body,
  };
}

/* ------------------------------------------------------------------ *
 * Section 6: reference resolution
 * ------------------------------------------------------------------ */

/**
 * Normalise a reference or a document id to the key both sides are compared on.
 *
 * Forgiving about form, because a reference is written by hand and the failure that actually
 * happens is a well-formed reference in an unexpected style. Strict about ambiguity, which is
 * handled in `buildGraph`, because there the corpus genuinely does not determine an answer.
 *
 *   "[[notes/rate limits v1]]" -> "rate limits v1"
 *   "rate_limits_v1.MD"        -> "rate_limits_v1"
 *   "  archive/old.md  "       -> "old"
 */
export function resolutionKey(reference: string): string {
  let v = reference.trim();
  while (v.length >= 2 && v.startsWith("[") && v.endsWith("]")) {
    v = v.slice(1, -1).trim();
  }
  if (v.toLowerCase().endsWith(".md")) v = v.slice(0, -3);
  const segments = v.split("/");
  return segments[segments.length - 1].trim();
}

/* ------------------------------------------------------------------ *
 * Section 7: the supersession graph
 * ------------------------------------------------------------------ */

/**
 * Build the supersession graph for a corpus.
 *
 * Every document in `documents` contributes its resolution key, whether or not it declares
 * anything, because ambiguity is a property of two documents sharing a key and must be
 * detected against the whole corpus rather than against the declaring subset.
 */
export function buildGraph(documents: readonly ValidityDocument[]): SupersessionGraph {
  const byKey = new Map<string, string[]>();
  for (const doc of documents) {
    const key = resolutionKey(doc.id);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(doc.id);
    else byKey.set(key, [doc.id]);
  }

  const claims = new Map<string, Claim[]>();
  const ambiguous = new Set<string>();
  const dangling: Array<{ from: string; reference: string }> = [];
  const selfClaims: Array<{ from: string; reference: string }> = [];
  const windows = new Map<string, ValidityWindow>();

  for (const doc of documents) {
    const { validFrom, validUntil, invalid } = doc.validity;
    windows.set(doc.id, { validFrom, validUntil, invalid });
    for (const reference of doc.validity.supersedes) {
      const matches = byKey.get(resolutionKey(reference)) ?? [];

      if (matches.length === 0) {
        // Dangling. Inert by section 6.2, but the author should hear about it.
        dangling.push({ from: doc.id, reference });
        continue;
      }
      if (matches.length > 1) {
        // Ambiguous. Do not guess: mark every candidate so the read path fails closed.
        // Dropping the edge silently would leave a possibly superseded document reading as
        // `ok`, which is the exact wrong answer this vocabulary exists to prevent.
        for (const id of matches) ambiguous.add(id);
        continue;
      }
      const target = matches[0];
      if (target === doc.id) {
        selfClaims.push({ from: doc.id, reference });
        continue;
      }
      const claim: Claim = { by: doc.id, assertedAt: doc.recordedAt ?? null };
      const bucket = claims.get(target);
      if (bucket) bucket.push(claim);
      else claims.set(target, [claim]);
    }
  }

  return { claims, ambiguous, dangling, selfClaims, windows };
}

/**
 * Order the claims on one target (section 7.3), the preferred first.
 *
 * The specification requires an implementation that reduces to a single successor to document
 * its rule. This one is: **among eligible claims, the latest asserted is preferred; an undated
 * claim loses to any dated one; ties and all-undated sets are broken by document id ascending,
 * so the result is deterministic.** The chain follows the preferred claim at each step; the
 * others are searched, in this order, only under the window rule (see `terminalSuccessor`).
 *
 * Undated losing to dated is deliberate. An undated claim still APPLIES (section 8.3), it just
 * carries no evidence about recency, so it should not displace a claim that does.
 */
function preferClaim(a: Claim, b: Claim): number {
  const x = a.assertedAt;
  const y = b.assertedAt;
  if (x !== null && y === null) return -1;
  if (x === null && y !== null) return 1;
  if (x !== null && y !== null && x.getTime() !== y.getTime()) return y.getTime() - x.getTime();
  return a.by < b.by ? -1 : a.by > b.by ? 1 : 0;
}

/**
 * The claims on `id` that exist at the knowledge instant, the preferred one first.
 *
 * An edge with no recorded assertion time applies unconditionally. That is the inverse of the
 * rule for a document with no recorded write time, and deliberately so: both fail closed.
 * Ignoring an undated edge would serve a memory the corpus marks as stale, while hiding an
 * undated document would silently empty results for corpora predating the record.
 */
function claimsOn(id: string, graph: SupersessionGraph, knownAsOf: Date | null): string[] {
  const candidates = graph.claims.get(id) ?? [];
  const eligible =
    knownAsOf === null
      ? candidates
      : candidates.filter(
          (c) => c.assertedAt === null || c.assertedAt.getTime() <= knownAsOf.getTime(),
        );
  return [...eligible].sort(preferClaim).map((c) => c.by);
}

/**
 * Whether the window of document `id` holds at `at` (section 9.3). A window that cannot be read,
 * or is empty, holds at every instant, so the edges its document declares still apply
 * (section 7.4). So does the window of a document the graph does not know.
 */
function windowHolds(id: string, graph: SupersessionGraph, at: Date): boolean {
  const window = graph.windows.get(id);
  if (window === undefined || window.invalid !== null) return true;
  const t = at.getTime();
  return (
    (window.validFrom === null || window.validFrom.getTime() <= t) &&
    (window.validUntil === null || t <= window.validUntil.getTime())
  );
}

/**
 * The successor that replaces `id`, or null when none does.
 *
 * With `at`, the successor window rule of section 9.3: a successor replaces `id` only while its
 * own window holds at `at`. The chain of preferred claims is followed through every member,
 * whatever its window, and the DEEPEST member whose window holds is the answer, or for a cycle
 * the first one in walk order. When no member of that chain holds, every other claimant reachable
 * from `id` is searched, breadth first, and the deepest one whose window holds is the answer,
 * preferred claims first among equals. Without `at`, every window holds, which is the 1.0 rule:
 * the chain's terminal successor, or for a cycle the direct successor.
 *
 * The knowledge instant filters edges per STEP rather than the final answer. In a chain
 * a -> b -> c where only the first edge predates it, the answer is `b`. Gating the terminal
 * successor instead would answer `c`, a document that had not yet superseded anything.
 */
export function terminalSuccessor(
  id: string,
  graph: SupersessionGraph,
  knownAsOf: Date | null = null,
  at: Date | null = null,
): string | null {
  const holds = (member: string) => at === null || windowHolds(member, graph, at);

  const chain: string[] = [];
  const seen = new Set<string>([id]);
  let cycle = false;
  for (let current = id; ; ) {
    const next = claimsOn(current, graph, knownAsOf)[0];
    if (next === undefined) break;
    if (seen.has(next)) {
      cycle = true;
      break;
    }
    chain.push(next);
    seen.add(next);
    current = next;
  }

  const order = cycle ? chain : [...chain].reverse();
  const member = order.find(holds);
  if (member !== undefined) return member;

  // No member of the followed chain holds. Another claimant may (fan-in, section 9.3).
  const visited = new Set<string>([id]);
  let frontier = [id];
  let deepest: string | null = null;
  while (frontier.length > 0) {
    const following: string[] = [];
    let found: string | null = null;
    for (const node of frontier) {
      for (const claimant of claimsOn(node, graph, knownAsOf)) {
        if (visited.has(claimant)) continue;
        visited.add(claimant);
        following.push(claimant);
        if (found === null && holds(claimant)) found = claimant;
      }
    }
    if (found !== null) deepest = found;
    frontier = following;
  }
  return deepest;
}

/* ------------------------------------------------------------------ *
 * Section 9: evaluation
 * ------------------------------------------------------------------ */

/**
 * Evaluate one document against the corpus graph. Returns exactly one verdict.
 *
 * Precedence, per specification section 9.2:
 *
 *   invalid_metadata > not_yet_known > ambiguous_supersession > superseded
 *                    > expired | not_yet_valid > ok
 *
 * `not_yet_known` outranks `superseded` because a document that did not exist at the knowledge
 * instant cannot meaningfully have a fate; reporting one would describe what later happened to
 * a document the caller is not allowed to see.
 */
export function evaluate(
  document: ValidityDocument,
  graph: SupersessionGraph,
  options: EvaluateOptions = {},
): Evaluation {
  const at = options.at ?? new Date();
  const knownAsOf = options.knownAsOf ?? null;
  const { validFrom, validUntil, invalid } = document.validity;
  const bounds = { validFrom, validUntil };

  if (invalid !== null) {
    return { verdict: "invalid_metadata", supersededBy: null, ...bounds, reason: invalid };
  }

  if (knownAsOf !== null) {
    const recordedAt = document.recordedAt ?? null;
    // A document with no recorded write time is left visible rather than hidden. Defaulting an
    // unknown write time to "after the instant" would silently empty result sets for corpora
    // whose data predates the record.
    if (recordedAt !== null && recordedAt.getTime() > knownAsOf.getTime()) {
      return {
        verdict: "not_yet_known",
        supersededBy: null,
        ...bounds,
        reason: `not recorded until ${iso(recordedAt)}, after the knowledge instant ${iso(knownAsOf)}`,
      };
    }
  }

  if (graph.ambiguous.has(document.id)) {
    return {
      verdict: "ambiguous_supersession",
      supersededBy: null,
      ...bounds,
      reason:
        "a supersession reference resolves to this document and to at least one other; disambiguate before trusting it",
    };
  }

  const successor = terminalSuccessor(document.id, graph, knownAsOf, at);
  if (successor !== null) {
    return {
      verdict: "superseded",
      supersededBy: successor,
      ...bounds,
      reason: `replaced by ${successor}; consult the successor, not this document`,
    };
  }

  if (validUntil !== null && at.getTime() > validUntil.getTime()) {
    return {
      verdict: "expired",
      supersededBy: null,
      ...bounds,
      reason: `valid until ${iso(validUntil)}, which is before ${iso(at)}`,
    };
  }
  if (validFrom !== null && at.getTime() < validFrom.getTime()) {
    return {
      verdict: "not_yet_valid",
      supersededBy: null,
      ...bounds,
      reason: `not valid until ${iso(validFrom)}, which is after ${iso(at)}`,
    };
  }

  return {
    verdict: "ok",
    supersededBy: null,
    ...bounds,
    reason: "no declared constraint disqualifies this document",
  };
}

/** Evaluate a whole corpus in one pass. Builds the graph once. */
export function evaluateAll(
  documents: readonly ValidityDocument[],
  options: EvaluateOptions = {},
): Map<string, Evaluation> {
  const graph = buildGraph(documents);
  const out = new Map<string, Evaluation>();
  for (const document of documents) {
    out.set(document.id, evaluate(document, graph, options));
  }
  return out;
}

/**
 * Verdicts that mean a document should not be presented as current fact without its verdict
 * attached (specification section 9.4).
 */
export const NOT_CURRENT: ReadonlySet<Verdict> = new Set<Verdict>([
  "invalid_metadata",
  "not_yet_known",
  "ambiguous_supersession",
  "superseded",
  "expired",
  "not_yet_valid",
]);

/** True when the verdict means the document may be used as current fact. */
export function isCurrent(verdict: Verdict): boolean {
  return !NOT_CURRENT.has(verdict);
}

/** A bound or a clock reading in UTC, to the millisecond, since a bound may be an instant. */
function iso(date: Date): string {
  return date.toISOString();
}
