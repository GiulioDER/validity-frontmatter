# Validity Frontmatter, TypeScript reference implementation

A complete, dependency-free implementation of
[Validity Frontmatter 2.0](../../spec/2.0.md), in one file.

**MIT licensed.** Copy [`validity.ts`](validity.ts) into your project. There is nothing to install,
nothing to configure, and no build step required beyond whatever already compiles your TypeScript.

| | |
|---|---|
| **Conformance** | Version 2.0, Level 3 (bi-temporal evaluator) |
| **Dependencies** | None |
| **Runtime requirements** | None. No Node APIs, no filesystem, no globals beyond `Date`, `Map` and `Set`. |
| **Runs in** | Browser, Electron, Node, Deno, Bun, service worker, Obsidian desktop **and** Obsidian mobile |
| **Size** | One file, no runtime imports |

Every function is pure. The only clock read is the caller's, and it can be supplied explicitly, so
evaluation is fully deterministic and trivially testable.

---

## Quick start

```ts
import { parseDocument, evaluateAll } from "./validity.ts";

const documents = files.map((f) => parseDocument(f.path, f.text, f.firstSeen).document);
const verdicts = evaluateAll(documents, { at: new Date() });

for (const [id, result] of verdicts) {
  if (result.verdict === "superseded") {
    console.log(`${id} was replaced by ${result.supersededBy}`);
  }
}
```

That is the whole library in six lines. Everything below is detail.

---

## API

### Reading (Level 1)

```ts
frontmatterSpan(text: string): number | null
```
Index of the line closing a real frontmatter block, or `null`. Distinguishes a block from two
Markdown thematic breaks, so it never silently deletes body text. See section 4 of the spec.

```ts
readValidity(text: string): ValidityProperties
```
The three properties, parsed. A document with no block, or a block declaring none of the three
keys, is unconstrained and returns nulls with `invalid: null`. That is the normal case, never an
error. A malformed date or an empty window sets `invalid` to a human-readable reason. It never
empties `supersedes`: the declarations are read whether or not the window can be, so the document
being replaced is still reported `superseded` (spec section 7.4).

```ts
parseDocument(id: string, text: string, recordedAt?: Date | null):
  { document: ValidityDocument; body: string }
```
Convenience wrapper: reads the properties and returns the body with the block removed.

`recordedAt` is **transaction time**: the first moment this document was recorded in your corpus.
Omit it for Level 2. Never take it from frontmatter, and never update it on re-index; using the
most recent write instead claims a document edited today never existed before today.

```ts
parseValidityDate(value: string, end?: boolean): Date
```
One bound, by the grammar of spec section 5.4. A date alone is a UTC day: its first millisecond,
or with `end` its last. A date with a time and an offset, such as `2026-12-05T00:30:00+01:00`, is
exactly that instant, inclusive, whichever bound it is. Forgiving about form: `2026-2-1`,
`20261205`, `2026-W49-6`, a space or `t` as the separator, `00:30` or `0030` for the time, a comma
fraction, `z`, and offsets such as `+0100`, `+01` or `+01:00:30` are all read. Throws on every value
that would need a guess, above all a date-time without an offset, which is never read as UTC, and on
every value that names no real date and time, such as `2026-02-30` or `2025-W53-1`.

### Resolution and the graph (Levels 1 and 2)

```ts
resolutionKey(reference: string): string
buildGraph(documents: readonly ValidityDocument[]): SupersessionGraph
terminalSuccessor(
  id: string,
  graph: SupersessionGraph,
  knownAsOf?: Date | null,
  at?: Date | null,
): string | null
```

`terminalSuccessor` answers which document replaces `id`. With `at`, it applies the successor
window rule of spec section 9.3: a successor replaces `id` only while its own window holds at `at`,
the deepest such member of the chain is named, and a claimant off the followed chain is searched
when no member of it holds. Without `at` every window holds, which is the 1.0 answer. `evaluate`
always passes its evaluation instant.

`buildGraph` returns `claims` and `windows` (each document's own window, which the window rule
reads), plus three diagnostic collections worth surfacing to the author:

- **`ambiguous`** — document ids targeted by a reference that matches more than one document.
  Every candidate is marked, and no edge is created. The implementation never guesses.
- **`dangling`** — references matching no document. Inert.
- **`selfClaims`** — documents claiming to supersede themselves. Always an authoring mistake.

Pass every document in the corpus to `buildGraph`, not only the ones declaring `supersedes`.
Ambiguity is a property of two documents sharing a resolution key, so it can only be detected
against the whole corpus.

### Evaluation (Levels 2 and 3)

```ts
evaluate(document, graph, options?): Evaluation
evaluateAll(documents, options?): Map<string, Evaluation>
```

