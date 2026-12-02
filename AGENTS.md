# Working on tldraw-sync

Behavior lives in code, examples in CLI help, invariants in tests. The README is for people trying
the board. Don't add design or status documents.

- Persist before acknowledging. Reject bad input without mutating anything. Guard writes against
  stale versions.
- Nothing an agent or a drawing supplies is authority. A script on a shape is data until the person
  at a screen starts it, and then runs sandboxed. The app calls no model.
- A board link grants chat, never host control. Keep control credentials private and on loopback.
- Keep the interface text-minimal, and give icon-only controls accessible names.
- When a bug escapes, add a regression at the boundary that missed it. For visual defects, look at
  the rendered board, not just its records.
- [Tiger Style](TIGER_STYLE.md) is the house style. Use judgment; it is not a checklist.

For product changes run `bun test`, `bun run typecheck`, `bun run simulate` and
`bun run test:browser` (builds the app; on a cold host,
`bunx playwright install chromium --only-shell`). Replay a simulation failure with the printed
`SEED=<seed> STEPS=<steps> bun test simulation`. Use temporary board data for tests.
