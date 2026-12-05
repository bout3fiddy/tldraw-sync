# tldraw-sync

A shared tldraw canvas between an iPad and a local coding agent on your Mac.

<img
  src="docs/images/talk.gif"
  alt="A hand sketches a sign-up flow on the iPad while talking: a person, an envelope, a smiling
  face. The words appear at the bottom as they are said, and the ink they belong to is green. At
  'But what if this link has expired?' the envelope gets circled. The sketch is sent, the agent marks
  the circled part, and draws the flow beside it with a new green step: Send a new one."
/>

Sketch and talk on the iPad while your coding agent works from your Mac. Because strokes and speech
are synced, you can circle part of a diagram, ask a question about it, and the agent knows which
shapes you're referring to. It marks the referenced area and draws its response on the same canvas.

Both you and the agent edit the same board—you can erase its shapes, ask it to clean up yours, or
hit Undo to revert an entire agent edit in one step.

## Interactive diagrams

<img
  src="docs/images/alerts.gif"
  alt="A drawing titled 'What if we get twice the alerts?'. A finger drags the alerts up to 120 an hour
  and a pile of orange dots grows in front of three analysts. Then it drags up the share the AI
  closes, and the pile shrinks until nobody is waiting."
/>

Agents can attach small scripts to standard shapes on the board to create interactive models and
sliders. Tap a diagram to run it; tap the empty canvas to stop it.

## Clickable prototypes

<img
  src="docs/images/room.gif"
  alt="A phone screen drawn on the board. A finger picks the Attic, picks 14:30 and books it. Then the
  Pencil circles the Done button and draws an arrow up to where it should go."
/>

Have an agent draw interactive UI screens so you can tap through flows before writing application
code. To request layout changes, circle an element, draw an arrow to where it should move, and send
the edit.

This also works for general interactive tools—like ranking apartments with weighted sliders or
rearranging a weekly schedule.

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

## Code references

<img
  src="docs/images/code.gif"
  alt="The chat asks where the code checks if the link has expired. The agent's answer has three notes.
  Pressing the first two moves the board to a line in verify_email.ts. Pressing the third moves
  it to that step in the flowchart."
/>

Ask where something happens in your codebase and the agent can place the relevant file on the board
next to your diagram. Clicking annotations in the agent's reply jumps directly to the referenced
line of code or the corresponding shape in your sketch.

Selecting shapes and attaching them to a chat message sends the actual shape data to the agent
rather than a screenshot.

## Multiple agents and boards

<img
  src="docs/images/agents.png"
  alt="Three agents on one board: Builder, Designer and Tester, each with its own badge. The Tester was
  asked to break the sign-up flow and has pinned two notes to it. One is open: 'Pressed five
  times, it sent five emails'."
/>

You can connect multiple agents to the same board (e.g., one to build and one to review/test). Each
gets its own badge, chat thread, and pinned notes on the canvas.

Manage multiple boards from the sidebar; an indicator shows which boards currently have an active
agent running.

<p align="center">
  <img
    width="600"
    src="docs/images/boards.gif"
    alt="The list of boards slides open. Beside Loyalty card and Menu screen a small green plant grows,
    opens its leaves and sways."
  />
</p>

<sub>Note: Demos were recorded in a browser at iPad resolution with overlaid Pencil/touch indicators,
macOS TTS, and pre-recorded agent responses. Real agent turns will take longer.</sub>

The canvas is [tldraw](https://tldraw.dev). The small notice in its corner is theirs.
