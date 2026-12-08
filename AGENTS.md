# Working on tldraw-sync

- [Tiger Style](TIGER_STYLE.md) is the house style. Use judgment; it is not a checklist.
- When a bug escapes, add a regression test at the boundary that missed it. For visual bugs, look at
  the rendered board.
- Keep the interface text-minimal; icon-only controls get accessible names.
- Keep this file and agent memory small.

## Test

```
bun test
bun run typecheck
bun run simulate
bun run test:browser   # cold host: bunx playwright install chromium --only-shell
bun run test:door      # the door in Cloudflare's own runtime; needs wrangler
```

Replay a simulation failure with `SEED=<seed> STEPS=<steps> bun test simulation`. Use temporary
board data for tests.
