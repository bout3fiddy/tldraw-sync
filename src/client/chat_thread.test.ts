// The chat as it is read. Goal: each request is shown once, with its answer under it; what this
// device alone holds is shown until the board shows it; only answers are news. Method: build
// the thread from board items and local requests as a page would, at each step.

import { expect, test } from "bun:test";
import type { AskedItem, ChatItem } from "../shared/board_chat";
import type { Send } from "./chat_delivery";
import { lane_entries, unread_total } from "./chat_lanes";
import { thread_entries, thread_working, type Local } from "./chat_thread";

const item = (n: number, change: Partial<ChatItem> = {}): ChatItem => ({
  id: `0000000${n}-0000-4000-8000-000000000000`,
  request_id: `00000000-000${n}-7000-8000-000000000000`,
  kind: "sketch_notify",
  include_sketch: false,
  text: `Message ${n}`,
  sketch_hash: null,
  shapes_count: null,
  created_at_ms: n * 1000,
  state: "queued",
  status: null,
  reply: null,
  answer_seq: null,
  answered_at_ms: null,
  canvas_revision: null,
  ...change,
});

// The count on the Chat button, as a page with one mark for the whole board works it out.
const unread_count = (
  items: readonly ChatItem[] | null,
  seq: number | null,
  messages: Parameters<typeof thread_entries>[3] = [],
) =>
  unread_total(thread_entries(items ?? [], [], seq, messages), {
    all: seq,
    lanes: {},
  });

const send = (n: number): Send => ({
  kind: "sketch_notify",
  request_id: `00000000-000${n}-7000-8000-000000000000`,
  include_sketch: false,
  text: `Message ${n}`,
});
const local = (n: number, state: Local["state"]): Local => ({
  send: send(n),
  state,
  at_ms: n * 1000,
  detail: state === "unconfirmed" ? "No confirmation." : "",
});

test("an unsent request shows once, and gives way to the board once the board has it", () => {
  const waiting = thread_entries([item(1)], [local(2, "unconfirmed")], 0);
  expect(waiting.map((entry) => [entry.type, entry.key])).toEqual([
    ["mine", item(1).id],
    ["mine", send(2).request_id],
  ]);
  expect(waiting[1]).toMatchObject({
    state: "unconfirmed",
    local: true,
    detail: "No confirmation.",
  });

  // The board turns out to hold it: it is shown as the board's, once, and never as local.
  const held = thread_entries(
    [item(1), item(2, { state: "received" })],
    [local(2, "sending")],
    0,
  );
  // An agent has taken it, so the place its answer will take is already under it.
  const place = `${item(2).id}:answer`;
  expect(held.map((entry) => entry.key)).toEqual([
    item(1).id,
    item(2).id,
    place,
  ]);
  expect(held[1]).toMatchObject({ state: "received", local: false });
  expect(held[2]).toMatchObject({
    writing: true,
    at_work: false,
    text: "",
    unread: false,
  });

  // Confirmed but not yet served: shown with its receipt, and not as this device's alone.
  const confirmed = thread_entries([item(1)], [local(2, "queued")], 0);
  expect(confirmed[1]).toMatchObject({ state: "queued", local: false });
});

test("an answer is shown under its own request, and only new answers are unread", () => {
  const items = [
    item(1, {
      state: "updated",
      reply: "First.",
      answer_seq: 1,
      answered_at_ms: 9000,
    }),
    item(2, { state: "working", status: "Reading the sketch" }),
    item(3, {
      state: "failed",
      reply: "No access.",
      answer_seq: 2,
      canvas_revision: 4,
      include_sketch: true,
      sketch_hash: "f".repeat(16),
      shapes_count: 41,
    }),
  ];
  const entries = thread_entries(items, [], 1);
  const types = ["mine", "answer", "mine", "answer", "mine", "answer"];
  expect(entries.map((entry) => entry.type as string)).toEqual(types);
  expect(entries[1]).toMatchObject({
    text: "First.",
    at_ms: 9000,
    unread: false,
    failed: false,
  });

  // Work in hand has its place under its request: what the agent is doing, and no words yet.
  expect(entries[3]).toMatchObject({ writing: true, at_work: true, text: "" });
  expect(entries[3]).toMatchObject({
    status: "Reading the sketch",
    unread: false,
  });
  expect(entries[5]).toMatchObject({
    failed: true,
    canvas_revision: 4,
    unread: true,
  });
  expect(entries[4]).toMatchObject({ include_sketch: true, shapes_count: 41 });
  expect(unread_count(items, 1)).toBe(1);
  expect(unread_count(items, 2)).toBe(0);
  expect(unread_count(items, null)).toBe(0);
  expect(unread_count(null, 0)).toBe(0);

  // Moving from queued to working is the agent's business, not news.
  expect(unread_count([item(4, { state: "working" })], 0)).toBe(0);
  expect(thread_working(items)).toMatchObject({
    id: item(2).id,
    status: "Reading the sketch",
  });
});

