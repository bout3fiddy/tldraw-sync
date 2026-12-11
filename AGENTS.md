# Working on tldraw-sync

- [Tiger Style](TIGER_STYLE.md) is the house style. Use judgment; it is not a checklist.
- When a bug escapes, add a regression test at the boundary that missed it. For visual bugs, look at
  the rendered board.
- Keep the interface text-minimal; icon-only controls get accessible names.
- Type: the font says who is speaking (`src/client/type.css`). Ask for a role,
  `font: var(--text-body)`, never a typeface or a size. The serif is only for what waits on the
  person. `type.test.ts` holds it.
- Keep this file and agent memory small.

## Test

Agents share one computer, so the whole gate runs on GitHub, not here.

- While you work, run only the tests of what you changed: `bun test <file>`,
  `bunx playwright test tests/<journey>.e2e.ts` (after `bun run build`), `bun run typecheck`.
- When the work is committed on a branch, `bun run gate` pushes it and waits while GitHub runs
  everything Linux can at once: unit, typecheck, simulation, the handshake server, every journey
  in Chromium. A branch that changed only words or `src/dev` runs the unit tests alone, and one
  that changed only the landing page or the docs adds the site's journey
  (`src/dev/gate_scope.ts`). It prints what failed and exits 0 only when all passed. Merge to
  main only what passed.
- Main runs those and the Mac's (unit, the iPad's journeys in WebKit), one run at a time: commits
  pushed while one runs are tested together, as the newest. After a push to main,
  `bun run gate main` says how main stands. Check it before you say you are done, and tell the
  person when main is failing; when a run that held several commits fails, find which it was.
- A Mac for a branch, only when chasing what fails on a Mac:
  `gh workflow run gate.yml --ref <branch> -f mac=true`.
- Wait for a run with `bun run gate`, not `gh run watch`: every agent shares one GitHub account's
  5,000 requests an hour, and `watch` asks every three seconds.
- Do not run the whole unit suite, the 1000 seeds or every journey here. Browser runs on this
  computer wait for one another (tests/browser_queue.ts), so a long one holds everyone up.

```
bun test <file>
bun run typecheck
bun run gate            # this branch on GitHub, Linux's tests
bun run gate main       # how main stands
```

Replay a simulation failure with `SEED=<seed> STEPS=<steps> bun test simulation`. Use temporary
board data for tests. A cold host needs `bunx playwright install chromium --only-shell`.
The Linux VM holds 6 GB while it runs: `limactl stop tsl` when your Linux run is done.

## Flags

A feature still in doubt is behind a flag: one line in `src/shared/features.ts` naming its routes,
commands and places. It is closed at the four gates named there, never by a check at each use.

- Put something new a person would see or use behind a flag, off, until they say it is finished,
  and say so in your answer. No flag for fixes, refactors or changes to what already exists.
- Only the person's word switches a flag on for everyone, or ends it: kept (take the line away)
  or dropped (take the line, and the code the failing build then points to).
- `tldraw-sync feature-list` says how each stands; tell the person of one past its day.
  `feature-on` and `feature-off --name <feature>` switch this computer only.
- Each flag has a journey that switches it off and finds nothing of it (tests/packs.e2e.ts).

## Release

`bun run release patch|minor|major` (`--dry-run` shows what it would be) puts the number on main,
waits for the whole gate to pass on it, then pushes the tag `v<version>` with its notes, which
GitHub builds and publishes as what https://tldraw-sync.com/install installs. A commit the gate
did not pass is never released.

You decide whether to release, once your work is on main and `bun run gate main` passes:

- patch, now, when you fixed what someone installing today would meet: an install that fails,
  lost data, a security hole, a board that does not start. Add `--urgent` when one went out today.
- minor, when something the person asked for is finished, works end to end, and they have said
  it is done.
- Not for work in progress, refactors, tests, docs, or anything behind an unfinished feature.
- Never major without the person's word.
- One release a day: the command refuses a second unless it is `--urgent`.

Tell the person what you released and why, in one line.

A handshake server serves only builds of ours (release.yml publishes each push's); a Mac running
a build of its own puts it in the handshake server's store with
`bun src/relay/app_publish.ts dist --store`.