`options.at` is the evaluation instant (valid time), defaulting to now.
`options.knownAsOf` is the knowledge instant (transaction time). Leaving it unset is Level 2
evaluation; setting it enables `not_yet_known` and per-step edge filtering.

An `Evaluation` carries the verdict, `supersededBy` when relevant, both bounds, and a `reason`
string. The reason is stable in meaning, not in wording; do not parse it.

### Presentation

```ts
isCurrent(verdict: Verdict): boolean
NOT_CURRENT: ReadonlySet<Verdict>
```

`isCurrent` is true only for `ok`. Section 9.4 of the spec recommends that anything else is not
handed to a language model as current fact without its verdict attached.

---

## Using it in an Obsidian plugin

```ts
import { Plugin, TFile } from "obsidian";
import { parseDocument, evaluateAll, type ValidityDocument } from "./validity";

export default class ValidityPlugin extends Plugin {
  async verdicts() {
    const files: TFile[] = this.app.vault.getMarkdownFiles();
    const documents: ValidityDocument[] = [];

    for (const file of files) {
      const text = await this.app.vault.cachedRead(file);
      // file.stat.ctime is a reasonable stand-in for transaction time in a vault. It is the
      // creation time on disk, which is not quite "first recorded in this corpus", so treat
      // point-in-time replay in a vault as approximate.
      documents.push(parseDocument(file.path, text, new Date(file.stat.ctime)).document);
    }

    return evaluateAll(documents, { at: new Date() });
  }
}
```

Two notes specific to Obsidian.

**Read the raw text, not `metadataCache.getFileCache(file)?.frontmatter`.** Obsidian's own
frontmatter parser applies its Properties type system, and it treats `[[wikilinks]]` differently
from this vocabulary, where `[[a]]`, `[a]`, `a` and `a.md` must all designate the same document
(spec section 6.1). Parsing the raw text with `readValidity` keeps behaviour identical to the
specification. `cachedRead` is the cheap read and is the right one here.

**This file is mobile safe.** It uses no Node API, so a plugin depending only on it does not need
`isDesktopOnly: true`. That matters: Obsidian mobile has no `fs`, no `path` and no
`child_process`, and every embedding-based plugin in the ecosystem disables itself there.

---

## Documented deviations

The specification requires an implementation to state where it differs, and where it makes a
choice the spec leaves open.

**1. Millisecond resolution.** A JavaScript `Date` has no finer resolution, so this
implementation rounds as spec section 5.4 requires, never widening a window: a calendar
`valid_until` closes at `23:59:59.999` rather than `23:59:59.999999`, an instant `valid_from` with a
finer fraction rounds up to the next millisecond, and an instant `valid_until` rounds down.
Unobservable to any caller whose clock is also a `Date`.

**2. Fan-in tie-breaking (spec section 7.3).** Where several documents supersede the same target
and the implementation must reduce to one successor, the rule here is: the latest asserted claim
wins; an undated claim loses to any dated one; ties and all-undated sets are broken by document id
ascending. An undated claim still *applies*, it simply carries no evidence about recency, so it
should not displace a claim that does. The rule is deterministic, which is the property that
matters for a reference implementation.

**3. Flow sequences are not parsed.** `supersedes: [name]` is a wikilink-style reference in this
vocabulary, not a one-element YAML list, and section 6.1 strips those brackets during
normalisation. Block sequences (`supersedes:` followed by `- a` and `- b` lines) are supported, as
is repeating the key.

---

## Tests

135 tests, including all ninety-eight of the specification's own test vectors.

```bash
node --experimental-strip-types --test validity.test.ts
```

Node 22.6 or newer. On Node 23 and later the flag is unnecessary. With any other toolchain:

```bash
npx tsx --test validity.test.ts
```

The spec vectors are marked as such in the test file: 1 to 11 from version 1.0, 12 to 24 from
version 2.0 with 25 to 32 among them, and the bound value vectors B1 to B66. The B rows are read from section 11.4 of
[the specification](../../spec/2.0.md) at run time, so the table and this file cannot drift apart;
`VALIDITY_SPEC` overrides the path. Any implementation in any language should reproduce all of them;
they are the portable part.

Verified passing on Node v22.11.0 on 2026-12-05: 135 tests, 135 passing.

### Red proof

```bash
node --experimental-strip-types red-proof.ts
```

Every test added for version 2.0 is shown to fail for the defect it guards: vectors 12 to 32,
each of the 66 bound value vectors, the tests of the instant grammar and of the successor window
rule, and the test that `supersedes` is read on every invalid path. [`red-proof.ts`](red-proof.ts) applies a plausible mutation of the
reader to a temporary copy of `validity.ts`, runs each test it names alone, and requires that test
to fail on an assertion; it first requires the whole suite to pass unmutated. Each mutation and the
defect it stands for are listed in the script, which prints them as it runs. CI runs it on every
push.

