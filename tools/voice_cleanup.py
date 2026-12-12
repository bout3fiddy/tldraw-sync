"""On-device transcript cleanup and board vocabulary hints for tools/hear.py.

Implements two layers before a voice transcript reaches the board and agent:
1. Vocabulary hints + deterministic "sounds like" replacements, seeded from
   ~/.config/tldraw-sync/voice.toml and the board's brief.md (agent names, board
   and page names).
2. Hex's Apache-2.0 CleanupTaggerV3 ONNX model (jhu-clsp/ettin-encoder-32m +
   15-state Span-CRF + permanent safety vetoes + seam punctuation/casing).
   Because it is a token tagger rather than a generative LLM, it only deletes
   fillers, repeats, and self-corrections and fixes punctuation/casing — it
   never invents words and runs in a few milliseconds on CPU.

Every failure (missing model, download error, inference error) fails open and
returns the original text unchanged.
"""

from __future__ import annotations

import dataclasses
import fcntl
import hashlib
import json
import math
import os
import re
import shutil
import sys
import tempfile
import time
import unicodedata
import urllib.request
import zipfile
from pathlib import Path
from typing import Iterable

import numpy as np

MODEL_URL = (
    "https://github.com/anomalyco/hex/releases/download/"
    "model-cleanup-tagger-3/HexCleanupTagger-3-onnx.zip"
)
MODEL_SHA256 = "e8e468e3e36b45a0c62f6aab136a49ecb0de451e43690f02bffe5303140c42ce"
MODEL_FILES = ("runtime.json", "tokenizer.json", "cleanup_tagger_v3.int8.onnx")

INPUT_CHARS_MAX = 16_384
PROMPT_CHARS_MAX = 140
PROMPT_TERMS_MAX = 8
VOCAB_TERMS_MAX = 48
WINDOW_OVERLAP_ATOMS = 16
ONNX_MAX_SEQ_LEN = 256
DOWNLOAD_TIMEOUT_S = 60

NEG_INF = float("-inf")
ACTION_KEEP = 0
ACTION_DELETE_OPENER = 1
ACTION_DELETE_FILLER = 2
ACTION_DELETE_RESTART = 3
ACTION_DELETE_CORRECTION = 4

CLOSERS = "\"'”’)]}»"
OPENERS = "\"'([{“‘«"
TERMINALS = ".?!。？！"
PUNCT_STRIP = ",.?!;:—–"
NORM_STRIP = " \t\r\n.,?!;:\"'`()[]{}<>“”‘’«»—–-"

VOCAL_BACKCHANNELS = frozenset({"uh-huh", "mm-hmm", "mm-hm", "uh-uh"})
NEGATIONS = frozenset(
    {
        "no",
        "not",
        "never",
        "none",
        "nothing",
        "nobody",
        "cannot",
        "neither",
        "nor",
        "without",
    }
)
QUOTATIVE_LEFT = frozenset(
    {
        "am",
        "is",
        "are",
        "was",
        "were",
        "be",
        "been",
        "i'm",
        "he's",
        "she's",
        "it's",
        "we're",
        "they're",
        "you're",
        "say",
        "says",
        "said",
        "go",
        "goes",
        "went",
    }
)
QUOTATIVE_RIGHT = frozenset(
    {
        "i",
        "we",
        "you",
        "he",
        "she",
        "they",
        "it",
        "let's",
        "wait",
        "stop",
        "hey",
        "wow",
        "oh",
        "what",
        "why",
        "how",
    }
)
SUBORDINATORS = frozenset({"when", "whenever", "what", "whatever", "if"})
GERUND_EXCLUDE = frozenset({"anything", "everything", "nothing", "something"})
DEFINITE_OBJECTS = frozenset(
    {
        "the",
        "this",
        "that",
        "these",
        "those",
        "it",
        "them",
        "him",
        "her",
        "us",
        "me",
        "you",
        "my",
        "our",
        "your",
        "his",
        "its",
        "their",
    }
)
DO_AUX_BLOCK = frozenset(
    {
        "to",
        "let's",
        "lets",
        "can",
        "could",
        "will",
        "would",
        "shall",
        "should",
        "may",
        "might",
        "must",
    }
)
CLAUSE_PREV_BLOCK = frozenset(
    {
        "and",
        "but",
        "or",
        "nor",
        "so",
        "yet",
        "if",
        "when",
        "whenever",
        "while",
        "because",
        "since",
        "although",
        "though",
        "unless",
        "until",
        "whereas",
        "whether",
        "where",
        "i",
        "you",
        "he",
        "she",
        "we",
        "they",
        "who",
        "the",
        "a",
        "an",
        "am",
        "is",
        "are",
        "was",
        "were",
    }
)
CLAUSE_NEXT_BLOCK = frozenset(
    {
        "i",
        "you",
        "he",
        "she",
        "we",
        "they",
        "the",
        "a",
        "an",
        "my",
        "our",
        "your",
        "his",
        "her",
        "their",
    }
)
PREPOSITIONS = frozenset(
    {
        "about",
        "against",
        "among",
        "at",
        "between",
        "by",
        "despite",
        "during",
        "for",
        "from",
        "in",
        "into",
        "of",
        "on",
        "onto",
        "through",
        "to",
        "toward",
        "towards",
        "under",
        "upon",
        "via",
        "with",
        "within",
        "without",
    }
)
AUXILIARIES = frozenset(
    {
        "am",
        "is",
        "are",
        "was",
        "were",
        "be",
        "isn't",
        "aren't",
        "wasn't",
        "weren't",
        "do",
        "does",
        "did",
        "don't",
        "doesn't",
        "didn't",
        "have",
        "has",
        "had",
        "haven't",
        "hasn't",
        "hadn't",
        "can",
        "can't",
        "cannot",
        "could",
        "couldn't",
        "should",
        "shouldn't",
        "would",
        "wouldn't",
        "will",
        "won't",
        "shall",
        "may",
        "might",
        "must",
    }
)
WH_WORDS = frozenset({"who", "whom", "whose", "what", "which", "where", "when", "why", "how"})
CLI_LOWER_COMMANDS = frozenset(
    {
        "bun",
        "bunx",
        "chmod",
        "chown",
        "git",
        "journalctl",
        "kubectl",
        "mkdir",
        "npm",
        "npx",
        "pnpm",
        "podman",
        "pytest",
        "rustc",
        "rustup",
        "sudo",
        "systemctl",
        "tldraw-sync",
        "uv",
        "yink",
    }
)


