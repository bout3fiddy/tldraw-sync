# tldraw-sync

I sketch on an iPad with an Apple Pencil while I work with a coding agent on my Mac. This board lets
the agent see the sketch and draw back on it.

<img
  src="docs/images/ipad-add-sketch.png"
  alt="iPad chat beside a sketch of a sign-up flow, with the sketch added to the message."
/>

Here I drew sign up, verify email and welcome, then asked what happens if the link expires. The
agent answered in the chat and drew the flow back with a resend path. A message carries only your
words unless you tap the sketch icon beside it. The Mac shows the same board and chat.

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

Any agent that can run commands can look at the drawing: ask it to read `tldraw-sync --help`, and it
will fetch a PNG when you mention your sketch.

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
