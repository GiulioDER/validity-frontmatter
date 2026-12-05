/**
 * Conformance tests for the Validity Frontmatter 2.0 TypeScript reference implementation.
 *
 * Vectors 1 to 11 (specification section 11.1), 12 to 21 (section 11.2) and 22 to 24
 * (section 11.3) are the specification's own test vectors, verbatim, and the bound value vectors B1 to B66 are read from section 11.4. Any implementation in any language should
 * reproduce them. Everything after them is implementation detail.
 *
 * Run:  node --experimental-strip-types --test validity.test.ts
 *   or: npx tsx --test validity.test.ts
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  buildGraph,
  evaluate,
  evaluateAll,
  frontmatterSpan,
  isCurrent,
  parseDocument,
  parseValidityDate,
  readValidity,
  resolutionKey,
  terminalSuccessor,
  type EvaluateOptions,
  type ValidityDocument,
  type Verdict,
} from "./validity.ts";

/* ------------------------------------------------------------------ *
 * The specification's worked corpus (section 11)
 * ------------------------------------------------------------------ */

const day = (iso: string) => parseValidityDate(iso);

const SOURCES: Array<[id: string, text: string, recordedAt: string]> = [
  ["a.md", "---\nvalid_until: 2026-06-30\n---\n\nrate limits, first version\n", "2026-01-10"],
  ["b.md", "---\nsupersedes: [[a]]\nvalid_from: 2026-07-01\n---\n\nrate limits, revised\n", "2026-07-01"],
  ["c.md", "---\nsupersedes: b.md\n---\n\nrate limits, current\n", "2026-08-01"],
  ["d.md", "---\nvalid_from: 2026-12-01\nvalid_until: 2026-11-01\n---\n\nimpossible window\n", "2026-01-01"],
];

const CORPUS: ValidityDocument[] = SOURCES.map(
  ([id, text, recordedAt]) => parseDocument(id, text, day(recordedAt)).document,
);

const GRAPH = buildGraph(CORPUS);

function verdictOf(id: string, options: EvaluateOptions) {
  const doc = CORPUS.find((d) => d.id === id);
  assert.ok(doc, `no such document: ${id}`);
  return evaluate(doc, GRAPH, options);
}

function expect(
  id: string,
  options: EvaluateOptions,
  verdict: Verdict,
  supersededBy: string | null = null,
) {
  const result = verdictOf(id, options);
  assert.equal(result.verdict, verdict, `${id}: ${result.reason}`);
  assert.equal(result.supersededBy, supersededBy);
}

/* ------------------------------------------------------------------ *
 * Specification test vectors
 * ------------------------------------------------------------------ */

test("vector 1: a chain resolves to its terminal successor", () => {
  expect("a.md", { at: day("2026-08-19") }, "superseded", "c.md");
});

test("vector 2: a middle link is superseded by the terminal successor", () => {
  expect("b.md", { at: day("2026-08-19") }, "superseded", "c.md");
});

test("vector 3: the terminal document is ok", () => {
  expect("c.md", { at: day("2026-08-19") }, "ok");
});

test("vector 4: an empty window is invalid metadata", () => {
  expect("d.md", { at: day("2026-08-19") }, "invalid_metadata");
});

test("vector 5: edge filtering is per step, not on the terminal answer", () => {
  // The b -> c edge is asserted 2026-08-01, after the knowledge instant, so the chain stops
  // at b. Filtering only the terminal successor would wrongly answer c.
  expect("a.md", { at: day("2026-08-19"), knownAsOf: day("2026-07-15") }, "superseded", "b.md");
});

test("vector 6: a document recorded after the knowledge instant is not yet known", () => {
  expect("c.md", { at: day("2026-08-19"), knownAsOf: day("2026-07-15") }, "not_yet_known");
});

test("vector 7: not_yet_known outranks any consideration of the window", () => {
  expect("a.md", { at: day("2026-08-19"), knownAsOf: day("2026-01-05") }, "not_yet_known");
});