@dataclasses.dataclass(frozen=True)
class Atom:
    core: str
    sep: str


@dataclasses.dataclass(frozen=True)
class Atoms:
    leading: str
    items: tuple[Atom, ...]

    def model_words(self) -> list[str]:
        return [f"{a.core}{a.sep.rstrip()}" for a in self.items]


def is_cjk(ch: str) -> bool:
    code = ord(ch)
    return (
        0x3400 <= code <= 0x4DBF
        or 0x4E00 <= code <= 0x9FFF
        or 0xF900 <= code <= 0xFAFF
        or 0x20000 <= code <= 0x323AF
        or 0x3000 <= code <= 0x303F
        or 0xFF01 <= code <= 0xFF60
        or 0xFFE0 <= code <= 0xFFEE
    )


def atoms_of(text: str) -> Atoms:
    """Lossless atomization matching Hex's CleanupTaggerV3 schema-3 contract."""
    n = len(text)
    first = 0
    while first < n and text[first].isspace():
        first += 1
    leading = text[:first]
    items: list[Atom] = []
    pos = first
    while pos < n:
        start = pos
        end = pos
        while end < n and not text[end].isspace():
            end += 1
        token = text[pos:end]
        opaque = "://" in token or "@" in token or token.startswith("--")
        if opaque:
            pos = end
        else:
            ch = text[pos]
            pos += 1
            if not is_cjk(ch):
                while pos < end:
                    c = text[pos]
                    if is_cjk(c) or c in ("—", "–") or text.startswith("--", pos):
                        break
                    pos += 1
        core_end = pos
        while pos < n:
            c = text[pos]
            if c.isspace() or c in ("—", "–"):
                pos += 1
            elif pos == core_end and text.startswith("--", pos):
                pos += 2
            else:
                break
        items.append(Atom(text[start:core_end], text[core_end:pos]))
    return Atoms(leading, tuple(items))


def norm(word: str) -> str:
    return word.strip(NORM_STRIP).lower()


def _logsumexp(values: np.ndarray) -> float:
    peak = float(np.max(values))
    if not math.isfinite(peak):
        return NEG_INF
    return peak + math.log(float(np.sum(np.exp(values - peak))))


def _begins(state: int) -> bool:
    return state in (0, 1, 3, 4, 7, 8, 11)


def _action_allowed(prev: int, nxt: int) -> bool:
    if prev in (4, 5):
        return nxt in (5, 6)
    if prev in (8, 9):
        return nxt in (9, 10)
    if prev in (11, 12):
        return nxt in (12, 13)
    if prev in (1, 2):
        return nxt == 2 or _begins(nxt)
    if prev in (13, 14):
        return nxt == 14 or _begins(nxt)
    return _begins(nxt)


def _state_to_action(state: int) -> int:
    if state == 0:
        return ACTION_KEEP
    if state in (1, 2):
        return ACTION_DELETE_OPENER
    if 3 <= state <= 6:
        return ACTION_DELETE_FILLER
    if 7 <= state <= 10:
        return ACTION_DELETE_RESTART
    return ACTION_DELETE_CORRECTION


