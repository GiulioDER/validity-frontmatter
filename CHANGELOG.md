# Changelog

Versioning policy is in [CONTRIBUTING.md](CONTRIBUTING.md). In short: a normative rule change is a
major version and must arrive with a test vector.

## 1.1.0 (2026-12-05)

An optional instant form for the two validity bounds, and the TypeScript reference implementation
updated to it. A minor version: every value 1.0 accepts keeps its meaning and its verdict.

- `valid_from` and `valid_until` accept an RFC 3339 instant with its offset, such as
  `2026-12-05T00:30:00+01:00` or `2026-12-05T09:00:00Z`, meaning exactly that instant, inclusive at
  both ends. A writer that holds an instant no longer has to cut it to a calendar day.
- A calendar date `YYYY-MM-DD` keeps its 1.0 meaning: a UTC day.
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
- Appendix note C rewritten with the case that prompted this version, note D marked closed (RE-call
  0.15.0), note F added.
- TypeScript reference: `parseValidityDate` reads both forms; `readValidity` keeps `supersedes`
  when the window cannot be read; 58 tests; `red-proof.ts` shows each new test failing under a
  mutation of the reader, and CI runs it.

## 1.0.0 — 2026-08-19

Initial specification, and the TypeScript reference implementation.

- Three properties: `valid_from`, `valid_until`, `supersedes`.
- Reference resolution: forgiving about form, strict about ambiguity.
- Supersession graph: chains, cycles, self-claims, fan-in, ambiguous targets.
- Two time axes: valid time declared by the author, transaction time observed by the system.
- Seven verdicts with a defined precedence.
- Three conformance levels.
- Eleven test vectors.