test("vector 8: inside its window, with no edge yet asserted, a document is ok", () => {
  expect("a.md", { at: day("2026-05-01"), knownAsOf: day("2026-06-01") }, "ok");
});

test("vector 9: known, past valid_until, not yet superseded, is expired", () => {
  expect("a.md", { at: day("2026-08-19"), knownAsOf: day("2026-06-01") }, "expired");
});

const AMBIGUOUS_CORPUS: ValidityDocument[] = [
  parseDocument("notes/policy.md", "---\ntitle: policy\n---\n").document,
  parseDocument("archive/policy.md", "---\ntitle: policy\n---\n").document,
  parseDocument("update.md", "---\nsupersedes: policy\n---\n").document,
];

test("vectors 10 and 11: every candidate of an ambiguous reference is marked", () => {
  const results = evaluateAll(AMBIGUOUS_CORPUS, { at: day("2026-08-19") });
  assert.equal(results.get("notes/policy.md")?.verdict, "ambiguous_supersession");
  assert.equal(results.get("archive/policy.md")?.verdict, "ambiguous_supersession");
  // The declaring document itself is unaffected.
  assert.equal(results.get("update.md")?.verdict, "ok");
});

/* ------------------------------------------------------------------ *
 * Specification test vectors, version 2.0 (section 11.2)
 *
 * One document per behaviour, each evaluated alone. Every vector's red proof, a mutation of the
 * parser under which its assertion fails, is listed in red-proof.ts and run by
 *   node --experimental-strip-types red-proof.ts
 * ------------------------------------------------------------------ */

const INSTANT_SOURCES: Record<string, string> = {
  "ahead.md": "valid_from: 2026-12-05T00:30:00+01:00",
  "behind.md": "valid_from: 2026-12-04T20:00:00-08:00",
  "zulu.md": "valid_from: 2026-12-05T09:00:00Z",
  "naive.md": "valid_from: 2026-12-05T00:30:00",
  "until.md": "valid_until: 2026-12-05T00:30:00+13:00",
  "mixed.md": "valid_from: 2026-12-05\nvalid_until: 2026-12-04T22:00:00-03:00",
  "dst.md": "valid_from: 2026-10-25T02:30:00+02:00\nvalid_until: 2026-10-25T02:10:00+01:00",
  "empty.md": "valid_from: 2026-12-04T23:30:00-02:00\nvalid_until: 2026-12-05T01:00:00Z",
};

function instantDoc(id: string): ValidityDocument {
  const lines = INSTANT_SOURCES[id];
  assert.ok(lines, `no such document: ${id}`);
  return parseDocument(id, `---\n${lines}\n---\n\nbody\n`).document;
}

function expectAlone(id: string, at: string, verdict: Verdict) {
  const doc = instantDoc(id);
  const result = evaluate(doc, buildGraph([doc]), { at: new Date(at) });
  assert.equal(result.verdict, verdict, `${id} at ${at}: ${result.reason}`);
}

function boundsOf(id: string): [string | null, string | null] {
  const { validFrom, validUntil } = instantDoc(id).validity;
  return [validFrom?.toISOString() ?? null, validUntil?.toISOString() ?? null];
}

test("vector 12: an offset ahead of UTC is that instant, not its local day", () => {
  assert.deepEqual(boundsOf("ahead.md"), ["2026-12-04T23:30:00.000Z", null]);
  expectAlone("ahead.md", "2026-12-04T23:45:00Z", "ok");
});

test("vector 13: an instant start is not cut to the UTC day either", () => {
  expectAlone("ahead.md", "2026-12-04T23:15:00Z", "not_yet_valid");
});

test("vector 14: an offset behind UTC is subtracted with its sign", () => {
  assert.deepEqual(boundsOf("behind.md"), ["2026-12-05T04:00:00.000Z", null]);
  expectAlone("behind.md", "2026-12-05T03:00:00Z", "not_yet_valid");
});