def _build_action_crf(
    raw: dict, keep_bias: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    start = np.array(raw["start"], dtype=np.float64)
    end = np.array(raw["end"], dtype=np.float64)
    trans = np.array(raw["trans"], dtype=np.float64)
    assert start.shape == (15,) and end.shape == (15,) and trans.shape == (15, 15)
    for j in range(15):
        if _begins(j):
            if j != 0:
                start[j] -= keep_bias
        else:
            start[j] = NEG_INF
        if j in (4, 5, 8, 9, 11, 12):
            end[j] = NEG_INF
        for i in range(15):
            if _action_allowed(i, j):
                if i == 0 and j != 0:
                    trans[i, j] -= keep_bias
            else:
                trans[i, j] = NEG_INF
    return start, end, trans


def crf_gated_decode(
    emissions: np.ndarray,
    start: np.ndarray,
    end: np.ndarray,
    trans: np.ndarray,
    min_span_prob: float,
) -> list[int]:
    """Viterbi + joint span-posterior gate matching Hex's crf.rs."""
    n = emissions.shape[0]
    if n == 0:
        return []
    em = emissions.astype(np.float64, copy=False)

    # Viterbi
    prev = start + em[0]
    back = np.zeros((n, 15), dtype=np.int32)
    for t in range(1, n):
        scores = prev[:, None] + trans
        best = np.argmax(scores, axis=0)
        back[t] = best
        prev = scores[best, np.arange(15)] + em[t]
    path = [0] * n
    path[n - 1] = int(np.argmax(prev + end))
    for t in range(n - 1, 0, -1):
        path[t - 1] = int(back[t, path[t]])

    # Forward-backward for exact joint span posteriors
    alpha = np.full((n, 15), NEG_INF, dtype=np.float64)
    alpha[0] = start + em[0]
    for t in range(1, n):
        for j in range(15):
            alpha[t, j] = em[t, j] + _logsumexp(alpha[t - 1] + trans[:, j])
    beta = np.full((n, 15), NEG_INF, dtype=np.float64)
    beta[n - 1] = end
    for t in range(n - 2, -1, -1):
        for i in range(15):
            beta[t, i] = _logsumexp(trans[i] + em[t + 1] + beta[t + 1])
    z = _logsumexp(alpha[n - 1] + end)
    if not math.isfinite(z):
        return [0] * n

    a = 0
    while a < n:
        if path[a] == 0:
            a += 1
            continue
        b = a
        while b < n and path[b] != 0:
            b += 1
        restricted = alpha[a].copy()
        restricted[0] = NEG_INF
        for t in range(a + 1, b):
            nxt = np.full(15, NEG_INF, dtype=np.float64)
            for j in range(1, 15):
                nxt[j] = em[t, j] + _logsumexp(restricted + trans[:, j])
            restricted = nxt
        mass = _logsumexp(restricted[1:] + beta[b - 1, 1:])
        if math.exp(mass - z) < min_span_prob:
            for t in range(a, b):
                path[t] = 0
        a = b
    return path


def _surface_locked(word: str) -> bool:
    if any(is_cjk(c) for c in word):
        return True
    if any(c in "。、，！？：；@/\\_`-" for c in word):
        return True
    if word.startswith("--"):
        return True
    if any(c.isdigit() for c in word) and not norm(word).isdigit():
        return True
    for a, b in zip(word, word[1:]):
        if a.islower() and b.isupper():
            return True
    if "." in word and sum(1 for p in word.split(".") if any(c.isalnum() for c in p)) > 1:
        return True
    return False


def _case_locked(word: str) -> bool:
    return _surface_locked(word) or any(c.isdigit() for c in word)


def _is_negation(bare: str) -> bool:
    return bare in NEGATIONS or bare.endswith("n't")


def _ends_terminal(word: str) -> bool:
    stem = word.rstrip(CLOSERS)
    return bool(stem) and stem[-1] in TERMINALS


def _starts_upper(word: str) -> bool:
    stripped = word.lstrip(OPENERS)
    return bool(stripped) and stripped[0].isupper()


def _is_protected(word: str, terms: frozenset[str]) -> bool:
    bare = norm(word).replace("’", "'")
    if bare in VOCAL_BACKCHANNELS:
        return bare in terms
    return (
        bare in terms
        or _case_locked(word)
        or any(is_cjk(c) for c in word)
        or "-" in word
        or _is_negation(bare)
    )


def _quotative_like(words: list[str], i: int) -> bool:
    if i == 0 or i + 1 == len(words) or norm(words[i]) != "like":
        return False
    left = norm(words[i - 1]).replace("’", "'")
    right = norm(words[i + 1]).replace("’", "'")
    return left in QUOTATIVE_LEFT and (
        words[i + 1][:1] in ('"', "“", "‘") or right in QUOTATIVE_RIGHT
    )


def _subordinate_i_mean(words: list[str], actions: list[int], i: int) -> bool:
    return (
        i > 0
        and i + 1 < len(words)
        and actions[i] == ACTION_DELETE_FILLER
        and actions[i + 1] == ACTION_DELETE_FILLER
        and norm(words[i]) == "i"
        and norm(words[i + 1]) == "mean"
        and words[i - 1][-1:].isalnum()
        and norm(words[i - 1]) in SUBORDINATORS
    )


def _grammatical_verb_like(words: list[str], i: int) -> bool:
    if i == 0 or i + 1 >= len(words) or norm(words[i]) != "like":
        return False
    prev_raw = words[i - 1]
    if not (prev_raw and (prev_raw[-1].isalnum() or prev_raw[-1] in ("'", "’"))):
        return False
    left = norm(prev_raw).replace("’", "'")
    right = norm(words[i + 1]).replace("’", "'")
    is_gerund = len(right) >= 5 and right.endswith("ing") and right not in GERUND_EXCLUDE
    is_def_obj = is_gerund or right in DEFINITE_OBJECTS
    is_any_np = is_def_obj or right in ("a", "an")
    prev2 = None
    if i >= 2 and words[i - 2] and (words[i - 2][-1].isalnum() or words[i - 2][-1] in ("'", "’")):
        prev2 = norm(words[i - 2]).replace("’", "'")
    if left in ("don't", "doesn't", "didn't"):
        return is_any_np
    if left in ("do", "does", "did"):
        return is_def_obj and prev2 is not None and prev2 not in DO_AUX_BLOCK
    if left in ("actually", "really"):
        return is_any_np and prev2 in ("i", "you", "we", "they", "who")
    return False


def _clause_boundary_repeat(words: list[str], start: int, end: int) -> bool:
    if end - start != 1 or start == 0 or end + 1 >= len(words):
        return False
    word = words[start]
    if not word.endswith(","):
        return False
    bare = norm(word)
    if bare not in ("it", "that", "this") or norm(words[end]) != bare:
        return False
    prev_raw = words[start - 1]
    if not (prev_raw and prev_raw[-1].isalnum()):
        return False
    prev = norm(prev_raw)
    if prev in CLAUSE_PREV_BLOCK:
        return False
    if start == 1 and prev in ("at", "by", "for", "from", "in", "of", "on", "to", "with"):
        return False
    next2 = norm(words[end + 1]).replace("’", "'")
    return next2 not in CLAUSE_NEXT_BLOCK


def _clause_final_actually(words: list[str], actions: list[int], start: int, end: int) -> bool:
    if end - start < 2 or norm(words[end - 1]) != "actually":
        return False
    if not any(actions[i] == ACTION_DELETE_CORRECTION for i in range(start, end)):
        return False
    stem = words[end - 1].rstrip(CLOSERS)
    return end == len(words) or _ends_terminal(words[end - 1]) or stem.endswith((";", ":"))


def _paired_replacement_allows(
    words: list[str], start: int, end: int, i: int, terms: frozenset[str]
) -> bool:
    if end >= len(words):
        return False
    word = words[i]
    bare = norm(word).replace("’", "'")
    right = words[end]
    right_bare = norm(right).replace("’", "'")
    if _is_negation(bare):
        cue_no = (
            bare == "no"
            and right_bare not in ("what", "why", "how", "where", "who", "when")
            and any(
                norm(words[j]) in ("wait", "sorry", "mean", "meant", "instead", "rather")
                for j in range(start, end)
            )
        )
        if not cue_no and not _is_negation(right_bare):
            return False
    if any(c.isdigit() for c in word) and not any(c.isdigit() for c in right):
        return False
    if any(is_cjk(c) for c in word) and not any(is_cjk(c) for c in right):
        return False
    if (_surface_locked(word) or "-" in word) and not (
        _surface_locked(right)
        or "-" in right
        or (_starts_upper(word) and _starts_upper(right))
    ):
        return False
    if bare in terms and not (
        right_bare in terms
        or _surface_locked(right)
        or (_starts_upper(word) and _starts_upper(right))
    ):
        return False
    return True


def _repeated_mask(words: list[str], actions: list[int], start: int, end: int) -> list[bool]:
    length = end - start
    valid_tail = [False] * (length + 1)
    step_end: list[tuple[int, bool] | None] = [None] * length
    valid_tail[length] = True
    for off in range(length - 1, -1, -1):
        idx = start + off
        if actions[idx] == ACTION_DELETE_FILLER and valid_tail[off + 1]:
            valid_tail[off] = True
            step_end[off] = (off + 1, False)
            continue
        for next_off in range(length, off, -1):
            if not valid_tail[next_off]:
                continue
            n = next_off - off
            if (
                end + n <= len(words)
                and all(actions[end + k] == ACTION_KEEP for k in range(n))
                and all(
                    norm(words[idx + k]) and norm(words[idx + k]) == norm(words[end + k])
                    for k in range(n)
                )
                and not (n == 1 and norm(words[idx]) in ("no", "not", "never"))
            ):
                valid_tail[off] = True
                step_end[off] = (next_off, True)
                break
    mask = [False] * length
    first_valid = next((off for off in range(length) if valid_tail[off]), None)
    if first_valid is not None:
        cur = first_valid
        while cur < length and step_end[cur] is not None:
            nxt, is_rep = step_end[cur]  # type: ignore[misc]
            if is_rep:
                for k in range(cur, nxt):
                    mask[k] = True
            cur = nxt
    return mask


def enforce_safety(
    words: list[str],
    actions: list[int],
    paired: list[bool],
    terms: frozenset[str],
) -> None:
    """Permanent safety vetoes matching Hex's safety.rs."""
    n = len(actions)
    start = 0
    while start < n:
        if actions[start] == ACTION_KEEP:
            start += 1
            continue
        if actions[start] in (ACTION_DELETE_FILLER, ACTION_DELETE_OPENER):
            kind = actions[start]
            end = start
            while end < n and actions[end] == kind:
                end += 1
        else:
            end = start
            while end < n and actions[end] != ACTION_KEEP:
                end += 1

        prev_kept = next((p for p in range(start - 1, -1, -1) if actions[p] == ACTION_KEEP), None)
        term_idx = next((i for i in range(start, end) if _ends_terminal(words[i])), None)
        if (
            prev_kept is not None
            and not _ends_terminal(words[prev_kept])
            and term_idx is not None
            and not all(actions[i] == ACTION_DELETE_FILLER for i in range(start, term_idx + 1))
        ):
            span_n = term_idx + 1 - start
            exact_repeat = (
                end + span_n <= n
                and all(actions[end + k] == ACTION_KEEP for k in range(span_n))
                and all(
                    norm(words[start + k]) and norm(words[start + k]) == norm(words[end + k])
                    for k in range(span_n)
                )
                and not (
                    span_n == 1
                    and (
                        norm(words[start]) in ("no", "not", "never")
                        or not _ends_terminal(words[end])
                    )
                )
            )
            if not exact_repeat:
                for i in range(start, term_idx + 1):
                    actions[i] = ACTION_KEEP
                start = term_idx + 1
                continue

        span_paired = start == 0 or not paired[start - 1] or actions[start - 1] != ACTION_KEEP
        repeated = _repeated_mask(words, actions, start, end)
        veto = _clause_final_actually(words, actions, start, end) or _clause_boundary_repeat(
            words, start, end
        )
        if not veto:
            for i in range(start, end):
                idiomatic_la = norm(words[i]) == "la" and (
                    (i + 1 < n and norm(words[i + 1]) == "la")
                    or (i > 0 and norm(words[i - 1]) == "la")
                )
                if (
                    _quotative_like(words, i)
                    or _grammatical_verb_like(words, i)
                    or idiomatic_la
                    or (
                        not repeated[i - start]
                        and _is_protected(words[i], terms)
                        and not (
                            span_paired
                            and paired[i]
                            and _paired_replacement_allows(words, start, end, i, terms)
                        )
                    )
                ):
                    veto = True
                    break
        if veto:
            for i in range(start, end):
                actions[i] = ACTION_KEEP
        else:
            for i in range(start, end):
                if _subordinate_i_mean(words, actions, i):
                    actions[i] = ACTION_KEEP
                    actions[i + 1] = ACTION_KEEP
        start = end

    if actions and all(a != ACTION_KEEP for a in actions):
        for i in range(n):
            actions[i] = ACTION_KEEP


def _winner(logits: np.ndarray, floor: float) -> int:
    peak = float(np.max(logits))
    if not math.isfinite(peak):
        return 0
    best = int(np.argmax(logits))
    probs_sum = float(np.sum(np.exp(logits.astype(np.float64) - peak)))
    return best if (1.0 / probs_sum) >= floor else 0


def _apply_casing(raw: str, edit: int) -> str:
    if not raw or edit == 0:
        return raw
    if edit == 1:
        return raw[0].upper() + raw[1:]
    if edit == 2:
        return raw[0].lower() + raw[1:]
    if edit == 3:
        return raw.upper()
    return raw


def _apply_punct(core: str, sep: str, edit: int, nxt: str | None) -> tuple[str, str]:
    if edit == 0 or (nxt is None and edit in (7, 8)):
        return core, sep
    end = len(core.rstrip(CLOSERS))
    bare = core[:end].rstrip(PUNCT_STRIP)
    marks = {2: ",", 3: ".", 4: "?", 5: "!", 6: ":"}
    out = f"{bare}{marks.get(edit, '')}{core[end:]}"
    gap = "".join(c for c in sep if c not in ("—", "–", "-"))
    if edit == 7:
        gap = "\n"
    elif edit == 8:
        gap = "\n- "
    elif not gap and sep and nxt is not None:
        if not is_cjk(nxt[0]) and (not bare or not is_cjk(bare[-1])):
            gap = " "
    return out, gap


def _dangling_nonseam_terminal(
    left_raw: str, at_sentence_start: bool, right_raw: str, clause_has_wh: bool
) -> bool:
    left = norm(left_raw)
    if left in ("the", "an") or left_raw == "a" or (at_sentence_start and left_raw == "A"):
        return True
    if clause_has_wh:
        return False
    right = norm(right_raw).replace("’", "'")
    return left in PREPOSITIONS and right in AUXILIARIES


def render_clean(
    atoms: Atoms,
    left_proj: np.ndarray,
    right_proj: np.ndarray,
    case_logits: np.ndarray,
    actions: list[int],
    punct_weight: np.ndarray,
    punct_bias: np.ndarray,
    decode_cfg: dict,
) -> str:
    """Reconstructs cleaned transcript with pair-projection punctuation and casing."""
    kept = [i for i, a in enumerate(actions) if a == ACTION_KEEP]
    if not kept:
        return atoms.leading + "".join(a.core + a.sep for a in atoms.items)

    min_punct = float(decode_cfg.get("min_punct_edit_prob", 0.48))
    min_nonseam = float(decode_cfg.get("min_nonseam_punct_edit_prob", 0.94))
    min_case = float(decode_cfg.get("min_case_edit_prob", 0.88))

    out: list[str] = [atoms.leading]
    prev_ended_prose = True
    prev_ended_sentence = True
    prev_survivor_end: int | None = None
    clause_has_wh = False
    n_items = len(atoms.items)

    for m, idx in enumerate(kept):
        nxt = kept[m + 1] if m + 1 < len(kept) else None
        right_bound = nxt if nxt is not None else n_items
        seam = (nxt is not None and nxt > idx + 1) or (nxt is None and idx + 1 < n_items)
        atom = atoms.items[idx]
        nxt_core = atoms.items[nxt].core if nxt is not None else None
        if norm(atom.core) in WH_WORDS:
            clause_has_wh = True

        features = np.zeros(131, dtype=np.float32)
        features[:64] = left_proj[idx]
        if nxt is not None:
            features[64:128] = right_proj[nxt]
        features[128] = 1.0 if seam else 0.0
        features[129] = (
            1.0
            if (atom.core.endswith(",") or "—" in atom.sep or "–" in atom.sep or "--" in atom.sep)
            else 0.0
        )
        features[130] = (
            1.0
            if any(_ends_terminal(atoms.items[k].core) for k in range(idx + 1, right_bound))
            else 0.0
        )
        scores = punct_weight @ features + punct_bias
        raw_punct = (
            atom.core.rstrip(CLOSERS).endswith((",", ".", "?", "!", ";", ":"))
            or "—" in atom.sep
            or "–" in atom.sep
            or "--" in atom.sep
        )
        # Whisper is a punctuated recognizer, matching Hex's conservative qwen3 policy.
        for edit in range(1, 9):
            allowed = (seam or raw_punct) and edit in (1, 2, 3, 4)
            if not allowed or (nxt is None and edit in (7, 8)):
                scores[edit] = NEG_INF

        if _surface_locked(atom.core):
            punct_edit = 0
        else:
            punct_edit = _winner(scores, min_punct if seam else min_nonseam)
        if (
            not seam
            and not raw_punct
            and punct_edit in (3, 4)
            and nxt_core is not None
            and _dangling_nonseam_terminal(atom.core, prev_ended_sentence, nxt_core, clause_has_wh)
        ):
            punct_edit = 0

        if _case_locked(atom.core):
            case_edit = 0
        else:
            case_edit = _winner(case_logits[idx], min_case)
            preserves_lower = norm(atom.core) in CLI_LOWER_COMMANDS
            if (not prev_ended_sentence or preserves_lower) and case_edit == 1:
                case_edit = 0
            deleted_from = 0 if prev_survivor_end is None else prev_survivor_end + 1
            if (
                prev_ended_prose
                and deleted_from < idx
                and case_edit != 3
                and not preserves_lower
                and any(_starts_upper(atoms.items[k].core) for k in range(deleted_from, idx))
            ):
                case_edit = 1

        core = _apply_casing(atom.core, case_edit)
        trailing = atoms.items[-1].sep if (nxt is None and seam) else atom.sep
        core, sep = _apply_punct(core, trailing, punct_edit, nxt_core)
        stem = core.rstrip(CLOSERS)
        prev_ended_prose = ("\n" in sep) or (bool(stem) and stem[-1] in TERMINALS)
        prev_ended_sentence = prev_ended_prose or stem.endswith((":", "："))
        if prev_ended_sentence:
            clause_has_wh = False
        prev_survivor_end = idx
        out.append(core)
        out.append(sep)

    return " ".join("".join(out).split())


def yink_env(name: str) -> str | None:
    """Older installs and standalone ears can still pass the original names."""
    return os.environ.get(f"YINK_{name}", os.environ.get(f"TLDRAW_SYNC_{name}"))


def model_ready(folder: Path) -> bool:
    return all((folder / name).is_file() for name in MODEL_FILES)


def ensure_cleanup_model(cache_home: str | Path, quiet: bool = False) -> Path | None:
    """Returns the verified cleanup-v3 model directory, downloading it if needed."""
    override = yink_env("CLEANUP_DIR")
    if override:
        path = Path(override)
        return path if model_ready(path) else None

    root = Path(cache_home)
    target = root / "cleanup-v3"
    if model_ready(target):
        return target

    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_path = root / "cleanup-v3.lock"
    with open(lock_path, "w") as lock_file:
        fcntl.flock(lock_file, fcntl.LOCK_EX)
        if model_ready(target):
            return target
        tmp_dir = Path(tempfile.mkdtemp(prefix="cleanup-v3-dl-", dir=str(root)))
        archive = tmp_dir / "HexCleanupTagger-3-onnx.zip"
        try:
            if not quiet:
                print("ear: fetching cleanup tagger (27 MB)", file=sys.stderr, flush=True)
            req = urllib.request.Request(MODEL_URL, headers={"User-Agent": "yink-ear"})
            hasher = hashlib.sha256()
            with urllib.request.urlopen(req, timeout=DOWNLOAD_TIMEOUT_S) as resp, open(
                archive, "wb"
            ) as dst:
                while True:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    hasher.update(chunk)
                    dst.write(chunk)
            digest = hasher.hexdigest()
            if digest != MODEL_SHA256:
                raise ValueError(f"cleanup archive sha256 mismatch: {digest}")

            stage = tmp_dir / "extracted"
            stage.mkdir(mode=0o700)
            with zipfile.ZipFile(archive) as zf:
                for member in zf.infolist():
                    if member.is_dir():
                        continue
                    base = Path(member.filename).name
                    if base not in MODEL_FILES:
                        continue
                    with zf.open(member) as src, open(stage / base, "wb") as dst:
                        shutil.copyfileobj(src, dst)
            if not model_ready(stage):
                raise ValueError("cleanup archive missing expected files")
            if target.exists():
                shutil.rmtree(target)
            os.replace(stage, target)
            return target
        except Exception as error:
            print(f"ear: cleanup model unavailable: {error}", file=sys.stderr, flush=True)
            return None
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)


