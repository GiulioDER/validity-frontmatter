/**
 * Red proof for the version 2.0 tests: each one is shown to fail for the defect it guards.
 *
 * For every entry below, this copies validity.ts and validity.test.ts into a temporary folder,
 * applies one plausible mutation to validity.ts (one or more edits, each of which must match
 * exactly once), runs only the named test, and requires that test to fail on an assertion
 * (ERR_ASSERTION). A syntax error, a missing test, a thrown error or a pass is a failed proof.
 * It first runs the whole suite against the unmutated file and requires it to pass.
 *
 * Run:  node --experimental-strip-types red-proof.ts
 *
 * Development tooling only: it uses Node's fs and child_process, so it is not part of the
 * zero-dependency library and is not in package.json's `files`.
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface Mutation {
  test: string;
  symbol: string;
  defect: string;
  edits: Array<[find: string, replace: string]>;
  /** Further tests the same mutation must turn red: rows of the same rule. */
  also?: string[];
}

const RETURN_INSTANT = "return new Date(wallClock - offset);";
const NAIVE_REFUSAL = 'return refuse("a date-time needs its offset, such as Z or +01:00");';
const EXT_SECONDS = String.raw`(?::(\d{2})(?:[.,](\d+))?)?)?|`;
const DATE_EXT = String.raw`(\d{4})-(\d{1,2})-(\d{1,2})`;
const WEEK_EXT = String.raw`(\d{4})-W(\d{2})-(\d)`;
const OFFSET_TAIL = String.raw`(?::\d{2}(?::\d{2})?|\d{2}(?:\d{2})?)?)`;
const SEPARATORS = 'new Set(["T", "t", " "])';
const END_OF_DAY = "hour === 24 && minute === 0 && second === 0 && !/[1-9]/.test(fraction)";

const here = dirname(fileURLToPath(import.meta.url));
const spec = join(here, "..", "..", "spec", "2.0.md");