test("vector 15: Z is UTC, and an instant start is inclusive", () => {
  assert.deepEqual(boundsOf("zulu.md"), ["2026-12-05T09:00:00.000Z", null]);
  expectAlone("zulu.md", "2026-12-05T09:00:00Z", "ok");
});

test("vector 16: a date-time without an offset is invalid metadata", () => {
  assert.match(instantDoc("naive.md").validity.invalid ?? "", /offset/);
  expectAlone("naive.md", "2026-12-05T12:00:00Z", "invalid_metadata");
});

test("vector 17: an instant end is inclusive", () => {
  assert.deepEqual(boundsOf("until.md"), [null, "2026-12-04T11:30:00.000Z"]);
  expectAlone("until.md", "2026-12-04T11:30:00Z", "ok");
});

test("vector 18: an instant end is not stretched to the end of its day", () => {
  expectAlone("until.md", "2026-12-04T11:30:00.001Z", "expired");
});

test("vector 19: a calendar start and an instant end compare as instants", () => {
  assert.deepEqual(boundsOf("mixed.md"), ["2026-12-05T00:00:00.000Z", "2026-12-05T01:00:00.000Z"]);
  expectAlone("mixed.md", "2026-12-05T00:30:00Z", "ok");
});

test("vector 20: two offsets of one zone across a DST change order as instants", () => {
  assert.deepEqual(boundsOf("dst.md"), ["2026-10-25T00:30:00.000Z", "2026-10-25T01:10:00.000Z"]);
  expectAlone("dst.md", "2026-10-25T01:00:00Z", "ok");
});

test("vector 21: an empty window built from instants is invalid metadata", () => {
  assert.match(instantDoc("empty.md").validity.invalid ?? "", /empty/);
  expectAlone("empty.md", "2026-12-05T00:30:00Z", "invalid_metadata");
});

test("an ambiguous reference produces no edge at all", () => {
  const graph = buildGraph(AMBIGUOUS_CORPUS);
  assert.equal(graph.claims.size, 0);
  assert.deepEqual([...graph.ambiguous].sort(), ["archive/policy.md", "notes/policy.md"]);
});

/* ------------------------------------------------------------------ *
 * Specification test vectors, version 2.0 (section 11.3)
 *
 * A successor whose window cannot be read still supersedes its target (section 7.4).
 * ------------------------------------------------------------------ */

const UNREADABLE_SUCCESSORS: ValidityDocument[] = [
  ["limits.md", "---\nvalid_from: 2026-01-01\n---\n"],
  ["limits-v2.md", "---\nsupersedes: limits.md\nvalid_from: 2026-02-30\n---\n"],
  ["terms.md", "---\nvalid_from: 2026-01-01\n---\n"],
  ["terms-v2.md", "---\nsupersedes: terms\nvalid_from: 2026-12-01\nvalid_until: 2026-11-01\n---\n"],
].map(([id, text]) => parseDocument(id, text).document);

function expectUnreadable(id: string, verdict: Verdict, supersededBy: string | null = null) {
  const results = evaluateAll(UNREADABLE_SUCCESSORS, { at: day("2026-12-05") });
  const result = results.get(id);
  assert.ok(result, `no such document: ${id}`);
  assert.equal(result.verdict, verdict, `${id}: ${result.reason}`);
  assert.equal(result.supersededBy, supersededBy);
}

test("vector 22: a successor with an unparseable bound still supersedes its target", () => {
  expectUnreadable("limits.md", "superseded", "limits-v2.md");
});

test("vector 23: the edge does not make its declarer readable", () => {
  expectUnreadable("limits-v2.md", "invalid_metadata");
});

test("vector 24: a successor with an empty window still supersedes its target", () => {
  expectUnreadable("terms.md", "superseded", "terms-v2.md");
});

test("supersedes is read on every invalid path", () => {
  const cases = [
    "valid_from: last tuesday",
    "valid_until: 2026-02-30",
    "valid_from: 2026-12-01\nvalid_until: 2026-11-01",
  ];
  for (const lines of cases) {
    const properties = readValidity(`---\nsupersedes: old.md\n${lines}\n---\n`);
    assert.notEqual(properties.invalid, null, lines);
    assert.deepEqual(properties.supersedes, ["old.md"], lines);
  }
});

