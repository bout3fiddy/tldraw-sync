# tldraw-sync

I sketch on an iPad with an Apple Pencil while I work with a coding agent on my Mac. This board lets
the agent see the sketch and draw back on it.

<img
  src="docs/images/ipad-one-canvas.png"
  alt="A shared drawing on the iPad canvas."
/>

Chat sends only your words by default. To share part of a drawing, tap the active pen or eraser to
put it down, select the shapes, then open Chat and tap **Attach selection**. Check the count, or tap
**Remove attachment** to start over. You can send the selection with or without words. The agent
gets those shape records, not a picture of the board. If a shape changes before Send, remove the
attachment and select it again. Each attachment can contain up to 16 shapes and 12 KiB of records.

## Try it

You need a Mac with [Bun](https://bun.sh) and an iPad that can reach it.

```sh
git clone https://github.com/bout3fiddy/tldraw-sync.git
cd tldraw-sync
bun install
bun link
tldraw-sync start
```

The board opens in a browser on the Mac. Tap the QR icon at the top right, scan it with the iPad
camera and draw.

To share the whole drawing separately, explicitly ask a command-running agent to fetch a PNG of that
board. `tldraw-sync fetch --help` explains how. Chat attachments do not authorize that fetch.

To chat, run `/start_whiteboard` in a pih session and leave its Mac page open. Open that board’s
link on the iPad, or scan its QR: anyone who can open the link can read the chat and send to the
agent. Switch boards from **Boards**; each drawing and chat stays on its board.

You and the agent edit the same shapes, and one tap on Undo can take back an agent edit. A linked
session keeps its existing board and private binding.

Hosts can move between boards only from the Mac terminal. Use `tldraw-sync whiteboard-inspect` to
review the move, then `tldraw-sync whiteboard-attach` to confirm it and save the private replacement
binding. Run either command with `--help` for its arguments. Keep `takeover.key` in the Mac’s board
data folder private: a board link or an ordinary host binding cannot authorize a move.

For a command-running agent, `tldraw-sync whiteboard-directives --json` prints the versioned
argument lists, including how to listen for one request with a deadline.

The bound Mac agent can also send a message without waiting for a request. Generate a key once for
that message, then send it to the board’s chat:

```sh
key=$(bun -e 'console.log(Bun.randomUUIDv7())')
tldraw-sync whiteboard-say --binding "$binding" --idempotency-key "$key" \
  --message 'Ready to review.'
```

Keep the key before sending. If confirmation is lost, repeat only the send command with the same
binding, key and exact words. Don’t generate a new key for a retry. The board keeps the latest 64
standalone messages and refuses expired keys. This sends text only; it doesn’t change the drawing or
complete a request. Use `whiteboard-ack` for a reply to an event.

### Daemon wake (local operator only)

`whiteboard-wake enable --binding <file> --codex-thread <uuid>` reserves a linked board for one
receiver. Run it on the Mac with `tldraw-sync`; use `whiteboard-wake status --binding <file>` to see
its thread, oldest pending event, last confirmed handoff time and last error. A board link or
binding alone cannot register a receiver. Close the ordinary listener and finish any exposed
requests first.

**Live delivery to a personal Codex thread is unsupported.** There is no verified isolated,
idle-only resume mode. Registration is not delivery: the daemon does not launch Codex or fall back
to another model. A pending request stays on the board. Only the offline test receiver demonstrates
the reply path. Use `whiteboard-wake disable --binding <file>` to return to poll/listen. If status
says `uncertain`, reconcile with the receiver before disabling: disable closes that request as
failed rather than risk a second turn. Deleting or reassigning the board revokes its registration.

## Privacy

The board runs on your Mac and doesn't call a model. It serves plain HTTP with no password: anyone
who can reach a board can draw on it and chat with its agent. Use it on a network you trust and
don't forward its port. Over Tailscale, the iPad can reach it from elsewhere if your tailnet allows
the port. Anything you send to an agent goes to that agent's model provider.