// Regression: two requests received, the earlier then worked on. The foot showed the later
// one's bare receipt and hid what the agent said it was doing.
test("the foot shows work in hand over a later request only received", () => {
  const working = item(1, { state: "working", status: "Reading the sketch" });
  const received = item(2, { state: "received" });
  expect(thread_working([working, received])).toMatchObject({
    id: working.id,
    state: "working",
    status: "Reading the sketch",
  });
  expect(
    thread_working([item(1, { state: "received" }), received]),
  ).toMatchObject({
    id: received.id,
  });
  expect(
    thread_working([item(1, { state: "updated", reply: "Done." }), item(2)]),
  ).toBeNull();
});

test("standalone sends interleave with requests and late answers even on a tied clock", () => {
  const messages = [1, 2].map((seq) => ({
    text: `Agent ${seq}`,
    answer_seq: seq,
    created_at_ms: 1,
  }));
  const first = item(1, {
    prior_answers: 1,
    state: "updated",
    reply: "Reply",
    answer_seq: 3,
  });
  const second = item(2, { prior_answers: 3 });
  const items = [first, second];
  expect(
    thread_entries(items, [], 1, messages).map((entry) => entry.text),
  ).toEqual(["Agent 1", "Message 1", "Agent 2", "Reply", "Message 2"]);
  expect(unread_count(items, 1, messages)).toBe(2);
  expect(thread_working(items)).toBeNull();
});

test("a retired request shows the board’s line under it, and no answer", () => {
  const retired = item(1, {
    kind: "interpret_request",
    text: null,
    state: "failed",
    reply: "Interpret was retired. Send again and say what you want.",
  });
  const entries = thread_entries([retired], [], 0);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    type: "mine",
    text: "Interpret my sketch",
    detail: "Interpret was retired. Send again and say what you want.",
  });
});

// A member's answer is placed by its number among the answers, and one still being written
// has none: it must stay under its request, not rise to the top of the thread.
test("an answer being written by a member stays under its request", () => {
  const claim = { id: "m-aaaaaaaaaaaaaaaa-1", label: "claude-main" };
  const items = [
    item(1, {
      claim,
      prior_answers: 0,
      state: "updated",
      reply: "Done.",
      answer_seq: 1,
    }),
    item(2, { claim, prior_answers: 1, state: "working", draft: "Moving the" }),
  ];
  const entries = thread_entries(items, [], 0);
  expect(entries.map((entry) => entry.type)).toEqual([
    "mine",
    "answer",
    "mine",
    "answer",
  ]);
  expect(entries.at(-1)).toMatchObject({
    text: "Moving the",
    writing: true,
    unread: false,
  });
});