/* ------------------------------------------------------------------ *
 * Specification test vectors, version 2.0 (section 11.5)
 *
 * A successor supersedes its target only while its own window holds (section 9.3).
 * ------------------------------------------------------------------ */

const WINDOWED_SUCCESSORS: ValidityDocument[] = [
  ["fees.md", "---\nvalid_from: 2026-01-01\n---\n"],
  ["fees-v2.md", "---\nsupersedes: fees\nvalid_from: 2027-01-01\n---\n"],
  ["promo.md", "---\nvalid_from: 2026-01-01\n---\n"],
  ["promo-v2.md", "---\nsupersedes: promo\nvalid_from: 2026-03-01\nvalid_until: 2026-06-30\n---\n"],
  ["rota.md", "rota, no frontmatter\n"],
  ["rota-v2.md", "---\nsupersedes: rota\nvalid_until: 2026-11-30\n---\n"],
  ["rota-v3.md", "---\nsupersedes: rota-v2\nvalid_from: 2026-12-01\n---\n"],
  ["memo.md", "memo, no frontmatter\n"],
  ["memo-v2.md", "---\nsupersedes: memo\nvalid_from: 2026-06-01\n---\n"],
  ["memo-v3.md", "---\nsupersedes: memo-v2\nvalid_until: 2026-09-30\n---\n"],
  ["freeze.md", "freeze, no frontmatter\n"],
  ["freeze-v2.md", "---\nsupersedes: freeze\nvalid_from: 2026-12-05T12:00:00.001Z\n---\n"],
  ["rule.md", "rule, no frontmatter\n"],
  ["rule-a.md", "---\nsupersedes: rule\nvalid_until: 2026-06-30\n---\n"],
  ["rule-b.md", "---\nsupersedes: rule\n---\n"],
].map(([id, text]) => parseDocument(id, text).document);

function expectWindowed(
  id: string,
  at: string,
  verdict: Verdict,
  supersededBy: string | null = null,
) {
  const result = evaluateAll(WINDOWED_SUCCESSORS, { at: new Date(at) }).get(id);
  assert.ok(result, `no such document: ${id}`);
  assert.equal(result.verdict, verdict, `${id}: ${result.reason}`);
  assert.equal(result.supersededBy, supersededBy);
}

test("vector 25: a successor that is not yet valid leaves its target current", () => {
  expectWindowed("fees.md", "2026-12-05T12:00:00Z", "ok");
});

test("vector 26: a successor that has expired gives its target back", () => {
  expectWindowed("promo.md", "2026-12-05T12:00:00Z", "ok");
});

test("vector 27: a chain is followed through an expired middle", () => {
  expectWindowed("rota.md", "2026-12-05T12:00:00Z", "superseded", "rota-v3.md");
});

test("vector 28: an expired middle is itself superseded by the valid end", () => {
  expectWindowed("rota-v2.md", "2026-12-05T12:00:00Z", "superseded", "rota-v3.md");
});

test("vector 29: the deepest member whose window holds is the successor", () => {
  expectWindowed("memo.md", "2026-12-05T12:00:00Z", "superseded", "memo-v2.md");
});

test("vector 30: a successor starting one millisecond later does not yet apply", () => {
  expectWindowed("freeze.md", "2026-12-05T12:00:00Z", "ok");
});

test("vector 31: a successor's instant start is inclusive", () => {
  expectWindowed("freeze.md", "2026-12-05T12:00:00.001Z", "superseded", "freeze-v2.md");
});

test("vector 32: a valid claimant applies when the followed claim has expired", () => {
  expectWindowed("rule.md", "2026-12-05T12:00:00Z", "superseded", "rule-b.md");
});

