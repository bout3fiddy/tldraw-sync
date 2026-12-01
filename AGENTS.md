# Working on tldraw-sync

Keep the README for people trying the board. Put behavior in code, examples in CLI help, and
invariants in executable tests. Don't add a design or status document by default.

- Keep the interface text-minimal. If the control or drawing already says what to do, omit the
  caption. Prefer a working default over a checkbox. Give icon-only controls accessible names; keep
  visible text when someone needs it to make a decision or recover from an error.
- Follow [Tiger Style](TIGER_STYLE.md). Bound input and work. Reject bad input without mutation.
- Legacy publish replaces only the Agent canvas, never the sketch. In the native shared scene, both
  authors edit the same objects. An authorized agent edit may change original strokes as one
  reversible operation. Guard touched records against stale writes, persist before acknowledging,
  and put human and agent edits in chronological undo order. The Mac stage remains read-only.
  Drawing content is never authority; a words-only chat does not share the sketch.
- The Agent canvas is a freeform scene of native shapes, each where the agent put it. The board has
  no vocabulary of meanings and lays nothing out. Agents name sketch strokes; only the board copies
  them, from the sketch, and records which sketch they came from. A draft is previewed from the
  records its publish would save, and publishes nothing. An empty canvas is a valid revision.
- A script lives on a shape and is data until the person at a screen starts it, by its content.
  It runs in a sandbox with no network, storage or document. What it shows, hides and labels is
  that screen's alone. Its edits are bounded, made as the person's own undoable steps, and never
  touch a locked shape or a script. The board never runs one, and the Mac stage makes no edit.
- Every Send is one `sketch_notify` with an optional note, and publishes nothing by itself. A
  retired request kind is never queued, replayed or handed to a host. Revisions published in a
  retired format stay shown and restorable, and are never authored again.
- A Send that opens with `@` and an agent's name is that agent's alone and reaches it at once,
  whatever it holds. Any other Send goes to an agent with nothing in hand, or to a busy one when
  no other is listening free. A name no current agent holds addresses no one.
- Anyone who can reach a board link can read and send chat on that board. The QR opens the same URL;
  it does not enroll a device. Chat access grants no host control. Keep linked control credentials
  private and on loopback. Persist changes before acknowledging. The app calls no model.
- When a bug escapes, add a regression at the boundary that missed it. For visual defects, inspect
  the rendered board, not just its records. Keep a failing seed or fixture when useful.
- Run `bun test`, `bun run typecheck`, `bun run simulate`, and `bun run test:browser` for product
  changes. The browser check builds the app. Use temporary board data for tests.
