// The chat as it is read, worked out from what the board holds and what this device has not
// yet had confirmed. Pure: no time is read and nothing is stored here, so every rule can be
// checked without a browser. A request the board holds is shown once, whatever this device
// remembers of it. An answer is shown under the request it answers.

import { assert } from "../shared/assert";
import { draft_untitled, status_focus } from "../shared/agent_marks";
import type { AgentMessage, AskedItem, ChatItem } from "../shared/board_chat";
import {
  event_kind_retired,
  event_state_terminal,
  type EventState,
  type WorkStep,
} from "../shared/whiteboard";
import type { Question } from "../shared/whiteboard";
import type { Send } from "./chat_delivery";
import { lane_named, lane_of, type Joined } from "./chat_lanes";

// What this device alone knows of a request: it is on its way, or nobody knows whether the
// board has it. A request the board has confirmed is the board's from then on.
export type LocalState = "sending" | "unconfirmed";
export type ReceiptState = EventState | LocalState;

// A request as this device has it: still its own, or confirmed by the board but not yet in the
// chat the board last served.
export type Local = {
  readonly send: Send;
  readonly state: ReceiptState;
  readonly at_ms: number;
  readonly detail: string;
};

export type Mine = {
  readonly type: "mine";
  readonly key: string;

  // The chat it belongs to, by its lane: null when it is for no chat, and is shown in each.
  readonly lane: string | null;
  readonly text: string | null;
  readonly include_sketch: boolean;
  readonly cropped?: true;

  // How many pictures went with it, when more than one; and the request they went with, by
  // which this device finds the small copies it kept of them.
  readonly pictures_count?: number;
  readonly request_id: string | null;
  readonly voiced?: number;
  readonly voiced_peaks?: readonly number[];

  // A video went with it, and how long it is when the sending browser could tell.
  readonly filmed?: true;
  readonly filmed_seconds?: number;

  // What was said in the recording, once the agent has heard it; and whether it is listening
  // now: it has the recording and has not yet said what it heard or begun the work.
  readonly heard?: string;
  readonly hearing?: true;
  readonly selected_count?: number;
  readonly sketch_hash: string | null;
  readonly shapes_count: number | null;
  readonly at_ms: number;
  readonly state: ReceiptState;
  readonly local: boolean;

  // The board's own line about a request it closed unrun, or why this device is unsure.
  readonly detail: string | null;
};

export type Answer = {
  readonly type: "answer";
  readonly author?: string;
  readonly key: string;
  readonly lane: string | null;

  // Its place in the board's count of answers, once it is whole.
  readonly seq?: number;
  readonly text: string;
  readonly at_ms: number;
  readonly failed: boolean;
  readonly canvas_revision: number | null;
  readonly canvas_page?: string;
  readonly unread: boolean;

  // Still being written: the words so far, in the place the answer will take. Before any
  // words there may be a line of what the agent is doing, and the agent is either at work or
  // has only taken the request.
  readonly writing?: true;
  readonly status?: string;
  readonly at_work?: boolean;

  // The request being answered, which the person may stop while it is.
  readonly request?: string;

  // What the agent asks the person before it goes on.
  readonly question?: Question;

  // What the agent said it was doing, in order: read while it works, and after.
  readonly steps?: readonly WorkStep[];

  // What the agent told the person while it worked, before these words, each with when.
  readonly said?: readonly WorkStep[];
};

// One agent asking another, in the asker's conversation: who asked whom, the words, and the
// answer once it came, with when each was said. It is never news: the asker's own answer is.
// An asker with no conversation on this board is visiting: one of another board of the project,
// which `from` names, or one that came only to ask and has left. Its question is then in the
// conversation of the agent asked, and begins no chat of its own.
export type Asked = {
  readonly type: "asked";
  readonly key: string;
  readonly lane: string | null;
  readonly by: string;
  readonly to: string;
  readonly from?: string;
  readonly visiting: boolean;
  readonly text: string;
  readonly reply: string | null;
  readonly failed: boolean;
  readonly at_ms: number;
  readonly answered_ms: number | null;
};