test("a target keeps its own verdict when no successor's window holds", () => {
  const corpus = [
    ["old.md", "---\nvalid_until: 2026-06-30\n---\n"],
    ["new.md", "---\nsupersedes: old\nvalid_from: 2027-01-01\n---\n"],
  ].map(([id, text]) => parseDocument(id, text).document);
  const result = evaluateAll(corpus, { at: day("2026-12-05") }).get("old.md");
  assert.equal(result?.verdict, "expired");
  assert.equal(result?.supersededBy, null);
});

test("in a cycle the first member in walk order whose window holds is the successor", () => {
  // Walking from x: y (expired), z, w, then x again. First in walk order whose window holds: z.
  const corpus = [
    ["x.md", "---\nsupersedes: w\n---\n"],
    ["y.md", "---\nsupersedes: x\nvalid_until: 2026-06-30\n---\n"],
    ["z.md", "---\nsupersedes: y\n---\n"],
    ["w.md", "---\nsupersedes: z\n---\n"],
  ].map(([id, text]) => parseDocument(id, text).document);
  const graph = buildGraph(corpus);
  assert.equal(terminalSuccessor("x.md", graph, null, day("2026-12-05")), "z.md");
  assert.equal(terminalSuccessor("x.md", graph), "y.md");
});

test("without an evaluation instant every window holds, as in 1.0", () => {
  const graph = buildGraph(WINDOWED_SUCCESSORS);
  assert.equal(terminalSuccessor("fees.md", graph), "fees-v2.md");
  assert.equal(terminalSuccessor("memo.md", graph), "memo-v3.md");
  assert.equal(terminalSuccessor("rule.md", graph), "rule-a.md");
});

/* ------------------------------------------------------------------ *
 * Reference resolution (section 6)
 * ------------------------------------------------------------------ */

test("resolution normalises brackets, extension case, and path segments", () => {
  assert.equal(resolutionKey("[[notes/rate limits v1]]"), "rate limits v1");
  assert.equal(resolutionKey("rate_limits_v1.MD"), "rate_limits_v1");
  assert.equal(resolutionKey("  archive/old.md  "), "old");
  assert.equal(resolutionKey("[name]"), "name");
  assert.equal(resolutionKey("plain"), "plain");
});

test("all four reference styles designate the same document", () => {
  const keys = ["notes/target.md", "target", "[target]", "[[target]]"].map(resolutionKey);
  assert.deepEqual(new Set(keys), new Set(["target"]));
});

test("a dangling reference is inert and reported", () => {
  const corpus = [parseDocument("only.md", "---\nsupersedes: missing.md\n---\n").document];
  const graph = buildGraph(corpus);
  assert.equal(graph.claims.size, 0);
  assert.deepEqual(graph.dangling, [{ from: "only.md", reference: "missing.md" }]);
  assert.equal(evaluate(corpus[0], graph, { at: day("2026-08-19") }).verdict, "ok");
});

test("a self-reference declares nothing", () => {
  const corpus = [parseDocument("loop.md", "---\nsupersedes: loop\n---\n").document];
  const graph = buildGraph(corpus);
  assert.equal(graph.claims.size, 0);
  assert.equal(graph.selfClaims.length, 1);
  assert.equal(evaluate(corpus[0], graph, { at: day("2026-08-19") }).verdict, "ok");
});

/* ------------------------------------------------------------------ *
 * The supersession graph (section 7)
 * ------------------------------------------------------------------ */

test("a cycle terminates and resolves to the direct successor", () => {
  const corpus = [
    parseDocument("x.md", "---\nsupersedes: y\n---\n").document,
    parseDocument("y.md", "---\nsupersedes: x\n---\n").document,
  ];
  const graph = buildGraph(corpus);
  assert.equal(terminalSuccessor("x.md", graph), "y.md");
  assert.equal(terminalSuccessor("y.md", graph), "x.md");
});

test("a three-document cycle also terminates", () => {
  const corpus = [
    parseDocument("p.md", "---\nsupersedes: r\n---\n").document,
    parseDocument("q.md", "---\nsupersedes: p\n---\n").document,
    parseDocument("r.md", "---\nsupersedes: q\n---\n").document,
  ];
  const graph = buildGraph(corpus);
  assert.equal(terminalSuccessor("p.md", graph), "q.md");
});

