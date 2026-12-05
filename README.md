# tldraw-sync

Draw on an iPad. Your coding agent, over on the Mac, draws back.

<img
  src="docs/images/talk.gif"
  alt="A hand sketches a sign-up flow on the iPad while talking: a person, an envelope, a smiling
  face. The words appear at the bottom as they are said, and the ink they belong to is green. At
  'But what if this link has expired?' the envelope gets circled. The sketch is sent, the agent marks
  the circled part, and draws the flow beside it with a new green step: Send a new one."
/>

Hold the pen, talk and sketch. Say "but what if this link has expired?" while you circle the
envelope, and the agent knows which envelope. It marks the part you mean, then draws its answer
next to yours.

I sketch on an iPad with an Apple Pencil while I work with a coding agent on my Mac. This is the
board we share.

It's one drawing, and you both have your hands on it. Rub out an agent's box with your eraser or ask
it to straighten your wobbly one. If you don't like what it did, tap Undo and its whole edit is gone.

## Ask "what if" and get something to play with

<img
  src="docs/images/alerts.gif"
  alt="A drawing titled 'What if we get twice the alerts?'. A finger drags the alerts up to 120 an hour
  and a pile of orange dots grows in front of three analysts. Then it drags up the share the AI
  closes, and the pile shrinks until nobody is waiting."
/>

Twice the alerts? Drag the knob and watch the pile grow. Let the AI close a few more of them and it
melts away.

That's a drawing on the board, made of the same boxes and arrows as the rest. Touch it and it runs.
Tap the empty paper and it stops.

## Use the app before there is one

<img
  src="docs/images/room.gif"
  alt="A phone screen drawn on the board. A finger picks the Attic, picks 14:30 and books it. Then the
  Pencil circles the Done button and draws an arrow up to where it should go."
/>

Have your agent draw the screens, then tap through them. The button's in the wrong place? Circle it,
draw an arrow to where it should go, and send that. Nobody has built a thing yet, so it's a cheap
moment to change your mind.

It doesn't have to be work, either. Pick a flat by dragging what matters to you, or push a full
Tuesday around until the week fits.

<p align="center">
  <img
    width="49%"
    src="docs/images/flat.gif"
    alt="Five flats ranked by three sliders: low rent, daylight, near work. As a finger drags the
    sliders, the flats change places and Park View comes to the top."
  />
  <img
    width="49%"
    src="docs/images/week.gif"
    alt="A week of cards, with Tuesday over its eight hours. A finger drags cards to Thursday and
    Friday, and each day shows how many hours are free."
  />
</p>

## "Where does our code do that?"

<img
  src="docs/images/code.gif"
  alt="The chat asks where the code checks if the link has expired. The agent's answer has three notes.
  Pressing the first two moves the board to a line in verify_email.ts. Pressing the third moves
  it to that step in the flowchart."
/>

Ask, and the file can land on the board next to your sketch. Press a note in the answer and you're
at the line it's about. Press the next one and you're back at your own drawing, at the box where it
happens.

It works the other way round too. Select something, attach it to your message, and the agent gets
those shapes themselves, not a screenshot to squint at.

## Bring more than one

<img
  src="docs/images/agents.png"
  alt="Three agents on one board: Builder, Designer and Tester, each with its own badge. The Tester was
  asked to break the sign-up flow and has pinned two notes to it. One is open: 'Pressed five
  times, it sent five emails'."
/>

Ask one agent to build it and another to break it. Each has its own badge and its own conversation,
and what they have to say sits on the part of the drawing it's about.

Keep a board for everything you've got going. A little plant comes up next to the ones where an
agent is at work.

<p align="center">
  <img
    width="600"
    src="docs/images/boards.gif"
    alt="The list of boards slides open. Beside Loyalty card and Menu screen a small green plant grows,
    opens its leaves and sways."
  />
</p>

<sub>These are the real app on made-up boards, filmed in a browser at iPad size. The Pencil and the
fingertip are painted on, the voice is a Mac's, and the agent's part was prepared, so yours will
need longer to think.</sub>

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
and draw. Your strokes show up on the Mac.

Then tell your coding agent:

> Run `tldraw-sync --help`, link yourself to a board and listen for me there.

That's the whole manual. The help is written for agents and they work out the rest. Any agent that
can run commands on your Mac can join, and how well it draws is up to the one you bring.

Talking takes a little more, because an iPad only lets a secure page use its microphone. You'll need
[Tailscale](https://tailscale.com) to give the board an https address, a
[tldraw licence key](https://tldraw.dev) of your own, and a speech-to-text program on the Mac. Your
agent can help you set those up.

## Before you trust it

- The board runs on your Mac and calls no AI model itself. What you say to your agent goes wherever
  your agent sends things.
- A message carries what you put in it: your words, your voice, the shapes and pictures you attach. A
  linked agent is able to read and change the whole drawing, and is told to do that only when you
  ask. That is an instruction, not a lock.
- A drawing that moves runs a small script an agent wrote. It does nothing until you touch it, and
  then it runs in a sandbox with no network.
- There is no password, and unless you put https in front of it the board speaks plain HTTP. Anyone
  who can reach its address can draw on it and talk to your agent, so keep it on a network you trust
  and don't open its port to the internet.
- Your drawings, chats and the keys that control a board live in the `data` folder of your clone.
  Keep that folder, and any file your agent saves when it links, to yourself.

The canvas is [tldraw](https://tldraw.dev). The small notice in its corner is theirs.
