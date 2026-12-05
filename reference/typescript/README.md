# Validity Frontmatter, TypeScript reference implementation

A complete, dependency-free implementation of
[Validity Frontmatter 1.1](../../spec/1.1.md), in one file.

**MIT licensed.** Copy [`validity.ts`](validity.ts) into your project. There is nothing to install,
nothing to configure, and no build step required beyond whatever already compiles your TypeScript.

| | |
|---|---|
| **Conformance** | Version 1.1, Level 3 (bi-temporal evaluator) |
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
One bound, in either form of spec section 5.4. A calendar date `YYYY-MM-DD` is a UTC day: its
first millisecond, or with `end` its last. An instant such as `2026-12-05T00:30:00+01:00` or
`2026-12-05T09:00:00Z` is exactly that instant, inclusive, whichever bound it is. Throws on anything
else, including `2026-2-1`, `2026-02-30`, `+0100` without its colon, and above all a date-time
without an offset, which is never read as UTC.

### Resolution and the graph (Levels 1 and 2)

```ts
resolutionKey(reference: string): string
buildGraph(documents: readonly ValidityDocument[]): SupersessionGraph
terminalSuccessor(id: string, graph: SupersessionGraph, knownAsOf?: Date | null): string | null
```

`buildGraph` returns `claims`, plus three diagnostic collections worth surfacing to the author:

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

58 tests, including all twenty-four of the specification's own test vectors.

```bash
node --experimental-strip-types --test validity.test.ts
```

Node 22.6 or newer. On Node 23 and later the flag is unnecessary. With any other toolchain:

```bash
npx tsx --test validity.test.ts
```

The spec vectors are the first blocks of the test file and are marked as such: 1 to 11 from
version 1.0, 12 to 24 from version 1.1. Any implementation in any language should reproduce them;
they are the portable part.

Verified passing on Node v22.11.0 on 2026-12-05: 58 tests, 58 passing.

### Red proof

```bash
node --experimental-strip-types red-proof.ts
```

Every test added for version 1.1 (the thirteen vectors, six tests of the instant grammar and one of
the edges of an unreadable document) is shown to fail for the defect it guards. [`red-proof.ts`](red-proof.ts) applies one plausible mutation per
test to a temporary copy of `validity.ts`, runs that test alone, and requires it to fail on an
assertion; it first requires every one of them to pass unmutated. CI runs it on every push.

| Test | Mutation that turns it red |
|---|---|
| vector 12 | the offset is dropped and the wall clock read as UTC |
| vector 13 | an instant is cut to its UTC calendar day |
| vector 14 | the sign of the offset is inverted |
| vector 15 | `Z` is not accepted as an offset |
| vector 16 | the offset is optional, so a date-time without one is read as UTC |
| vector 17 | an instant end is exclusive |
| vector 18 | the calendar end of day rule is applied to an instant end |
| vector 19 | an instant end is read as the end of its written date |
| vector 20 | the offset is dropped, so the bounds order by wall clock |
| vector 21 | the window is compared on the written text, not on instants |
| vector 22 | `supersedes` is dropped when the window cannot be read, as in 1.0 |
| vector 23 | an unparseable `valid_from` is ignored as if undeclared |
| vector 24 | `supersedes` is dropped when the window is empty, as in 1.0 |
| `supersedes` on every invalid path | `supersedes` is dropped when the window cannot be read |
| fraction length and `-00:00` | a short fraction is read as whole milliseconds |
| finer fraction never widens | a start is truncated |
| crossing a day in UTC | the offset moves the clock but the written date is kept |
| one RFC 3339 spelling | an offset without its colon (`+0100`) is accepted |
| refusal names the offset | a date-time without an offset gets the generic refusal |
| quoted instant | double quotes are not unwrapped |

Verified on Node v22.11.0 on 2026-12-05: 20 of 20 proofs hold. A control run with one mutation
replaced by a no-op reported that proof as not red (16 proofs: 15 of 16; 20 proofs, vector 22 as
the no-op: 19 of 20).

### Typecheck

```bash
npx --yes -p typescript@5.7 tsc --noEmit -p tsconfig.json
```

`tsconfig.json` covers `validity.ts` only, because the library has zero dependencies and needs no
ambient types at all. The test file imports `node:test` and `node:assert`, so add `@types/node` and
put it in `include` if you want it checked too.

Verified clean on 2026-08-19 under `strict`, `noUnusedLocals`, `noUnusedParameters` and
`noImplicitOverride` with TypeScript 5.7, and again on 2026-12-05 for version 1.1 with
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

For the version 1.1 instant form, RE-call's reader (`recall.frontmatter.parse_bound`, in
[RE-call#1630](https://github.com/GiulioDER/RE-call/pull/1630), not yet released as of
2026-12-05) reads the same interpreted bounds as this file for every document of spec section
11.2, and refuses the same two (checked 2026-12-05). It accepts more spellings than spec section
5.4 does, for example `+0100` and a space in place of `T`. A document using one of them is read by
RE-call and is `invalid_metadata` here. This file follows the specification.

RE-call keeps the `supersedes` edges of a document whose window cannot be read, as spec section 7.4
requires: `recall.supersession.parse_window` reads such a window as unknown, and an unknown window
lets the edge apply at every instant (checked on RE-call `master` at `e1060f350`, 2026-12-05, and
pinned there by `test_w5_a_successor_whose_window_cannot_be_read_still_hides`).
