# Working on tldraw-sync

- [Tiger Style](TIGER_STYLE.md) is the house style. Use judgment; it is not a checklist.
- When a bug escapes, add a regression test at the boundary that missed it. For visual bugs, look at
  the rendered board.
- Keep the interface text-minimal; icon-only controls get accessible names.
- Keep this file and agent memory small.

## Test

Agents share one computer, so the whole gate runs on GitHub, not here.

- While you work, run only the tests of what you changed: `bun test <file>`,
  `bunx playwright test tests/<journey>.e2e.ts` (after `bun run build`), `bun run typecheck`.
- When the work is committed on a branch, `bun run gate` pushes it and waits while GitHub runs
  everything at once on Linux and a Mac: unit, typecheck, simulation, the handshake server, every
  journey. It prints what failed and exits 0 only when all passed. Merge to main only what passed.
- After a push to main, `bun run gate main` says how main stands. Check it before you say you are
  done, and tell the person when main is failing.
- Do not run the whole unit suite, the 1000 seeds or every journey here. Browser runs on this
  computer wait for one another (tests/browser_queue.ts), so a long one holds everyone up.

```
bun test <file>
bun run typecheck
bun run gate            # the whole gate, on GitHub
bun run gate main       # how main stands
```

Replay a simulation failure with `SEED=<seed> STEPS=<steps> bun test simulation`. Use temporary
board data for tests. A cold host needs `bunx playwright install chromium --only-shell`.

## Release

Bump `version` in package.json on main, then `git tag v<version> && git push origin v<version>`.
A handshake server serves only builds of ours (release.yml publishes each push's); a Mac running a build of
its own puts it in the handshake server's store with `bun src/relay/app_publish.ts dist --store`.
