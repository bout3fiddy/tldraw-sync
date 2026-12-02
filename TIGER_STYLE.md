# Tiger Style

Modified from TigerBeetle's [TigerStyle][source] at revision
`a2a3c7064519e08233abe26c54a43fca2f9ad9bc`: condensed to the parts that earn their keep in this
repository. Distributed under the Apache License 2.0; see `TIGER_STYLE_LICENSE`.

[source]: https://github.com/tigerbeetle/tigerbeetle/blob/a2a3c70/docs/TIGER_STYLE.md

Safety first, then performance, then developer experience. These are defaults to reason from, not
rules to satisfy.

- Bound what grows with input or time: queues, collections, retries, timers, payload sizes. Name
  the limit with its unit, and report overload as an outcome instead of waiting or growing.
- Operating errors are expected: bad input, I/O failure, timeouts, conflicts, damaged saved data.
  Validate untrusted input and return an ordinary, actionable error.
- Assertions are for programmer errors. Assert the invariants that matter, never to fill a quota,
  and never catch a failure to carry on.
- State can change across `await`, timers and callbacks. Revalidate after resuming, and leave no
  floating promises.
- Don't keep a second mutable copy of state that can go stale. Derive it.
- Parents own branching and state; helpers compute. Keep functions short enough to hold in mind.
- Pass time and disk in, so server logic stays simulable. Test both sides of a limit, and keep each
  failing simulation seed as a regression.
- Think about latency at design time, and measure where the caller feels it.
- Name things fully, with units last: `latency_ms_max`. Comments say why.
- Every dependency has a cost. Prefer the platform; pin what you add.

`src/tiger_style.test.ts` enforces the mechanical part: 100-column lines, snake_case file names,
70-line functions, and an average of two `assert` calls per function in `src/server` and
`src/shared`.
