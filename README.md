# tldraw-sync

Draw on an iPad. Your coding agent, over on the Mac, draws back.

Say you're roughing out a sign-up flow: three boxes, two wobbly arrows. You circle the middle box,
scrawl a question mark next to it and ask in the chat what happens if the email link expires. The
agent lays the flow out properly beside your sketch, adds a "Resend link" branch for the case you
asked about, and runs a dashed arrow back to your circle.

<img
  src="docs/images/ipad-one-canvas.png"
  alt="The board on an iPad. On the left, a pencil sketch: three boxes joined by squiggly arrows,
  the middle box circled, a question mark beside it. On the right, the agent's flowchart, titled
  Sign-up flow: Sign up, Verify email, then the question Link expired?, which leads to Resend link
  for yes and Welcome for no. A dashed arrow labelled 'your ?' runs from that question back to the
  circled box. Pen, eraser, undo and redo sit at the left edge, a Chat button at the top right."
/>

_A demo board. Pencil on the left, agent on the right._

I sketch on an iPad with an Apple Pencil while I work with a coding agent on my Mac. This is the
board we share.

There is one shared drawing. Send a question and the agent takes it. With several agents on a
board, each has its own conversation in the chat: choose one at the top, and what you write goes to
it. If that agent is not ready, the question waits on the board. Only the agent that took a
question can answer it.

Rub out an agent's box with your eraser or ask it to straighten your wobbly one. If you don't like
what it did, tap Undo and its whole edit is gone.

When you want to point at something, select it and attach it to your message. The agent gets those
shapes themselves, not a screenshot to squint at.

## Try it

You need a Mac with [Bun](https://bun.sh), and an iPad with an Apple Pencil on the same Wi-Fi.

```sh
git clone https://github.com/bout3fiddy/tldraw-sync.git
cd tldraw-sync
bun install
bun link
tldraw-sync start
```

The board opens in your browser and a QR code prints in the terminal. Scan it with the iPad camera
and draw. Your strokes show up on the Mac. The Mac page only watches: the drawing happens on the
iPad.

## Bring your agent

The board has no AI of its own, so how well it draws is up to the agent you bring. It talks to
agents through its command line, so any agent that can run commands on your Mac can join. Ask yours
to run `tldraw-sync --help` and link itself to a board. The help is written for agents and covers
the rest: hearing your messages, answering them, reading the shapes you attach, drawing.

An agent can start a board or join one you're already using. Open the same board on the iPad, from
**Boards** or from the QR icon at the top right of the Mac page, then tap **Chat**.

To point at part of the drawing, tap the pen again to put it down, select the shapes, then open Chat
and tap **Attach selection**.

## Before you trust it

- The board runs on your Mac and calls no AI model itself. What you say to your agent goes wherever
  your agent sends things.
- A message carries your words, plus any shapes you attached. Not a screenshot, not the rest of the
  board. A linked agent is able to read and change the whole drawing, and is told to do that only
  when you ask. That is an instruction, not a lock.
- There is no password, and the board speaks plain HTTP. Anyone who can reach its address can draw
  on it and talk to your agent, so keep it on a network you trust and don't open its port to the
  internet. Over Tailscale, the iPad can reach it from wherever your tailnet allows.
- Your drawings, chats and the keys that control a board live in the `data` folder of your clone.
  Keep that folder, and any file your agent saves when it links, to yourself.

Everything else is in `tldraw-sync --help`: more boards, saving a drawing as a PNG, stopping the
board.

The canvas is [tldraw](https://tldraw.dev). The small notice in its corner is theirs.
