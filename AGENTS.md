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
bun run test:handshake      # the handshake server in Cloudflare's own runtime; needs wrangler
```

Replay a simulation failure with `SEED=<seed> STEPS=<steps> bun test simulation`. Use temporary
board data for tests.

## Release

Bump `version` in package.json on main, then `git tag v<version> && git push origin v<version>`.
A handshake server serves only builds of ours (release.yml publishes each push's); a Mac running a build of
its own puts it in the handshake server's store with `bun src/relay/app_publish.ts dist --store`.
