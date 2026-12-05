# Changelog

Versioning policy is in [CONTRIBUTING.md](CONTRIBUTING.md). In short: a normative rule change is a
major version and must arrive with a test vector.

## 2.0.0 (2026-12-05)

An optional instant form for the two validity bounds, the successor window rule, and the
TypeScript reference implementation updated to both. A major version: every value 1.0 accepts keeps
its meaning, but the successor window rule changes some verdicts of documents that 1.0 accepts.
Section 16.1 of the specification lists every one.

- A successor supersedes its target only while the successor's own window holds at the evaluation
  instant (section 9.3). An expired or not yet valid successor leaves its target as it would be
  without that edge, where 1.0 reported it `superseded`. A chain is followed through every member,
  and the deepest member whose window holds is the successor; a cycle names the first such member in
  walk order; a claimant off the followed chain applies when no member of the chain holds. A window
  that cannot be read holds at every instant (section 7.4). Eight test vectors, 25 to 32
  (section 11.5).

- `valid_from` and `valid_until` accept a date with a time and an offset, such as
  `2026-12-05T00:30:00+01:00` or `2026-12-05T09:00:00Z`, meaning exactly that instant, inclusive at
  both ends. A writer that holds an instant no longer has to cut it to a calendar day.
- Reading is forgiving about form: the ISO 8601 and RFC 3339 spellings that section 5.4 lists are
  read, such as `+0100`, `+01`, `+01:00:30`, a space or `t` as the separator, a time
  without seconds, basic dates and times, week dates, a comma fraction, and `2026-2-1`. Writers
  should still use `2026-12-05` and `2026-12-05T00:30:00+01:00`.
- A date `YYYY-MM-DD` keeps its 1.0 meaning: a UTC day.
- A date-time without an offset is `invalid_metadata`. Reading it as UTC is the defect this version
  closes.
- No setting may change the zone in which a value is read.
- Conformance for the instant form, and how a 1.0 implementation treats it (section 10.1).
- Ten test vectors, 12 to 21: offsets ahead of and behind UTC, `Z`, a refused date-time without an
  offset, an inclusive instant end, a mixed window, a daylight saving change, and an empty window
  built from instants.
- The `supersedes` declarations of a document whose window cannot be read still apply (section
  7.4). Version 1.0 left this unstated, and its TypeScript reference dropped them, so the document
  being replaced was reported `ok`. An unreadable window now decides only its own document's
  verdict. Three test vectors, 22 to 24 (section 11.3).
- 66 bound value vectors, B1 to B66 (section 11.4): every accepted spelling with its UTC instant,
  and every refused one with its reason.
- Appendix note C rewritten with the case that prompted this version, note D marked closed (RE-call
  0.15.0), note F added.
- TypeScript reference: `parseValidityDate` reads the whole grammar; `readValidity` keeps
  `supersedes` when the window cannot be read; `buildGraph` records every document's window and
  `terminalSuccessor` takes the evaluation instant and applies the successor window rule; 135
  tests, the B rows read from the specification itself; `red-proof.ts` shows each new test failing
  under a mutation of the reader (99 proofs from 83 mutations), and CI runs it.
- CI now typechecks `validity.test.ts` and `red-proof.ts` too, under `tsconfig.test.json` with
  `@types/node` as the only devDependency; `validity.ts` keeps zero runtime dependencies.

## 1.0.0 — 2026-08-19

Initial specification, and the TypeScript reference implementation.

- Three properties: `valid_from`, `valid_until`, `supersedes`.
- Reference resolution: forgiving about form, strict about ambiguity.
- Supersession graph: chains, cycles, self-claims, fan-in, ambiguous targets.
- Two time axes: valid time declared by the author, transaction time observed by the system.
- Seven verdicts with a defined precedence.
- Three conformance levels.
- Eleven test vectors.
