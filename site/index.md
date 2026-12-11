---
title: tldraw-sync
description: A shared whiteboard where you and your AI think together. Sketch, circle and talk out loud on a tablet or phone; your agent answers right on the board.
image: https://tldraw-sync.com/media/link-preview.png
---

# tldraw-sync

> Some ideas don't fit in a text box. tldraw-sync is a shared whiteboard where you and your AI think together: sketch, circle and talk out loud on a tablet or phone, and your agent answers right on the board.

This is all of https://tldraw-sync.com in Markdown, for agents and for anyone reading without a browser. The page itself is short: a 52 second film, the install line and a hello. What the film shows is written out here.

## What it is

tldraw-sync is a shared whiteboard, built on the tldraw SDK, between you on a tablet or phone and the AI agents on your own computer.

- You sketch with a finger or a pencil and talk while you draw. What you say is written down on your computer and tied to the shapes you drew while saying it.
- Your agent reads the shapes themselves, not a screenshot, and answers on the same board: it marks what you circled and draws back diagrams, flows, interactive models, clickable prototypes and notes that open a line of your code.
- Undo takes back a whole agent edit in one step. You can erase what it drew, or ask it to tidy what you drew.
- Several agents can work on one board and ask one another. A board has named pages, and boards are kept in projects.
- Agents: Claude Code, ChatGPT (Codex), or Antigravity, started from the board.
- Runs on a Mac or a Linux computer. The board opens in the browser of a tablet or phone.
- Free.

## How it works

1. You sketch with a finger and talk. You draw a person in a box and say: "So, someone signs up here."
2. Your words stick to the shapes you drew while saying them.
3. Tap a shape and ask about it: "But what if this link has expired?"
4. Your agent gets the shapes and your words, not a screenshot.
5. It draws back on the board, under your sketch: the sign-up flow, with a step that sends a new link when the old one has expired. Undo takes it back.

## Drawings that work

What an agent drew back, for what someone asked:

- "What if we get twice the alerts?": a model of the alert queue, with sliders to try it.
- "Mock up room booking, so I can tap through it": a prototype you can click through.
- "Where do we check if the link has expired?": the code itself on the board, with notes pinned to its lines.
- "Help me choose a flat": the flats ranked, with sliders for what matters most.
- "Tuesday's too full": the week, with blocks you can drag to another day.
- "Turn this into a talk": slides laid out on the board.

## Several agents on one board

Run several agents on one board, and they can ask one another: the Tester asks the Builder, and its notes land on the drawing. A small plant grows beside a board where an agent is at work.

## A project for each part of your life

Boards are kept in projects: work, a rowing club, family, fun. A project can hold projects, and touching one shows only its boards. A board has named pages.

## On your phone too

Draw with a finger on a phone. The chat rises halfway from below, with the drawing still in sight above it; pull it up, or away.

## Install

```sh
curl -fsSL https://tldraw-sync.com/install | sh
```

Paste it into a terminal on your Mac or Linux computer, then scan the code it prints with your tablet or phone.

## Say hi

Questions, bugs, a board you drew? On X: [@fiddyresearch](https://x.com/fiddyresearch).

## Links

- [Docs](https://tldraw-sync.com/docs/): install, the command line, how it works
- [Code on GitHub](https://github.com/bout3fiddy/tldraw-sync)
- [The film, 52 seconds](https://tldraw-sync.com/media/film/promo.mp4)
- [tldraw SDK](https://tldraw.dev)
