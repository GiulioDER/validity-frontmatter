/**
 * Red proof for the version 1.1 tests: each one is shown to fail for the defect it guards.
 *
 * For every entry below, this copies validity.ts and validity.test.ts into a temporary folder,
 * applies one plausible mutation to validity.ts, runs only the named test, and requires that test
 * to fail on an assertion (ERR_ASSERTION). A syntax error, a missing test or a pass is a failed
 * proof. It first runs every named test against the unmutated file and requires it to pass.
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
  find: string;
  replace: string;
}

const RETURN_INSTANT = "return new Date(wallClock.getTime() - offset);";

const KEEP_SUPERSEDES = 'return { ...readWindow(mapping), supersedes: mapping.get("supersedes") ?? [] };';

const DROP_SUPERSEDES_IF_INVALID =
  'const window = readWindow(mapping); return { ...window, supersedes: window.invalid === null ? mapping.get("supersedes") ?? [] : [] };';

const MUTATIONS: Mutation[] = [
  {
    test: "vector 12: an offset ahead of UTC is that instant, not its local day",
    symbol: "parseValidityDate",
    defect: "the offset is dropped and the wall clock read as UTC",
    find: RETURN_INSTANT,
    replace: "return new Date(wallClock.getTime());",
  },
  {
    test: "vector 13: an instant start is not cut to the UTC day either",
    symbol: "parseValidityDate",
    defect: "an instant is cut to its UTC calendar day",
    find: RETURN_INSTANT,
    replace:
      "return new Date(Math.floor((wallClock.getTime() - offset) / DAY) * DAY + (end ? DAY - 1 : 0));",
  },
  {
    test: "vector 14: an offset behind UTC is subtracted with its sign",
    symbol: "parseValidityDate",
    defect: "the sign of the offset is inverted",
    find: 'const sign = t[8] === "-" ? -1 : 1;',
    replace: 'const sign = t[8] === "-" ? 1 : -1;',
  },
  {
    test: "vector 15: Z is UTC, and an instant start is inclusive",
    symbol: "INSTANT",
    defect: "Z is not accepted as an offset",
    find: "(?:Z|([+-])(\\d{2}):(\\d{2}))$/",
    replace: "(?:([+-])(\\d{2}):(\\d{2}))$/",
  },
  {
    test: "vector 16: a date-time without an offset is invalid metadata",
    symbol: "INSTANT",
    defect: "the offset is optional, so a date-time without one is read as UTC",
    find: "(?:Z|([+-])(\\d{2}):(\\d{2}))$/",
    replace: "(?:Z|([+-])(\\d{2}):(\\d{2}))?$/",
  },
  {
    test: "vector 17: an instant end is inclusive",
    symbol: "parseValidityDate",
    defect: "an instant end is exclusive",
    find: RETURN_INSTANT,
    replace: "return new Date(wallClock.getTime() - offset - (end ? 1 : 0));",
  },
  {
    test: "vector 18: an instant end is not stretched to the end of its day",
    symbol: "parseValidityDate",
    defect: "the calendar end of day rule is applied to an instant end",
    find: RETURN_INSTANT,
    replace:
      "const instant = wallClock.getTime() - offset; return new Date(end ? Math.floor(instant / DAY) * DAY + DAY - 1 : instant);",
  },
  {
    test: "vector 19: a calendar start and an instant end compare as instants",
    symbol: "parseValidityDate",
    defect: "an instant end is read as the end of its written date",
    find: RETURN_INSTANT,
    replace:
      "return new Date(end ? utcDate(Number(t[1]), Number(t[2]), Number(t[3]), DAY - 1)!.getTime() : wallClock.getTime() - offset);",
  },
  {
    test: "vector 20: two offsets of one zone across a DST change order as instants",
    symbol: "parseValidityDate",
    defect: "the offset is dropped, so the bounds order by wall clock",
    find: RETURN_INSTANT,
    replace: "return new Date(wallClock.getTime());",
  },
  {
    test: "vector 21: an empty window built from instants is invalid metadata",
    symbol: "readValidity",
    defect: "the window is compared on the written text, not on instants",
    find: "validFrom.getTime() > validUntil.getTime()",
    replace: "rawFrom! > rawUntil!",
  },
  {
    test: "vector 22: a successor with an unparseable bound still supersedes its target",
    symbol: "readValidity",
    defect: "supersedes is dropped when the window cannot be read, as in 1.0",
    find: KEEP_SUPERSEDES,
    replace: DROP_SUPERSEDES_IF_INVALID,
  },
  {
    test: "vector 23: the edge does not make its declarer readable",
    symbol: "readWindow",
    defect: "an unparseable valid_from is ignored as if undeclared",
    find: "return { ...unbounded, invalid: `bad valid_from: ${(err as Error).message}` };",
    replace: "return { ...unbounded, invalid: null };",
  },
  {
    test: "vector 24: a successor with an empty window still supersedes its target",
    symbol: "readValidity",
    defect: "supersedes is dropped when the window is empty, as in 1.0",
    find: KEEP_SUPERSEDES,
    replace: DROP_SUPERSEDES_IF_INVALID,
  },
  {
    test: "supersedes is read on every invalid path",
    symbol: "readValidity",
    defect: "supersedes is dropped when the window cannot be read, as in 1.0",
    find: KEEP_SUPERSEDES,
    replace: DROP_SUPERSEDES_IF_INVALID,
  },
  {
    test: "an instant accepts any fraction length and the offset -00:00",
    symbol: "parseValidityDate",
    defect: "a short fraction is read as whole milliseconds (.5 as 5 ms)",
    find: 'Number(fraction.slice(0, 3).padEnd(3, "0"))',
    replace: "Number(fraction.slice(0, 3))",
  },
  {
    test: "a fraction finer than a millisecond never widens the window",
    symbol: "parseValidityDate",
    defect: "a start is truncated, which widens the window",
    find: "wholeMs + (finer && !end ? 1 : 0)",
    replace: "wholeMs",
  },
  {
    test: "an instant may cross into another day, month or year in UTC",
    symbol: "parseValidityDate",
    defect: "the offset moves the clock but the written date is kept",
    find: RETURN_INSTANT,
    replace:
      "const w = wallClock.getTime(); return new Date(w - (w % DAY) + ((((w % DAY) - offset) % DAY) + DAY) % DAY);",
  },
  {
    test: "only the one RFC 3339 spelling of section 5.4 is accepted",
    symbol: "INSTANT",
    defect: "an offset without its colon (+0100) is accepted",
    find: "([+-])(\\d{2}):(\\d{2})",
    replace: "([+-])(\\d{2}):?(\\d{2})",
  },
  {
    test: "the refusal of a date-time without an offset says what is missing",
    symbol: "parseValidityDate",
    defect: "a date-time without an offset gets the generic refusal",
    find: "if (NAIVE_DATE_TIME.test(text)) {",
    replace: 'if (NAIVE_DATE_TIME.test("")) {',
  },
  {
    test: "a quoted instant is read like an unquoted one",
    symbol: "unquote",
    defect: "double quotes are not unwrapped",
    find: `if ((first === '"' && last === '"') || (first === "'" && last === "'")) {`,
    replace: `if (first === "'" && last === "'") {`,
  },
];

const here = dirname(fileURLToPath(import.meta.url));
const library = readFileSync(join(here, "validity.ts"), "utf8");

function escape(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function run(folder: string, test: string): { ok: boolean; output: string } {
  try {
    const output = execFileSync(
      process.execPath,
      ["--experimental-strip-types", "--test", `--test-name-pattern=^${escape(test)}$`, "validity.test.ts"],
      { cwd: folder, encoding: "utf8", stdio: "pipe" },
    );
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

inFolder(library, (folder) => {
  for (const m of MUTATIONS) {
    const { ok, output } = run(folder, m.test);
    if (!ok || !/^# pass 1$/m.test(output)) {
      failures++;
      console.log(`BASELINE NOT GREEN  ${m.test}\n${output}`);
    }
  }
});

for (const m of MUTATIONS) {
  const count = library.split(m.find).length - 1;
  if (count !== 1) {
    failures++;
    console.log(`MUTATION DOES NOT APPLY (${count} matches)  ${m.test}`);
    continue;
  }
  const mutated = library.replace(m.find, () => m.replace);
  const { ok, output } = inFolder(mutated, (folder) => run(folder, m.test));
  const red =
    !ok && /^# fail 1$/m.test(output) && output.includes("ERR_ASSERTION") && output.includes(`not ok 1 - ${m.test}`);
  if (red) {
    console.log(`RED   ${m.test}\n      ${m.symbol}: ${m.defect}`);
  } else {
    failures++;
    console.log(`NOT RED  ${m.test}\n      ${m.symbol}: ${m.defect}\n${output}`);
  }
}

console.log(`\n${MUTATIONS.length - failures} of ${MUTATIONS.length} proofs hold`);
if (failures > 0) process.exitCode = 1;