export type Entry = Mine | Answer | Asked;

const receipt_labels: Record<ReceiptState, string> = {
  sending: "Sending",
  unconfirmed: "Not confirmed",
  queued: "Queued on the computer",
  received: "Received by your agent",
  working: "Agent is working",
  updated: "Done",
  failed: "Failed",
};

export const receipt_label = (state: ReceiptState) => receipt_labels[state];

// Trouble is said in the weight of ink: a request that failed or that nobody can vouch for.
export const receipt_trouble = (state: ReceiptState) =>
  state === "failed" || state === "unconfirmed";

// A square of ink has ended; an open square is on its way.
export const receipt_ended = (state: ReceiptState) =>
  state === "updated" || state === "failed";

type Ordered = { order: number; entry: Entry }[];

// Each request the board holds, and its answer under it.
function request_rows(
  ordered: Ordered,
  items: readonly ChatItem[],
  messages: readonly AgentMessage[],
  joined: Joined,
  read_seq: number | null,
): void {
  for (const item of items) {
    // An answer normally stays under its request. If a standalone send intervened, leave the
    // answer after that send. Use journal counters, not clocks that can tie or run backwards.
    const prior = item.prior_answers ?? 0;
    const order = prior * 2 + 1;
    const lane = lane_of(joined, item.claim, item.text);
    ordered.push({ order, entry: mine_of(item, lane) });
    const answer = answer_of(item, read_seq, lane);

    if (answer !== null) {
      const seq = item.answer_seq ?? 0;
      const split = messages.some(
        (m) => prior < m.answer_seq && m.answer_seq < seq,
      );
      // An answer still being written has no place among the answers yet: it stays under
      // its request.
      const placed = item.answer_seq !== null && (split || item.claim);
      ordered.push({ order: placed ? seq * 2 : order, entry: answer });
    }
  }
}

// What an agent said between its answers.
function message_rows(
  ordered: Ordered,
  messages: readonly AgentMessage[],
  joined: Joined,
  read_seq: number | null,
): void {
  for (const message of messages) {
    ordered.push({
      order: message.answer_seq * 2,
      entry: {
        type: "answer",
        key: `agent:${message.answer_seq}`,
        lane: lane_of(joined, message.author, null),
        seq: message.answer_seq,
        ...(message.author && { author: message.author.label }),
        text: message.text,
        at_ms: message.created_at_ms,
        canvas_revision: null,
        failed: false,
        unread: read_seq !== null && message.answer_seq > read_seq,
      },
    });
  }
}

// What one agent asked another, in the asker's conversation and in the one asked.
function asked_rows(ordered: Ordered, asked: readonly AskedItem[], joined: Joined): void {
  // After the request the asker was answering, and before the asker's answer to it.
  const chats = new Set([
    ...joined.map((who) => who.label),
    ...ordered.map((o) => o.entry.lane),
  ]);
  for (const item of asked) {
    const entry = asked_of(item, joined, chats);
    ordered.push({ order: item.prior_answers * 2 + 1, entry });

    // The agent asked is told in its own conversation too, the same line copied there.
    if (!entry.visiting) {
      const lane =
        item.to_chat === undefined ? item.to : lane_named(joined, item.to_chat);
      if (lane !== entry.lane) {
        ordered.push({
          order: item.prior_answers * 2 + 1,
          entry: { ...entry, key: `${entry.key}:to`, lane },
        });
      }
    }
  }
}