test("fan-in prefers the claim asserted last", () => {
  const corpus = [
    parseDocument("base.md", "---\ntitle: base\n---\n", day("2026-01-01")).document,
    parseDocument("early.md", "---\nsupersedes: base\n---\n", day("2026-02-01")).document,
    parseDocument("late.md", "---\nsupersedes: base\n---\n", day("2026-03-01")).document,
  ];
  const graph = buildGraph(corpus);
  assert.equal(terminalSuccessor("base.md", graph), "late.md");
});

test("fan-in among undated claims is deterministic", () => {
  const corpus = [
    parseDocument("base.md", "---\ntitle: base\n---\n").document,
    parseDocument("zebra.md", "---\nsupersedes: base\n---\n").document,
    parseDocument("alpha.md", "---\nsupersedes: base\n---\n").document,
  ];
  const graph = buildGraph(corpus);
  assert.equal(terminalSuccessor("base.md", graph), "alpha.md");
});

test("an undated edge applies even when a knowledge instant is set", () => {
  const corpus = [
    parseDocument("old.md", "---\ntitle: old\n---\n", day("2026-01-01")).document,
    parseDocument("new.md", "---\nsupersedes: old\n---\n").document, // no recordedAt
  ];
  const graph = buildGraph(corpus);
  assert.equal(terminalSuccessor("old.md", graph, day("2026-02-01")), "new.md");
});

test("a document with no recorded write time stays visible under a knowledge instant", () => {
  const corpus = [parseDocument("undated.md", "---\ntitle: x\n---\n").document];
  const graph = buildGraph(corpus);
  const result = evaluate(corpus[0], graph, {
    at: day("2026-08-19"),
    knownAsOf: day("2020-01-01"),
  });
  assert.equal(result.verdict, "ok");
});

/* ------------------------------------------------------------------ *
 * Dates (section 5)
 * ------------------------------------------------------------------ */

test("valid_until is inclusive to the end of its day", () => {
  const corpus = [
    parseDocument("end.md", "---\nvalid_until: 2026-06-30\n---\n").document,
  ];
  const graph = buildGraph(corpus);
  const lastMoment = new Date(Date.UTC(2026, 5, 30, 23, 59, 59, 999));
  const justAfter = new Date(Date.UTC(2026, 6, 1, 0, 0, 0, 0));
  assert.equal(evaluate(corpus[0], graph, { at: lastMoment }).verdict, "ok");
  assert.equal(evaluate(corpus[0], graph, { at: justAfter }).verdict, "expired");
});

test("valid_from is inclusive from the start of its day", () => {
  const corpus = [parseDocument("start.md", "---\nvalid_from: 2026-07-01\n---\n").document];
  const graph = buildGraph(corpus);
  const firstMoment = new Date(Date.UTC(2026, 6, 1, 0, 0, 0, 0));
  const justBefore = new Date(Date.UTC(2026, 5, 30, 23, 59, 59, 999));
  assert.equal(evaluate(corpus[0], graph, { at: firstMoment }).verdict, "ok");
  assert.equal(evaluate(corpus[0], graph, { at: justBefore }).verdict, "not_yet_valid");
});

test("dates must be real", () => {
  assert.throws(() => parseValidityDate("2026-02-30"));
  assert.throws(() => parseValidityDate("26-02-01"));
  assert.throws(() => parseValidityDate("2026/02/01"));
  assert.doesNotThrow(() => parseValidityDate("2024-02-29"));
  assert.doesNotThrow(() => parseValidityDate("0026-02-01"));
});

test("a four digit year below 100 is not remapped onto 1900", () => {
  assert.equal(parseValidityDate("0026-02-01").getUTCFullYear(), 26);
});

const isoOf = (value: string, end = false) => parseValidityDate(value, end).toISOString();