/** Bound value vector ids by value, read from section 11.4 so a renumbering cannot strand a proof. */
const BOUND_IDS = new Map<string, string>();
const boundSection = readFileSync(spec, "utf8").split("### 11.4 Bound value vectors")[1]?.split(/^##/m)[0] ?? "";
for (const line of boundSection.split("\n")) {
  const row = line.match(/^\| (B\d+) \| `([^`]*)` \| (from|until) \|/);
  if (row) BOUND_IDS.set(`${row[2]} as ${row[3]}`, row[1]);
}

const b = (value: string, bound: "from" | "until" = "from") =>
  `vector ${BOUND_IDS.get(`${value} as ${bound}`) ?? "B?"}: ${value} as ${bound}`;

const KEEP_SUPERSEDES = 'return { ...readWindow(mapping), supersedes: mapping.get("supersedes") ?? [] };';

const DROP_SUPERSEDES_IF_INVALID =
  'const window = readWindow(mapping); return { ...window, supersedes: window.invalid === null ? mapping.get("supersedes") ?? [] : [] };';

const MUTATIONS: Mutation[] = [
  /* Section 11.2 vectors */
  {
    test: "vector 12: an offset ahead of UTC is that instant, not its local day",
    also: [b("2026-12-05T00:30:00+01:00")],
    symbol: "parseValidityDate",
    defect: "the offset is dropped and the wall clock read as UTC",
    edits: [[RETURN_INSTANT, "return new Date(wallClock);"]],
  },
  {
    test: "vector 13: an instant start is not cut to the UTC day either",
    symbol: "parseValidityDate",
    defect: "an instant is cut to its UTC calendar day",
    edits: [
      [RETURN_INSTANT, "return new Date(Math.floor((wallClock - offset) / DAY) * DAY + (end ? DAY - 1 : 0));"],
    ],
  },
  {
    test: "vector 14: an offset behind UTC is subtracted with its sign",
    symbol: "offsetOf",
    defect: "the sign of the offset is inverted",
    edits: [['const sign = text[0] === "-" ? -1 : 1;', 'const sign = text[0] === "-" ? 1 : -1;']],
  },
  {
    test: "vector 15: Z is UTC, and an instant start is inclusive",
    symbol: "OFFSET",
    defect: "Z is not accepted as an offset",
    edits: [["(Z|z|[+-]", "([+-]"]],
  },
  {
    test: "vector 16: a date-time without an offset is invalid metadata",
    symbol: "parseValidityDate",
    defect: "a date-time without an offset is read as UTC",
    edits: [[NAIVE_REFUSAL, "return parseValidityDate(`${text}Z`, end);"]],
  },
  {
    test: "vector 17: an instant end is inclusive",
    symbol: "parseValidityDate",
    defect: "an instant end is exclusive",
    edits: [[RETURN_INSTANT, "return new Date(wallClock - offset - (end ? 1 : 0));"]],
  },
  {
    test: "vector 18: an instant end is not stretched to the end of its day",
    symbol: "parseValidityDate",
    defect: "the calendar end of day rule is applied to an instant end",
    edits: [
      [
        RETURN_INSTANT,
        "const instant = wallClock - offset; return new Date(end ? Math.floor(instant / DAY) * DAY + DAY - 1 : instant);",
      ],
    ],
  },
  {
    test: "vector 19: a calendar start and an instant end compare as instants",
    symbol: "parseValidityDate",
    defect: "an instant end is read as the end of its written date",
    edits: [[RETURN_INSTANT, "return new Date(end ? day + DAY - 1 : wallClock - offset);"]],
  },
  {
    test: "vector 20: two offsets of one zone across a DST change order as instants",
    symbol: "parseValidityDate",
    defect: "the offset is dropped, so the bounds order by wall clock",
    edits: [[RETURN_INSTANT, "return new Date(wallClock);"]],
  },
  {
    test: "vector 21: an empty window built from instants is invalid metadata",
    symbol: "readValidity",
    defect: "the window is compared on the written text, not on instants",
    edits: [["validFrom.getTime() > validUntil.getTime()", "rawFrom! > rawUntil!"]],
  },

  /* Section 11.4 bound value vectors: one mutation per rule of section 5.4 */
  {
    test: b("2026-12-05", "until"),
    symbol: "parseValidityDate",
    defect: "a calendar end closes at the next midnight",
    edits: [["return new Date(day + (end ? DAY - 1 : 0));", "return new Date(day + (end ? DAY : 0));"]],
  },
  {
    test: b("2026-2-1"),
    also: [b("2026-02-1"), b("2026-2-1T00:30:00Z")],
    symbol: "DATE",
    defect: "an extended calendar date must be zero padded",
    edits: [[DATE_EXT, String.raw`(\d{4})-(\d{2})-(\d{2})`]],
  },
  {
    test: b("20261205"),
    symbol: "DATE",
    defect: "a basic calendar date is not accepted",
    edits: [[String.raw`|(\d{4})(\d{2})(\d{2})|`, String.raw`|(\d{4})-(\d{2})-(\d{2})|`]],
  },
  {
    test: b("2026-W49-6"),
    also: [b("2026-W49-6T00:30:00Z")],
    symbol: "weekDay",
    defect: "the weekday is counted from 0",
    edits: [["return monday + (weekday - 1) * DAY;", "return monday + weekday * DAY;"]],
  },
  {
    test: b("2026W496", "until"),
    also: [b("2026W496T003000Z")],
    symbol: "DATE",
    defect: "a basic week date is not accepted",
    edits: [[String.raw`|(\d{4})W(\d{2})(\d))/;`, ")/;"]],
  },
  {
    test: b("2026-W53-7"),
    symbol: "weekDay",
    defect: "week 53 is never accepted",
    edits: [["if (week < 1 || weekday < 1", "if (week < 1 || week > 52 || weekday < 1"]],
  },
  {
    test: b("0026-02-01"),
    symbol: "calendarDay",
    defect: "Date.UTC maps a year below 100 onto 1900",
    edits: [
      [
        "const date = new Date(0);\n  date.setUTCFullYear(year, month - 1, day);",
        "const date = new Date(Date.UTC(year, month - 1, day));",
      ],
    ],
  },
  {
    test: b("2026-12-05T00:30:00.345+0100"),
    also: [b("2026-12-05T00:30:00+013000")],
    symbol: "OFFSET",
    defect: "an offset without its colon (+0100) is not accepted",
    edits: [[OFFSET_TAIL, String.raw`(?::\d{2}(?::\d{2})?)?)`]],
  },
  {
    test: b("2026-12-05T00:30:00+01"),
    symbol: "OFFSET",
    defect: "an offset needs its minutes",
    edits: [[OFFSET_TAIL, String.raw`(?::\d{2}(?::\d{2})?|\d{2}(?:\d{2})?))`]],
  },
  {
    test: b("2026-12-05T00:30:00+01:00:30"),
    symbol: "offsetOf",
    defect: "the seconds of an offset are ignored",
    edits: [
      [
        "return sign * (hours * HOUR + minutes * MINUTE + seconds * 1000);",
        "return sign * (hours * HOUR + minutes * MINUTE + seconds * 0);",
      ],
    ],
  },
  {
    test: b("2026-12-05T00:30:00-00:00"),
    symbol: "offsetOf",
    defect: "-00:00 is refused as an unknown offset",
    edits: [
      [
        'if (text === "Z" || text === "z") return 0;',
        'if (text === "Z" || text === "z") return 0;\n  if (/^-0+$/.test(text.replace(/:/g, ""))) return null;',
      ],
    ],
  },
  {
    test: b("2026-12-05 00:30:00+01:00"),
    symbol: "SEPARATORS",
    defect: "a space is not accepted as the separator",
    edits: [[SEPARATORS, 'new Set(["T", "t"])']],
  },
  {
    test: b("2026-12-05t00:30:00z"),
    symbol: "SEPARATORS",
    defect: "a lower case t is not accepted",
    edits: [[SEPARATORS, 'new Set(["T", " "])']],
  },
  {
    test: b("2026-12-05t00:30:00z"),
    symbol: "OFFSET",
    defect: "a lower case z is not accepted",
    edits: [["(Z|z|[+-]", "(Z|[+-]"]],
  },
  {
    test: b("2026-12-05T00:30+01:00"),
    symbol: "TIME",
    defect: "an extended time needs its seconds",
    edits: [[EXT_SECONDS, String.raw`(?::(\d{2})(?:[.,](\d+))?))?|`]],
  },
  {
    test: b("2026-12-05T00+01:00"),
    symbol: "parseValidityDate",
    defect: "a time needs its minutes",
    edits: [
      [
        "const ext = t[1] !== undefined;",
        'const ext = t[1] !== undefined;\n  if ((ext ? t[2] : t[6]) === undefined) return refuse("expected minutes");',
      ],
    ],
  },
  {
    test: b("20261205T003000Z"),
    also: [b("2026-12-05T0030Z")],
    symbol: "TIME",
    defect: "a basic time is not accepted",
    edits: [[String.raw`|(\d{2})(?:(\d{2})(?:(\d{2})(?:[.,](\d+))?)?)?)`, ")"]],
  },
  {
    test: b("20261205T00:30:00Z"),
    symbol: "parseValidityDate",
    defect: "the date and the time must both be basic or both extended",
    edits: [
      [
        "const ext = t[1] !== undefined;",
        'const ext = t[1] !== undefined;\n  if (ext === (d[4] !== undefined || d[10] !== undefined)) return refuse("mixed forms");',
      ],
    ],
  },
  {
    test: b("2026-12-05T00:30:00,5Z"),
    symbol: "TIME",
    defect: "a comma before the fraction is not accepted",
    edits: [[EXT_SECONDS, String.raw`(?::(\d{2})(?:[.](\d+))?)?)?|`]],
  },
  {
    test: b("2026-12-05T24:00:00+01:00", "until"),
    also: [b("2026-12-05T24:00Z")],
    symbol: "parseValidityDate",
    defect: "24:00 is refused",
    edits: [[`const endOfDay = ${END_OF_DAY};`, `const endOfDay = false && ${END_OF_DAY};`]],
  },
  {
    test: b("2027-01-01T00:30:00+01:00"),
    symbol: "parseValidityDate",
    defect: "the offset moves the clock but the written date is kept",
    edits: [
      [RETURN_INSTANT, "const w = wallClock; return new Date(w - (w % DAY) + ((((w % DAY) - offset) % DAY) + DAY) % DAY);"],
    ],
  },
  {
    test: b("2026-12-05T09:00:00.0001Z"),
    symbol: "parseValidityDate",
    defect: "a start is truncated, which widens the window",
    edits: [["wholeMs + (finer && !end ? 1 : 0)", "wholeMs"]],
  },
  {
    test: b("2026-12-05T09:00:00.0009Z", "until"),
    symbol: "parseValidityDate",
    defect: "an end is rounded up, which widens the window",
    edits: [["wholeMs + (finer && !end ? 1 : 0)", "wholeMs + (finer ? 1 : 0)"]],
  },
  {
    test: b("2026-12-05T00:30:00"),
    also: [b("2026-12-05 00:30"), b("20261205T003000")],
    symbol: "parseValidityDate",
    defect: "a date-time without an offset is read as UTC",
    edits: [[NAIVE_REFUSAL, "return parseValidityDate(`${text}Z`, end);"]],
  },
  {
    test: b("2026-12-05/00:30:00Z"),
    symbol: "SEPARATORS",
    defect: "/ is accepted as a separator",
    edits: [[SEPARATORS, 'new Set(["T", "t", " ", "/"])']],
  },
  {
    test: b("2026-12-05+01:00"),
    symbol: "parseValidityDate",
    defect: "a date with an offset is read as a day in that zone",
    edits: [
      [
        "  if (!SEPARATORS.has(rest[0])) {",
        "  if (/^[+-]/.test(rest)) {\n    const o = offsetOf(rest);\n    if (o !== null && day !== null) return new Date(day - o + (end ? DAY - 1 : 0));\n  }\n  if (!SEPARATORS.has(rest[0])) {",
      ],
    ],
  },
  {
    test: b("2026-W49T00:30:00Z"),
    also: [b("2026-W49")],
    symbol: "DATE, dayOf",
    defect: "a week with no day is read as its Monday",
    edits: [
      [WEEK_EXT, String.raw`(\d{4})-W(\d{2})(?:-(\d))?`],
      [
        "if (m[7] !== undefined) return weekDay(n(7), n(8), n(9));",
        "if (m[7] !== undefined) return weekDay(n(7), n(8), m[9] === undefined ? 1 : n(9));",
      ],
    ],
  },
  {
    test: b("2026-339"),
    also: [b("2026-339T00:30:00Z")],
    symbol: "DATE, dayOf",
    defect: "an ordinal date is accepted",
    edits: [
      [String.raw`|(\d{4})W(\d{2})(\d))/;`, String.raw`|(\d{4})W(\d{2})(\d)|(\d{4})-(\d{3}))/;`],
      [
        "return weekDay(n(10), n(11), n(12));",
        "if (m[13] !== undefined) return calendarDay(n(13), 1, 1)! + (n(14) - 1) * DAY;\n  return weekDay(n(10), n(11), n(12));",
      ],
    ],
  },
  {
    test: b("2026-W496"),
    symbol: "DATE",
    defect: "a week date may mix basic and extended form",
    edits: [[WEEK_EXT, String.raw`(\d{4})-?W(\d{2})-?(\d)`]],
  },
  {
    test: b("2026-12-05T00:30:00+1:00"),
    symbol: "OFFSET",
    defect: "a one digit offset hour is accepted",
    edits: [["(Z|z|[+-]\\d{2}", "(Z|z|[+-]\\d{1,2}"]],
  },
  {
    test: b("2026-12-05T24:00:00.5Z"),
    symbol: "parseValidityDate",
    defect: "24:00 ignores its fraction",
    edits: [[END_OF_DAY, "hour === 24 && minute === 0 && second === 0"]],
  },
  {
    test: b("2026-12-05T00:30:00.Z"),
    symbol: "TIME",
    defect: "an empty fraction is accepted",
    edits: [[EXT_SECONDS, String.raw`(?::(\d{2})(?:[.,](\d*))?)?)?|`]],
  },
  {
    test: b("2026-12-05T00:30:00 +01:00"),
    symbol: "TIME_OFFSET",
    defect: "a space before the offset is accepted",
    edits: [["new RegExp(`^${TIME}${OFFSET}$`)", "new RegExp(`^${TIME} ?${OFFSET}$`)"]],
  },
  {
    test: b("2026-12-05T00:30:00+01:00:30.5"),
    symbol: "OFFSET",
    defect: "a fraction in the offset is accepted",
    edits: [[OFFSET_TAIL, String.raw`(?::\d{2}(?::\d{2}(?:\.\d+)?)?|\d{2}(?:\d{2})?)?)`]],
  },
  {
    test: b("2026-12-05T00:30:00UTC"),
    symbol: "OFFSET, offsetOf",
    defect: "the abbreviation UTC is accepted",
    edits: [
      ["(Z|z|[+-]", "(Z|z|UTC|[+-]"],
      ['if (text === "Z" || text === "z") return 0;', 'if (text === "Z" || text === "z" || text === "UTC") return 0;'],
    ],
  },
  {
    test: b("26-12-05"),
    symbol: "DATE",
    defect: "a two digit year is accepted",
    edits: [[DATE_EXT, String.raw`(\d{2,4})-(\d{1,2})-(\d{1,2})`]],
  },
  {
    test: b("2026-12-05T0Z"),
    symbol: "TIME",
    defect: "a one digit hour is accepted",
    edits: [[String.raw`(?:(\d{2})(?::(\d{2})`, String.raw`(?:(\d{1,2})(?::(\d{2})`]],
  },
  {
    test: b("2026-12-05T00:30:00−01:00"),
    symbol: "OFFSET",
    defect: "a minus sign other than - is accepted",
    edits: [["(Z|z|[+-]", "(Z|z|[+−-]"]],
  },
  {
    test: b("2026-12-05T23:59:60Z"),
    symbol: "parseValidityDate",
    defect: "a leap second is accepted",
    edits: [["minute > 59 || second > 59", "minute > 59 || second > 60"]],
  },
  {
    test: b("2026-12-05T24:00:01Z"),
    symbol: "parseValidityDate",
    defect: "24:00 ignores the seconds",
    edits: [[END_OF_DAY, "hour === 24 && minute === 0 && !/[1-9]/.test(fraction)"]],
  },
  {
    test: b("2026-12-05T24:30Z"),
    symbol: "parseValidityDate",
    defect: "24:00 ignores the minutes",
    edits: [[END_OF_DAY, "hour === 24 && second === 0 && !/[1-9]/.test(fraction)"]],
  },
  {
    test: b("2026-12-05T00:30:00+24:00"),
    symbol: "offsetOf",
    defect: "an offset of 24 hours is accepted",
    edits: [["if (hours > 23 || minutes > 59", "if (hours > 24 || minutes > 59"]],
  },
  {
    test: b("2026-12-05T00:30:00+01:60"),
    symbol: "offsetOf",
    defect: "an offset minute of 60 is accepted",
    edits: [["if (hours > 23 || minutes > 59", "if (hours > 23 || minutes > 60"]],
  },
  {
    test: b("2026-02-30"),
    also: [b("2026-02-30T00:30:00Z")],
    symbol: "calendarDay",
    defect: "only the year is checked, so a day past the end of the month rolls over",
    edits: [["date.getUTCMonth() !== month - 1 ||\n    date.getUTCDate() !== day", "false"]],
  },
  {
    test: b("2025-W53-1"),
    symbol: "weekDay",
    defect: "week 53 is accepted in a 52 week year",
    edits: [["if (new Date(monday + 3 * DAY).getUTCFullYear() !== year) return null;", ""]],
  },
  {
    test: b("2026-13-01"),
    symbol: "calendarDay",
    defect: "a month past December rolls over",
    edits: [["date.getUTCFullYear() !== year ||\n    date.getUTCMonth() !== month - 1 ||", ""]],
  },
  {
    test: b("2026-W49-8"),
    symbol: "weekDay",
    defect: "an eighth weekday is accepted",
    edits: [["if (week < 1 || weekday < 1 || weekday > 7) return null;", "if (week < 1 || weekday < 1) return null;"]],
  },

  {
    test: b("2026-12-05"),
    symbol: "parseValidityDate",
    defect: "a calendar start is read as the end of its day",
    edits: [["return new Date(day + (end ? DAY - 1 : 0));", "return new Date(day + DAY - 1);"]],
  },
  {
    test: b("2026-12-05_00:30:00Z"),
    symbol: "SEPARATORS",
    defect: "_ is accepted as a separator",
    edits: [[SEPARATORS, 'new Set(["T", "t", " ", "_"])']],
  },
  {
    test: b("2026-12-05Z"),
    symbol: "parseValidityDate",
    defect: "a date followed by Z is read as that UTC day",
    edits: [
      [
        "  if (!SEPARATORS.has(rest[0])) {",
        '  if ((rest === "Z" || rest === "z") && day !== null) return new Date(day + (end ? DAY - 1 : 0));\n  if (!SEPARATORS.has(rest[0])) {',
      ],
    ],
  },
  {
    test: b("2026-12-05T00:30.5Z"),
    symbol: "TIME",
    defect: "a fraction of a minute is accepted and dropped",
    edits: [[String.raw`(?:(\d{2})(?::(\d{2})(?::`, String.raw`(?:(\d{2})(?::(\d{2})(?:[.,]\d+)?(?::`]],
  },
  {
    test: b("2026-12-05T00:30:00 Europe/Rome"),
    symbol: "parseValidityDate",
    defect: "a trailing zone name is dropped and the time read as UTC",
    edits: [
      [
        "const t = rest.slice(1).match(TIME_OFFSET);",
        'const t = rest.slice(1).replace(/ [A-Za-z_]+\\/[A-Za-z_]+$/, "Z").match(TIME_OFFSET);',
      ],
    ],
  },
  {
    test: b("+2026-12-05"),
    symbol: "DATE",
    defect: "a leading + on the year is accepted",
    edits: [[String.raw`/^(?:(\d{4})-`, String.raw`/^\+?(?:(\d{4})-`]],
  },

  {
    test: b("2026-12-05T00:60:00Z"),
    symbol: "parseValidityDate",
    defect: "a minute of 60 is accepted",
    edits: [["minute > 59 || second > 59", "minute > 60 || second > 59"]],
  },

  /* Section 11.3 vectors: edges of a document whose window cannot be read */
  {
    test: "vector 22: a successor with an unparseable bound still supersedes its target",
    symbol: "readValidity",
    defect: "supersedes is dropped when the window cannot be read or is empty, as in 1.0",
    edits: [[KEEP_SUPERSEDES, DROP_SUPERSEDES_IF_INVALID]],
    also: [
      "vector 24: a successor with an empty window still supersedes its target",
      "supersedes is read on every invalid path",
    ],
  },
  {
    test: "vector 23: the edge does not make its declarer readable",
    symbol: "readWindow",
    defect: "an unparseable valid_from is ignored as if undeclared",
    edits: [
      ["return { ...unbounded, invalid: `bad valid_from: ${(err as Error).message}` };", "return { ...unbounded, invalid: null };"],
    ],
  },

  {
    test: "vector 22: a successor with an unparseable bound still supersedes its target",
    symbol: "windowHolds",
    defect: "a window that cannot be read never holds, so its edges stop applying",
    edits: [
      [
        "if (window === undefined || window.invalid !== null) return true;",
        "if (window === undefined) return true; if (window.invalid !== null) return false;",
      ],
    ],
    also: ["vector 24: a successor with an empty window still supersedes its target"],
  },

  /* Section 11.5 vectors and other tests of the successor window rule */
  {
    test: "vector 25: a successor that is not yet valid leaves its target current",
    symbol: "windowHolds",
    defect: "a successor's valid_from is ignored, so it applies before it starts",
    edits: [["(window.validFrom === null || window.validFrom.getTime() <= t)", "true"]],
  },
  {
    test: "vector 26: a successor that has expired gives its target back",
    symbol: "windowHolds",
    defect: "a successor's valid_until is ignored, so it applies after it ends",
    edits: [["(window.validUntil === null || t <= window.validUntil.getTime())", "true"]],
  },
  {
    test: "vector 27: a chain is followed through an expired middle",
    symbol: "terminalSuccessor",
    defect: "the walk stops at a member whose window does not hold",
    edits: [
      ["if (next === undefined) break;", "if (next === undefined || !holds(next)) break;"],
      ["if (visited.has(claimant)) continue;", "if (visited.has(claimant) || !holds(claimant)) continue;"],
    ],
  },
  {
    test: "vector 28: an expired middle is itself superseded by the valid end",
    symbol: "terminalSuccessor",
    defect: "the target's own window is read instead of the successor's",
    edits: [["windowHolds(member, graph, at)", "windowHolds(id, graph, at)"]],
  },
  {
    test: "vector 29: the deepest member whose window holds is the successor",
    symbol: "terminalSuccessor",
    defect: "a holding member decides the verdict but the terminal successor is named",
    edits: [["const member = order.find(holds);", "const member = order.find(holds) === undefined ? undefined : order[0];"]],
  },
  {
    test: "vector 30: a successor starting one millisecond later does not yet apply",
    symbol: "windowHolds",
    defect: "a successor's instant start is cut to its UTC day",
    edits: [["window.validFrom.getTime() <= t", "Math.floor(window.validFrom.getTime() / DAY) * DAY <= t"]],
  },
  {
    test: "vector 31: a successor's instant start is inclusive",
    symbol: "windowHolds",
    defect: "a successor's start is exclusive",
    edits: [["window.validFrom.getTime() <= t", "window.validFrom.getTime() < t"]],
  },
  {
    test: "vector 32: a valid claimant applies when the followed claim has expired",
    symbol: "terminalSuccessor",
    defect: "only the followed chain is searched, so a valid claimant off it is ignored",
    edits: [["let frontier = [id];", "let frontier: string[] = [];"]],
  },
  {
    test: "a target keeps its own verdict when no successor's window holds",
    symbol: "evaluate",
    defect: "with no successor whose window holds, the 1.0 terminal successor is reported",
    edits: [
      [
        "terminalSuccessor(document.id, graph, knownAsOf, at);",
        "terminalSuccessor(document.id, graph, knownAsOf, at) ?? terminalSuccessor(document.id, graph, knownAsOf);",
      ],
    ],
  },
  {
    test: "in a cycle the first member in walk order whose window holds is the successor",
    symbol: "terminalSuccessor",
    defect: "a cycle is searched from its end, like a chain",
    edits: [["const order = cycle ? chain : [...chain].reverse();", "const order = [...chain].reverse();"]],
  },
  {
    test: "without an evaluation instant every window holds, as in 1.0",
    symbol: "terminalSuccessor",
    defect: "a missing evaluation instant is read as the epoch",
    edits: [["at === null || windowHolds(member, graph, at)", "windowHolds(member, graph, at ?? new Date(0))"]],
  },

  /* Other tests of the instant grammar */
  {
    test: "an instant accepts any fraction length and the offset -00:00",
    symbol: "parseValidityDate",
    defect: "a short fraction is read as whole milliseconds (.5 as 5 ms)",
    edits: [['Number(fraction.slice(0, 3).padEnd(3, "0"))', "Number(fraction.slice(0, 3))"]],
  },
  {
    test: "a fraction finer than a millisecond never widens the window",
    symbol: "parseValidityDate",
    defect: "a start is truncated, which widens the window",
    edits: [["wholeMs + (finer && !end ? 1 : 0)", "wholeMs"]],
  },
  {
    test: "an instant may cross into another day, month or year in UTC",
    symbol: "parseValidityDate",
    defect: "the offset moves the clock but the written date is kept",
    edits: [
      [RETURN_INSTANT, "const w = wallClock; return new Date(w - (w % DAY) + ((((w % DAY) - offset) % DAY) + DAY) % DAY);"],
    ],
  },
  {
    test: "the refusal of a date-time without an offset says what is missing",
    symbol: "parseValidityDate",
    defect: "a date-time without an offset gets the generic refusal",
    edits: [[NAIVE_REFUSAL, 'return refuse("expected a time");']],
  },
  {
    test: "a quoted instant is read like an unquoted one",
    symbol: "unquote",
    defect: "double quotes are not unwrapped",
    edits: [
      [
        `if ((first === '"' && last === '"') || (first === "'" && last === "'")) {`,
        `if (first === "'" && last === "'") {`,
      ],
    ],
  },
];

const library = readFileSync(join(here, "validity.ts"), "utf8");

function escape(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function run(folder: string, test: string | null): { ok: boolean; output: string } {
  const args = ["--experimental-strip-types", "--test", "--test-reporter=tap"];
  if (test !== null) args.push(`--test-name-pattern=^${escape(test)}$`);
  args.push("validity.test.ts");
  try {
    const output = execFileSync(process.execPath, args, {
      cwd: folder,
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, VALIDITY_SPEC: spec },
    });
    return { ok: true, output };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function inFolder<T>(source: string, body: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), "validity-red-proof-"));
  try {
    writeFileSync(join(folder, "validity.ts"), source);
    copyFileSync(join(here, "validity.test.ts"), join(folder, "validity.test.ts"));
    return body(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

let failures = 0;
let proofs = 0;

const baseline = inFolder(library, (folder) => run(folder, null));
if (!baseline.ok || !/^# fail 0$/m.test(baseline.output)) {
  failures++;
  console.log(`BASELINE NOT GREEN\n${baseline.output}`);
}

for (const m of MUTATIONS) {
  let mutated = library;
  let applies = true;
  for (const [find, replace] of m.edits) {
    const count = mutated.split(find).length - 1;
    if (count !== 1) {
      applies = false;
      console.log(`MUTATION DOES NOT APPLY (${count} matches of ${JSON.stringify(find)})  ${m.test}`);
      break;
    }
    mutated = mutated.replace(find, () => replace);
  }
  if (!applies) {
    failures++;
    continue;
  }
  const targets = [m.test, ...(m.also ?? [])];
  inFolder(mutated, (folder) => {
    for (const test of targets) {
      proofs++;
      const { ok, output } = run(folder, test);
      const red =
        !ok &&
        /^# fail 1$/m.test(output) &&
        output.includes("ERR_ASSERTION") &&
        output.includes(`not ok 1 - ${test}`);
      if (red) {
        console.log(`RED   ${test}\n      ${m.symbol}: ${m.defect}`);
      } else {
        failures++;
        console.log(`NOT RED  ${test}\n      ${m.symbol}: ${m.defect}\n${output}`);
      }
    }
  });
}

console.log(`\n${proofs - failures} of ${proofs} proofs hold, from ${MUTATIONS.length} mutations`);
if (failures > 0) process.exitCode = 1;