// The chat in reading order: each request the board holds, its answer under it, and last the
// requests this device holds alone, unless the board already shows them.
export function thread_entries(
  items: readonly ChatItem[],
  locals: readonly Local[],
  read_seq: number | null,
  messages: readonly AgentMessage[] = [],
  joined: Joined = [],
  asked: readonly AskedItem[] = [],
): Entry[] {
  const ordered: Ordered = [];

  request_rows(ordered, items, messages, joined, read_seq);
  message_rows(ordered, messages, joined, read_seq);
  asked_rows(ordered, asked, joined);

  const entries = ordered
    .sort((a, b) => a.order - b.order)
    .map(({ entry }) => entry);

  for (const local of locals) {
    const known = items.some(
      (item) => item.request_id === local.send.request_id,
    );
    const shown = entries.some((entry) => entry.key === local.send.request_id);

    const lane = lane_of(joined, undefined, local.send.text);

    if (!known && !shown) entries.push(mine_local(local, lane));
  }

  const rows =
    2 * items.length + messages.length + 2 * asked.length + locals.length;
  assert(entries.length <= rows, "one row per send");
  assert(
    new Set(entries.map((entry) => entry.key)).size === entries.length,
    "keys are unique",
  );
  return entries;
}

// An asker has a conversation of its own while it is here, or once anything of it is in
// `chats`, the lanes of the board's other lines.
function asked_of(
  item: AskedItem,
  joined: Joined,
  chats: ReadonlySet<string | null>,
): Asked {
  const ended = event_state_terminal(item.state);
  assert(item.reply === null || ended, "an answer comes only at the end");
  // By the chat each is in, else by its name, as a board that did not say the chat read it.
  const lane = (label: string, chat: string | undefined) =>
    chat === undefined ? label : lane_named(joined, chat);
  const asker = item.from === undefined ? lane(item.by, item.by_chat) : null;
  const visiting = asker === null || !chats.has(asker);
  return {
    type: "asked",
    key: item.id,
    lane: visiting ? lane(item.to, item.to_chat) : asker,
    by: item.by,
    to: item.to,
    ...(item.from !== undefined && { from: item.from }),
    visiting,
    text: item.text,
    reply: item.reply,
    failed: item.state === "failed",
    at_ms: item.created_at_ms,
    answered_ms: ended ? (item.answered_at_ms ?? item.created_at_ms) : null,
  };
}

function mine_of(item: ChatItem, lane: string | null): Mine {
  const retired = event_kind_retired(item.kind);
  return {
    type: "mine",
    key: item.id,
    lane,
    text: retired ? (item.text ?? "Interpret my sketch") : item.text,
    include_sketch: item.include_sketch,
    ...(item.cropped && { cropped: true }),
    ...(item.pictures_count !== undefined && {
      pictures_count: item.pictures_count,
    }),
    request_id: item.request_id,
    ...(item.voiced !== undefined && { voiced: item.voiced }),
    ...(item.voiced_peaks && { voiced_peaks: item.voiced_peaks }),
    ...(item.filmed && { filmed: true }),
    ...(item.filmed_seconds !== undefined && {
      filmed_seconds: item.filmed_seconds,
    }),
    ...(item.heard !== undefined && { heard: item.heard }),
    ...(item.voiced !== undefined &&
      item.heard === undefined &&
      item.state === "received" && { hearing: true }),
    selected_count: item.selected_count,
    sketch_hash: item.sketch_hash,
    shapes_count: item.shapes_count,
    at_ms: item.created_at_ms,

    // Stopped, it ended as asked: its mark says done, not trouble.
    state: item.stopped ? "updated" : item.state,
    local: false,
    detail: retired ? item.reply : item.state === "failed" ? item.status : null,
  };
}