class CleanupTagger:
    """Loaded CleanupTaggerV3 ONNX session and schema-3 decoder."""

    def __init__(self, folder: Path) -> None:
        import onnxruntime as ort
        from tokenizers import Tokenizer

        with open(folder / "runtime.json", "r", encoding="utf-8") as file:
            cfg = json.load(file)
        assert cfg.get("schema_version") == 3, "expected cleanup schema version 3"

        self.tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
        self.cls_id = self.tokenizer.token_to_id("[CLS]")
        self.sep_id = self.tokenizer.token_to_id("[SEP]")
        assert self.cls_id is not None and self.sep_id is not None

        self.prefix_ids: list[int] = []
        if cfg.get("prefix_tokens"):
            asr_id = self.tokenizer.token_to_id("<asr:qwen3>")
            style_id = self.tokenizer.token_to_id("<style:prose>")
            assert asr_id is not None and style_id is not None
            self.prefix_ids = [asr_id, style_id]

        self.decode_cfg = cfg.get("decode_by_asr", {}).get("qwen3") or cfg.get("decode", {})
        self.max_seq_len = min(int(cfg.get("max_seq_len", 256)), ONNX_MAX_SEQ_LEN)
        self.keep_bias = float(self.decode_cfg.get("keep_bias", 0.2))
        self.min_span_prob = float(self.decode_cfg.get("min_span_prob", 0.7))
        self.delete_openers = bool(self.decode_cfg.get("delete_openers", False))

        self.crf_start, self.crf_end, self.crf_trans = _build_action_crf(
            cfg["action_crf"], self.keep_bias
        )
        pair = cfg.get("punct_pair") or {
            "weight": cfg["punct_head"]["weights"],
            "bias": cfg["punct_head"]["bias"],
        }
        self.punct_weight = np.array(pair["weight"], dtype=np.float32)
        self.punct_bias = np.array(pair["bias"], dtype=np.float32)

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        self.session = ort.InferenceSession(
            str(folder / "cleanup_tagger_v3.int8.onnx"),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        self.output_names = [
            "action_logits",
            "left_punct_proj",
            "right_punct_proj",
            "case_logits",
            "span_logits",
        ]
        # Warm up once on load so the first voice message is fast.
        self.clean("We can, uh, ship this.")

    def _encode_word(self, word: str) -> list[int]:
        nfc = unicodedata.normalize("NFC", word)
        ids = self.tokenizer.encode(nfc, add_special_tokens=False).ids
        return ids if ids else [self.cls_id]

    def _windows(self, word_ids: list[list[int]]) -> list[tuple[int, list[int], list[int]]]:
        budget = self.max_seq_len - 2 - len(self.prefix_ids)
        assert budget >= 16, "window budget must hold words"
        n = len(word_ids)
        windows: list[tuple[int, list[int], list[int]]] = []
        start = 0
        while start < n:
            input_ids = [self.cls_id, *self.prefix_ids]
            first: list[int] = []
            end = start
            while end < n:
                toks = word_ids[end]
                if len(toks) > budget:
                    toks = toks[:budget]
                if first and (len(input_ids) - 1 - len(self.prefix_ids) + len(toks)) > budget:
                    break
                first.append(len(input_ids))
                input_ids.extend(toks)
                end += 1
            input_ids.append(self.sep_id)
            windows.append((start, input_ids, first))
            if end >= n:
                break
            step = max(1, (end - start) - WINDOW_OVERLAP_ATOMS)
            start += step
        return windows

    def clean(self, text: str, protected_terms: Iterable[str] = ()) -> str:
        if not text or not text.strip() or len(text) > INPUT_CHARS_MAX:
            return text
        atoms = atoms_of(text)
        n = len(atoms.items)
        if n == 0:
            return text
        word_ids = [self._encode_word(w) for w in atoms.model_words()]
        action_logits = np.zeros((n, 15), dtype=np.float32)
        left_proj = np.zeros((n, 64), dtype=np.float32)
        right_proj = np.zeros((n, 64), dtype=np.float32)
        case_logits = np.zeros((n, 4), dtype=np.float32)
        margins = [0] * n

        for w_start, input_ids, first in self._windows(word_ids):
            inp = np.array([input_ids], dtype=np.int64)
            mask = np.ones_like(inp)
            a_out, l_out, r_out, c_out, _ = self.session.run(
                self.output_names, {"input_ids": inp, "attention_mask": mask}
            )
            count = len(first)
            for local, tok_pos in enumerate(first):
                idx = w_start + local
                margin = min(local, count - 1 - local) + 1
                if margin > margins[idx]:
                    action_logits[idx] = a_out[0, tok_pos]
                    left_proj[idx] = l_out[0, tok_pos]
                    right_proj[idx] = r_out[0, tok_pos]
                    case_logits[idx] = c_out[0, tok_pos]
                    margins[idx] = margin

        if any(m == 0 for m in margins) or not np.isfinite(action_logits).all():
            return text

        emissions = action_logits.copy()
        if not self.delete_openers:
            emissions[:, 1] = NEG_INF
            emissions[:, 2] = NEG_INF

        states = crf_gated_decode(
            emissions, self.crf_start, self.crf_end, self.crf_trans, self.min_span_prob
        )
        actions = [_state_to_action(s) for s in states]
        paired = [s >= 11 for s in states]
        words = [a.core for a in atoms.items]
        terms = frozenset(
            piece
            for raw in protected_terms
            for piece in (norm(raw), *(norm(p) for p in raw.split()))
            if piece
        )
        enforce_safety(words, actions, paired, terms)
        return render_clean(
            atoms,
            left_proj,
            right_proj,
            case_logits,
            actions,
            self.punct_weight,
            self.punct_bias,
            self.decode_cfg,
        )


def _extract_brief_terms(brief_path: Path) -> list[str]:
    """Extracts board title and agent names from a board's brief.md."""
    try:
        head = brief_path.read_text(encoding="utf-8", errors="ignore")[:4096]
    except OSError:
        return []
    terms: list[str] = []
    for line in head.splitlines():
        if line.startswith("# "):
            title = line[2:].split(":", 1)[0].strip()
            if title and len(title) <= 32 and title.lower() != "untitled":
                terms.append(title)
        elif "Agents on it:" in line:
            after = line.split("Agents on it:", 1)[1].rstrip(".")
            for agent in after.split(","):
                name = agent.strip()
                if name and len(name) <= 32:
                    terms.append(name)
            break
    return terms


def is_prompt_echo(transcript: str, prompt: str) -> bool:
    """True when Whisper echoed its initial_prompt on silence/noise."""
    if not transcript or not prompt:
        return False
    t = " ".join(transcript.lower().split()).strip("., ")
    p = " ".join(prompt.lower().split()).strip("., ")
    if not t:
        return False
    return t == p or (len(t) >= 16 and p.startswith(t))


@dataclasses.dataclass(frozen=True)
class Vocabulary:
    terms: tuple[str, ...]
    sounds_like: tuple[tuple[re.Pattern[str], str], ...]
    prompt_terms: tuple[str, ...] = ()

    def whisper_prompt(self) -> str:
        # Whisper treats initial_prompt as prior transcript text: automatic board names hurt
        # punctuation and can drop opening words, so only user-configured vocab terms go here.
        if not self.prompt_terms:
            return ""
        parts: list[str] = []
        used = 0
        for term in self.prompt_terms:
            if len(parts) >= PROMPT_TERMS_MAX:
                break
            add = len(term) + (2 if parts else 0)
            if used + add + 1 > PROMPT_CHARS_MAX:
                break
            parts.append(term)
            used += add
        return ", ".join(parts) + "." if parts else ""

    def apply_sounds_like(self, text: str) -> str:
        if not text or not self.sounds_like:
            return text
        out = text
        for pattern, replacement in self.sounds_like:
            def _sub(match: re.Match[str], rep: str = replacement) -> str:
                src = match.group(0)
                if src[:1].isupper() and rep == rep.lower() and rep[:1].isalpha():
                    return rep[0].upper() + rep[1:]
                return rep

            out = pattern.sub(_sub, out)
        return out


def build_vocabulary(
    user_terms: Iterable[str] = (),
    sounds_like: dict[str, str] | None = None,
    boards_dir: str | Path | None = None,
    session_id: str | None = None,
) -> Vocabulary:
    """Merges voice.toml vocabulary with automatic board/agent names from brief.md."""
    seen: set[str] = set()
    ordered: list[str] = []
    prompt_ordered: list[str] = []

    def add(term: str, for_prompt: bool = True) -> None:
        cleaned = " ".join(term.split()).strip()
        if not cleaned or len(cleaned) > 64 or len(ordered) >= VOCAB_TERMS_MAX:
            return
        key = cleaned.lower()
        if key in seen:
            return
        seen.add(key)
        ordered.append(cleaned)
        if for_prompt:
            prompt_ordered.append(cleaned)

    add("Yink", for_prompt=False)
    for term in user_terms:
        if isinstance(term, str):
            add(term, for_prompt=True)

    compiled: list[tuple[re.Pattern[str], str]] = []
    if sounds_like:
        pairs = [
            (k.strip(), v.strip())
            for k, v in sounds_like.items()
            if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip()
        ]
        # Longest phrase first so multi-word corrections match before single words.
        pairs.sort(key=lambda item: len(item[0]), reverse=True)
        for heard, target in pairs:
            add(target, for_prompt=False)
            pattern = re.compile(rf"(?<!\w){re.escape(heard)}(?!\w)", re.IGNORECASE)
            compiled.append((pattern, target))

    root = Path(
        boards_dir
        or yink_env("BOARDS_DIR")
        or os.path.expanduser("~/tldraw-sync/boards")
    )
    if root.is_dir():
        target_brief: Path | None = None
        other_briefs: list[Path] = []
        try:
            for entry in sorted(root.iterdir()):
                brief = entry / "brief.md"
                if not brief.is_file():
                    continue
                if session_id and f"({session_id})" in entry.name:
                    target_brief = brief
                else:
                    other_briefs.append(brief)
        except OSError:
            pass

        if target_brief is not None:
            for term in _extract_brief_terms(target_brief):
                add(term, for_prompt=False)
        for brief in other_briefs:
            for term in _extract_brief_terms(brief):
                add(term, for_prompt=False)

    return Vocabulary(tuple(ordered), tuple(compiled), tuple(prompt_ordered))


class BoardVocabCache:
    """Caches board brief.md vocabulary by session with a short TTL."""

    def __init__(self, ttl_s: float = 15.0) -> None:
        self.ttl_s = ttl_s
        self._cache: dict[str, tuple[float, Vocabulary]] = {}

    def get(
        self,
        user_terms: Iterable[str],
        sounds_like: dict[str, str],
        session_id: str | None,
        boards_dir: str | Path | None = None,
    ) -> Vocabulary:
        key = session_id or ""
        now = time.monotonic()
        cached = self._cache.get(key)
        if cached is not None and (now - cached[0]) < self.ttl_s:
            return cached[1]
        vocab = build_vocabulary(
            user_terms=user_terms,
            sounds_like=sounds_like,
            boards_dir=boards_dir,
            session_id=session_id,
        )
        if len(self._cache) >= 32:
            self._cache.clear()
        self._cache[key] = (now, vocab)
        return vocab


SESSION_DIR_RE = re.compile(r"board-(?:ear|early|take)-([0-9a-f]{8,32})-")


def session_from_path(audio_path: str) -> str | None:
    match = SESSION_DIR_RE.search(os.path.basename(os.path.dirname(audio_path)))
    return match.group(1) if match else None
