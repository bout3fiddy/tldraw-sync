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

To move a host to another board, select the destination on the local Mac stage and choose **Move a
host here**. Enter the incoming host id and select `takeover.key` from the Mac’s board data folder
(`BOARD_DATA_DIR`, normally `data/`). Inspect the consequences, then confirm or cancel. The stage
shows where the private replacement binding is saved. Keep the operator key private: a visitor with
the board link or an ordinary host binding cannot authorize a move.

From a terminal, use `tldraw-sync whiteboard-inspect --help` and `whiteboard-attach --help` instead.
Either route works on its own. For a command-running agent,
`tldraw-sync whiteboard-directives --json` prints the versioned argument lists, including how to
listen for one request with a deadline.

## Privacy

The board runs on your Mac and doesn't call a model. It serves plain HTTP with no password: anyone
who can reach a board can draw on it and chat with its agent. Use it on a network you trust and
don't forward its port. Over Tailscale, the iPad can reach it from elsewhere if your tailnet allows
the port. Anything you send to an agent goes to that agent's model provider.