// A recording is being heard from when an agent takes it until it says what it heard or
// begins the work. The words then stay with the message, whatever becomes of the request.
test("a recording is heard once, and its words stay under it", () => {
  const said = { voiced: 3.4, text: null };
  const [taken] = thread_entries(
    [item(1, { ...said, state: "received" })],
    [],
    0,
  );
  expect(taken).toMatchObject({ hearing: true });
  const heard = { ...said, heard: "move the door" };
  const [listened] = thread_entries(
    [item(1, { ...heard, state: "received" })],
    [],
    0,
  );
  expect(listened).toMatchObject({ heard: "move the door" });
  expect((listened as { hearing?: true }).hearing).toBeUndefined();
  const [unheard] = thread_entries(
    [item(1, { ...said, state: "working" })],
    [],
    0,
  );
  expect((unheard as { hearing?: true }).hearing).toBeUndefined();
  const done = item(1, {
    ...heard,
    state: "updated",
    reply: "Moved.",
    answer_seq: 1,
  });
  expect(thread_entries([done], [], 0)[0]).toMatchObject({
    heard: "move the door",
  });
});

// One agent asking another is shown in the asker's conversation and copied into the asked
// agent's, after the request it
// was answering and before its answer to it, and is never news: the asker's answer is.
test("what one agent asked another sits in both agents’ lanes, before the asker’s answer, never news", () => {
  const code = { id: "m-aaaaaaaaaaaaaaaa-1", label: "Code" };
  const builder = { id: "m-aaaaaaaaaaaaaaaa-2", label: "Builder" };
  const agents = [code, builder];
  const request = item(1, {
    claim: code,
    prior_answers: 0,
    state: "updated",
    reply: "Set to 48.",
  });
  const answered = { ...request, answer_seq: 2, answered_at_ms: 4000 };
  const asked: AskedItem = {
    id: "00000009-0000-4000-8000-000000000000",
    by: "Code",
    to: "Builder",
    text: "Is the gap 48 or 64?",
    state: "updated",
    reply: "48 on a phone.",
    created_at_ms: 2000,
    answered_at_ms: 3000,
    prior_answers: 0,
    by_chat: code.id,
    to_chat: builder.id,
  };
  const entries = thread_entries([answered], [], 0, [], agents, [asked]);
  expect(entries.map((entry) => entry.type)).toEqual([
    "mine",
    "asked",
    "asked",
    "answer",
  ]);
  expect(entries[1]).toMatchObject({
    lane: "Code",
    by: "Code",
    to: "Builder",
    answered_ms: 3000,
  });
  const reads = { all: 0, lanes: {} };
  expect(
    lane_entries(entries, "Builder", reads).filter((e) => e.type === "asked"),
  ).toHaveLength(1);
  expect(
    lane_entries(entries, "Code", reads).filter((e) => e.type === "asked"),
  ).toHaveLength(1);
  expect(unread_total(entries, reads)).toBe(1);

  // Still waiting: no answer and no time for one.
  const waiting = {
    ...asked,
    state: "received" as const,
    reply: null,
    answered_at_ms: null,
  };
  const open = thread_entries([answered], [], 0, [], agents, [waiting]);
  expect(open[1]).toMatchObject({
    type: "asked",
    reply: null,
    answered_ms: null,
  });
  expect(open[2]).toMatchObject({ type: "asked", lane: "Builder" });
});

// Asked by an agent of another board of the project, the question is in the conversation of the
// agent asked here: the asker has none on this board.
test("a question from another board sits in the asked agent’s lane, naming that board", () => {
  const builder = { id: "m-aaaaaaaaaaaaaaaa-2", label: "Builder" };
  const agents = [{ id: "m-aaaaaaaaaaaaaaaa-1", label: "Code" }, builder];
  const asked: AskedItem = {
    id: "00000009-0000-4000-8000-000000000000",
    by: "Sprocket",
    to: "Builder",
    text: "Is the gap 48 or 64?",
    state: "queued",
    reply: null,
    created_at_ms: 2000,
    answered_at_ms: null,
    prior_answers: 0,
    from: "Mechanics",
    to_chat: builder.id,
  };
  const entries = thread_entries([], [], 0, [], agents, [asked]);
  const shown = {
    type: "asked",
    lane: "Builder",
    by: "Sprocket",
    from: "Mechanics",
  };
  expect(entries).toMatchObject([shown]);
  const reads = { all: 0, lanes: {} };
  expect(lane_entries(entries, "Builder", reads).map((e) => e.type)).toEqual([
    "asked",
  ]);
  expect(lane_entries(entries, "Code", reads)).toEqual([]);
});