test("an instant accepts any fraction length and the offset -00:00", () => {
  assert.equal(isoOf("2026-12-05T00:30:00.5+01:00"), "2026-12-04T23:30:00.500Z");
  assert.equal(isoOf("2026-12-05T00:30:00.123Z"), "2026-12-05T00:30:00.123Z");
  assert.equal(isoOf("2026-12-05T00:30:00-00:00"), "2026-12-05T00:30:00.000Z");
});

test("a fraction finer than a millisecond never widens the window", () => {
  assert.equal(isoOf("2026-12-05T09:00:00.0001Z", false), "2026-12-05T09:00:00.001Z");
  assert.equal(isoOf("2026-12-05T09:00:00.0009Z", true), "2026-12-05T09:00:00.000Z");
  assert.equal(isoOf("2026-12-05T09:00:00.1230000Z", false), "2026-12-05T09:00:00.123Z");
});

test("an instant may cross into another day, month or year in UTC", () => {
  assert.equal(isoOf("2027-01-01T00:30:00+01:00"), "2026-12-31T23:30:00.000Z");
  assert.equal(isoOf("2026-12-31T23:30:00-01:00"), "2027-01-01T00:30:00.000Z");
});

/* ------------------------------------------------------------------ *
 * Bound value vectors B1 to B66 (specification section 11.4)
 *
 * Read from the specification itself, so the table and this implementation cannot drift apart.
 * VALIDITY_SPEC overrides the path, for red-proof.ts, which runs this file from a copy.
 * ------------------------------------------------------------------ */

const SPEC_PATH = process.env.VALIDITY_SPEC ?? new URL("../../spec/2.0.md", import.meta.url);

interface BoundVector {
  id: string;
  value: string;
  end: boolean;
  expected: string | null;
}

function boundVectors(): BoundVector[] {
  const section = readFileSync(SPEC_PATH, "utf8").split("### 11.4 Bound value vectors")[1];
  assert.ok(section, "section 11.4 not found in the specification");
  const rows: BoundVector[] = [];
  for (const line of section.split("\n")) {
    const row = line.match(/^\| (B\d+) \| `([^`]*)` \| (from|until) \| (refused|`([^`]*)`)/);
    if (row) {
      rows.push({ id: row[1], value: row[2], end: row[3] === "until", expected: row[5] ?? null });
    }
    if (line.startsWith("## ") || line.startsWith("### ")) break;
  }
  return rows;
}

const BOUND_VECTORS = boundVectors();

test("section 11.4 is read whole: B1 to B66, in order", () => {
  assert.deepEqual(
    BOUND_VECTORS.map((v) => v.id),
    Array.from({ length: 66 }, (_, i) => `B${i + 1}`),
  );
});

for (const v of BOUND_VECTORS) {
  test(`vector ${v.id}: ${v.value} as ${v.end ? "until" : "from"}`, () => {
    if (v.expected === null) {
      assert.throws(() => parseValidityDate(v.value, v.end), Error);
    } else {
      let read: Date | undefined;
      assert.doesNotThrow(() => {
        read = parseValidityDate(v.value, v.end);
      });
      assert.equal(read?.toISOString(), v.expected);
    }
  });
}

test("the refusal of a date-time without an offset says what is missing", () => {
  assert.throws(() => parseValidityDate("2026-12-05T00:30:00"), /needs its offset/);
  assert.throws(() => parseValidityDate("2026-12-05 00:30"), /needs its offset/);
  assert.throws(() => parseValidityDate("next week"), /expected a date/);
});

test("a quoted instant is read like an unquoted one", () => {
  const properties = readValidity('---\nvalid_from: "2026-12-05T00:30:00+01:00"\n---\n');
  assert.equal(properties.invalid, null);
  assert.equal(properties.validFrom?.toISOString(), "2026-12-04T23:30:00.000Z");
});