A sample of the 83 mutations:

| Test | Mutation that turns it red |
|---|---|
| vector 12 | the offset is dropped and the wall clock read as UTC |
| vector 16, B32 to B34 | a date-time without an offset is read as UTC |
| vector 18 | the calendar end of day rule is applied to an instant end |
| vector 22 | `supersedes` is dropped when the window cannot be read, as in 1.0 |
| vector 25 | a successor's `valid_from` is ignored, so it applies before it starts |
| vector 27 | the walk stops at a member whose window does not hold |
| vector 29 | a holding member decides the verdict but the terminal successor is named |
| vector 32 | only the followed chain is searched, so a valid claimant off it is ignored |
| B3, B4, B26 | an extended calendar date must be zero padded |
| B11, B14 | an offset without its colon (`+0100`) is not accepted |
| B21 | the date and the time must both be basic or both extended |
| B35 | `/` is accepted as a separator |
| B39, B40 | a week with no day is read as its Monday |
| B60 | an offset minute of 60 is accepted |
| B64 | week 53 is accepted in a 52 week year |

Verified on Node v22.11.0 on 2026-12-05: 99 of 99 proofs hold, from 83 mutations, and every
row B1 to B66 is among them. A control run with one extra mutation that changes nothing reported
that proof as not red (one fewer than all).
Node 24 prints the spec reporter even when piped, so `red-proof.ts` asks for TAP explicitly;
the same results, 99 of 99 and a control 99 of 100, hold on Node v24.23.0.

### Typecheck

```bash
npx --yes -p typescript@5.7 tsc --noEmit -p tsconfig.json
npm install --no-package-lock
npm run typecheck:test
```

`tsconfig.json` covers `validity.ts` only, because the library has zero dependencies and needs no
ambient types at all. `tsconfig.test.json` extends it and adds `validity.test.ts` and
`red-proof.ts`, which import Node built-in modules (`node:test`, `node:assert`, `node:fs` and
others), so it needs `@types/node`, the one devDependency, which never reaches a consumer of
`validity.ts`. CI runs both checks. `tsconfig.json` sets `"types": []`, so an installed
`@types/node` cannot let `validity.ts` use a Node global such as `process`.

Verified 2026-12-05 with TypeScript 5.7.3 and `@types/node` 22.20.7: both checks clean. A
deliberate type error appended to `validity.test.ts` failed the test check with TS2322 while
`tsconfig.json` still passed.

Verified clean on 2026-08-19 under `strict`, `noUnusedLocals`, `noUnusedParameters` and
`noImplicitOverride` with TypeScript 5.7, and again on 2026-12-05 for version 2.0 with
TypeScript 6.0.3 locally (CI runs 5.7).

---

## Relationship to RE-call

[RE-call](https://github.com/GiulioDER/RE-call) is the Python implementation this vocabulary was
extracted from, and it is the origin of the design notes in the specification's appendix. It goes
considerably further: hybrid retrieval, calibrated abstention, immutable generations, tenancy.

None of that is required to conform, and none of it is here. This file implements the whole
specification and nothing beyond it, which is the point: the vocabulary must be adoptable by
something that is not RE-call, or it is not a specification at all.

The empty window disagreement recorded as appendix note D of the spec is closed: RE-call 0.15.0
reports `invalid_metadata` for it, as this file does.

For the version 2.0 instant form, RE-call's reader (`recall.frontmatter.parse_bound`, in
[RE-call#1630](https://github.com/GiulioDER/RE-call/pull/1630), not yet released as of
2026-12-05) reads the same interpreted bounds as this file for every document of spec section
11.2, and refuses the same two (checked 2026-12-05). On the bound value vectors of section 11.4
the two disagreed on 22 rows when checked the same day against an uncommitted revision of that
branch. This file follows the specification.

RE-call applies the successor window rule of spec section 9.3 since
[RE-call#970](https://github.com/GiulioDER/RE-call/pull/970) (2026-10-22), in
`recall.supersession.successor_path`. Run against the vectors of spec section 11.5 on RE-call
`master` at `b95b914db` (2026-12-05), it agrees on vectors 25 to 29, 31 and 32, and differs on
vector 30: that reader cannot yet read an instant `valid_from`, so it reads `freeze-v2.md`'s window
as unknown, and an unknown window holds at every instant. Its fan-in tie break is scan order where
this file's is `preferClaim`; section 7.3 lets each implementation choose, and vector 32 gives the
same answer under both.

RE-call keeps the `supersedes` edges of a document whose window cannot be read, as spec section 7.4
requires: `recall.supersession.parse_window` reads such a window as unknown, and an unknown window
lets the edge apply at every instant (checked on RE-call `master` at `e1060f350`, 2026-12-05, and
pinned there by `test_w5_a_successor_whose_window_cannot_be_read_still_hides`).