// The agent's words, once the request has ended with some. A request closed by the board
// itself, because its kind was retired, has the board's line under it and no answer.
function answer_of(
  item: ChatItem,
  read_seq: number | null,
  lane: string | null,
): Answer | null {
  if (event_kind_retired(item.kind)) return null;

  if (item.state === "received" || item.state === "working")
    return answer_begun(item, lane);

  if (!event_state_terminal(item.state) || item.reply === null) return null;

  const seq = item.answer_seq;
  return {
    type: "answer",
    key: `${item.id}:answer`,
    lane,
    ...(seq !== null && { seq }),
    ...(item.claim && { author: item.claim.label }),
    text: item.reply,
    ...(item.steps && { steps: item.steps }),
    ...(item.said && { said: item.said }),
    at_ms: item.answered_at_ms ?? item.created_at_ms,
    failed: item.state === "failed",
    canvas_revision: item.canvas_revision,
    canvas_page: item.canvas_page,
    unread: !item.checked && seq !== null && read_seq !== null && seq > read_seq,
  };
}

// An answer on its way, from the moment an agent takes the request. It has the key the
// finished answer will have, so what is on screen stays where it is as the rest arrives: the
// agent's line of what it is doing, then the words it writes. The shapes a status names are
// marked on the canvas; here it is read as its words. It is not news until it is whole.
function answer_begun(item: ChatItem, lane: string | null): Answer {
  assert(
    !event_state_terminal(item.state) && item.state !== "queued",
    "an agent has it",
  );
  assert(
    item.draft === undefined || item.state === "working",
    "only an agent at work writes",
  );
  const status = item.status === null ? "" : status_focus(item.status).text;
  return {
    type: "answer",
    key: `${item.id}:answer`,
    lane,
    ...(item.claim && { author: item.claim.label }),
    text: draft_untitled(item.draft ?? ""),
    ...(status !== "" && { status }),
    ...(item.steps && { steps: item.steps }),
    ...(item.said && { said: item.said }),
    at_work: item.state === "working",
    request: item.id,
    ...(item.question && { question: item.question }),
    at_ms: item.created_at_ms,
    failed: false,
    canvas_revision: null,
    unread: false,
    writing: true,
  };
}

function mine_local(local: Local, lane: string | null): Mine {
  const { send } = local;
  assert(
    send.include_sketch === (send.sketch_hash !== undefined),
    "a sketch is named if it goes",
  );
  return {
    type: "mine",
    key: send.request_id,
    lane,
    text: send.text ?? null,
    include_sketch: send.include_sketch,
    ...(send.crop && { cropped: true }),
    ...(send.crops && { pictures_count: 1 + send.crops.length }),
    request_id: send.request_id,
    ...(send.voice && { voiced: send.voice.seconds }),
    ...(send.voice?.peaks && { voiced_peaks: send.voice.peaks }),
    ...(send.video && { filmed: true }),
    ...(send.video?.seconds !== undefined && {
      filmed_seconds: send.video.seconds,
    }),
    selected_count: send.selection?.ids.length,
    sketch_hash: send.sketch_hash ?? null,
    shapes_count: null,
    at_ms: local.at_ms,
    state: local.state,
    local: local.state === "sending" || local.state === "unconfirmed",
    detail: local.detail === "" ? null : local.detail,
  };
}

// The request the agent holds and has not ended, for the line at the foot of the chat: the
// newest it says it is working on, else the newest it has received. A request merely received
// later never hides the status of one being worked on.
export function thread_working(items: readonly ChatItem[]): ChatItem | null {
  let working: ChatItem | null = null;
  let received: ChatItem | null = null;

  for (const item of items) {
    if (item.state === "working") working = item;

    if (item.state === "received") received = item;
  }

  const found = working ?? received;
  assert(
    found === null || !event_state_terminal(found.state),
    "an ended request is not working",
  );
  assert(
    working === null || found === working,
    "work in hand outranks a receipt",
  );
  return found;
}

// The time a request was made, read from its UUIDv7 replay key: this device's own clock.
export function request_time_ms(request_id: string): number {
  const stamp = parseInt(request_id.slice(0, 8) + request_id.slice(9, 13), 16);
  assert(
    Number.isSafeInteger(stamp) && stamp >= 0,
    "a replay key carries its time",
  );
  return stamp;
}