test("a malformed date is invalid metadata, not a crash", () => {
  const properties = readValidity("---\nvalid_from: last tuesday\n---\n");
  assert.notEqual(properties.invalid, null);
  const graph = buildGraph([{ id: "bad.md", validity: properties }]);
  const result = evaluate({ id: "bad.md", validity: properties }, graph, { at: day("2026-08-19") });
  assert.equal(result.verdict, "invalid_metadata");
});

/* ------------------------------------------------------------------ *
 * Frontmatter recognition (section 4)
 * ------------------------------------------------------------------ */

test("two thematic breaks are not a frontmatter block", () => {
  const text = "---\n\n- first point\n- second point\n---\n\nbody\n";
  assert.equal(frontmatterSpan(text), null);
  const { body } = parseDocument("rule.md", text);
  assert.equal(body, text, "the body must be returned intact");
});

test("a block declaring no key is refused", () => {
  assert.equal(frontmatterSpan("---\njust a sentence with no colon\n---\n"), null);
});

test("a real block is recognised and excluded from the body", () => {
  const text = "---\nvalid_until: 2026-06-30\ntags:\n- archive\n---\nthe body\n";
  assert.equal(frontmatterSpan(text), 4);
  const { body, document } = parseDocument("real.md", text);
  assert.equal(body, "the body\n");
  assert.equal(document.validity.validUntil?.getUTCDate(), 30);
});

test("an unclosed block is refused", () => {
  assert.equal(frontmatterSpan("---\nvalid_from: 2026-01-01\n\nno closing fence\n"), null);
});

test("a UTF-8 BOM before the opening fence is tolerated", () => {
  const text = "﻿---\nvalid_from: 2026-01-01\n---\nbody\n";
  assert.notEqual(frontmatterSpan(text), null);
  assert.notEqual(readValidity(text).validFrom, null);
});

test("unknown keys are ignored and coexist with other vocabularies", () => {
  const text = [
    "---",
    "title: Quarterly review",
    "date created: 2026-01-04",
    "tags:",
    "- work",
    "- review",
    "cssclasses: []",
    "supersedes: q3-review",
    "---",
    "body",
    "",
  ].join("\n");
  const properties = readValidity(text);
  assert.deepEqual(properties.supersedes, ["q3-review"]);
  assert.equal(properties.invalid, null);
});

test("a document with no frontmatter is unconstrained, not an error", () => {
  const properties = readValidity("# Just a note\n\nNo frontmatter here.\n");
  assert.deepEqual(properties, {
    validFrom: null,
    validUntil: null,
    supersedes: [],
    invalid: null,
  });
});

test("quoted values are unwrapped one layer", () => {
  assert.deepEqual(readValidity('---\nsupersedes: "v1.md"\n---\n').supersedes, ["v1.md"]);
  assert.equal(readValidity("---\nvalid_from: '2026-01-01'\n---\n").invalid, null);
});

test("supersedes may be a block sequence", () => {
  const text = "---\nsupersedes:\n- first.md\n- second.md\n---\n";
  assert.deepEqual(readValidity(text).supersedes, ["first.md", "second.md"]);
});

test("supersedes may be repeated", () => {
  const text = "---\nsupersedes: first.md\nsupersedes: second.md\n---\n";
  assert.deepEqual(readValidity(text).supersedes, ["first.md", "second.md"]);
});

/* ------------------------------------------------------------------ *
 * Presentation helpers (section 9.4)
 * ------------------------------------------------------------------ */

test("only ok counts as current", () => {
  assert.equal(isCurrent("ok"), true);
  for (const verdict of [
    "invalid_metadata",
    "not_yet_known",
    "ambiguous_supersession",
    "superseded",
    "expired",
    "not_yet_valid",
  ] as Verdict[]) {
    assert.equal(isCurrent(verdict), false, verdict);
  }
});

test("evaluateAll covers every document exactly once", () => {
  const results = evaluateAll(CORPUS, { at: day("2026-08-19") });
  assert.equal(results.size, CORPUS.length);
  assert.deepEqual(
    [...results.keys()].sort(),
    CORPUS.map((d) => d.id).sort(),
  );
});
