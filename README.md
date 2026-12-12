<p align="center">
  <a href="https://tldraw-sync.com">
    <img src="site/media/logo.svg" width="64" height="64" alt="tldraw-sync logo" />
  </a>
</p>

<h1 align="center">tldraw-sync</h1>

<p align="center">
  <strong>Some ideas don’t fit in a text box.</strong><br />
  A shared whiteboard where you and your AI think together.<br />
  Sketch, circle, and talk out loud on any tablet or phone — your coding agent answers right on the board.
</p>

<p align="center">
  <a href="https://tldraw-sync.com"><strong>Website</strong></a> ·
  <a href="https://tldraw-sync.com/docs/"><strong>Docs</strong></a> ·
  <a href="https://tldraw-sync.com/media/film/promo.mp4"><strong>Watch the 77s film</strong></a>
</p>

<p align="center">
  <a href="https://tldraw-sync.com/media/film/promo.mp4">
    <img src="site/media/film/loop.webp" width="760" alt="Watch the 77-second tldraw-sync film: sketch and talk on a tablet or phone while your agent draws back on the same board." />
  </a>
  <br />
  <sub><a href="https://tldraw-sync.com/media/film/promo.mp4">▶ Watch the 77-second film (with sound)</a></sub>
</p>

```sh
curl -fsSL https://tldraw-sync.com/install | sh
```

> **Free and local.** Runs on macOS or Linux. Works with **Claude Code**, **Codex (ChatGPT)**, and **Antigravity**. Open on any tablet or phone by scanning the QR code it prints.

---

## How it works

<table>
  <tr>
    <td align="center" width="33%">
      <img src="site/media/panels/panel1.webp" alt="Sketching a sign-up flow with a finger while talking" /><br />
      <sub><strong>1.</strong> Sketch and talk out loud</sub>
    </td>
    <td align="center" width="33%">
      <img src="site/media/panels/panel3.webp" alt="Tapping an envelope shape and asking what happens if the link expires" /><br />
      <sub><strong>2.</strong> Tap any shape and ask</sub>
    </td>
    <td align="center" width="33%">
      <img src="site/media/panels/panel5.webp" alt="Agent draws the updated flow directly under the sketch" /><br />
      <sub><strong>3.</strong> Agent reads the shapes and draws back</sub>
    </td>
  </tr>
</table>

Speech is transcribed locally and linked to the shapes you drew or pointed at. Your agent receives structured shape records rather than screenshots, edits the same canvas, and every agent edit can be reverted in one step with **Undo**.

---

## Drawings that work

Agents can attach sandboxed scripts to regular shapes to build live simulations, clickable UI prototypes, planners, and code-linked diagrams.

<table>
  <tr>
    <td align="center" width="33%">
      <a href="https://tldraw-sync.com/docs/interactive">
        <img src="site/media/boards/alerts.webp" alt="Interactive alert queue simulation with sliders" />
      </a><br />
      <sub>“what if we get twice the alerts?”</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://tldraw-sync.com/docs/interactive">
        <img src="site/media/boards/proto.webp" alt="Clickable room-booking UI prototype" />
      </a><br />
      <sub>“mock up room booking, so I can tap through it”</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://tldraw-sync.com/docs/code-references">
        <img src="site/media/boards/code.webp" alt="Source code placed on the canvas with pinned line comments" />
      </a><br />
      <sub>“where do we check if the link has expired?”</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="https://tldraw-sync.com/docs/interactive">
        <img src="site/media/boards/choose.webp" alt="Apartment ranker with weighted sliders" />
      </a><br />
      <sub>“help me choose a flat”</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://tldraw-sync.com/docs/interactive">
        <img src="site/media/boards/week.webp" alt="Draggable weekly schedule board" />
      </a><br />
      <sub>“Tuesday’s too full”</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://tldraw-sync.com/docs/interactive">
        <img src="site/media/boards/slides.webp" alt="Slides laid out on the whiteboard" />
      </a><br />
      <sub>“turn this into a talk”</sub>
    </td>
  </tr>
</table>

---

## Multiple agents & projects

Run several agents on the same board—each with its own badge, thread, and pinned comments—and organize boards into nested projects across work and life.

<table>
  <tr>
    <td align="center" width="68%">
      <img src="site/media/stories/crew.webp" alt="Multiple agents collaborating on one board with pinned comments" /><br />
      <sub>Agents can ask each other and pin notes directly to shapes</sub>
    </td>
    <td align="center" width="32%">
      <img src="site/media/stories/plant-card.webp" alt="Green plant indicator showing an active agent on a board" /><br />
      <sub>Live indicator where an agent is working</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="site/media/lives/all.webp" width="31%" alt="Board list grouped into projects" />
  <img src="site/media/lives/work.webp" width="31%" alt="Nested projects under Work" />
  <img src="site/media/lives/family.webp" width="31%" alt="Filtered project view for Family" />
</p>

---

## On your phone too

<p align="center">
  <img src="site/media/phone/draw.webp" width="31%" alt="Drawing with a finger on a phone" />
  <img src="site/media/phone/half.webp" width="31%" alt="Half-height chat drawer over the canvas on a phone" />
  <img src="site/media/phone/chat.webp" width="31%" alt="Full chat thread on a phone" />
</p>

---

## Documentation

Full guides, architecture diagrams, security model, and CLI reference live at **[tldraw-sync.com/docs](https://tldraw-sync.com/docs/)**:

| Topic | Link |
| --- | --- |
| **Get started** | [Installation](https://tldraw-sync.com/docs/installation) · [Pair a device](https://tldraw-sync.com/docs/pairing) · [Start an agent](https://tldraw-sync.com/docs/agents) |
| **Guides** | [Talk while you sketch](https://tldraw-sync.com/docs/sketch-and-talk) · [Interactive drawings](https://tldraw-sync.com/docs/interactive) · [Code references](https://tldraw-sync.com/docs/code-references) · [Several agents](https://tldraw-sync.com/docs/several-agents) |
| **Reference** | [CLI reference](https://tldraw-sync.com/docs/cli) · [agents.toml](https://tldraw-sync.com/docs/agents-toml) · [Connect your own agent](https://tldraw-sync.com/docs/your-own-agent) |
| **Internals** | [Architecture](https://tldraw-sync.com/docs/architecture) · [Security](https://tldraw-sync.com/docs/security) |

---

Built on the [tldraw SDK](https://tldraw.dev).
