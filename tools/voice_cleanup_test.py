"""Unit tests for tools/voice_cleanup.py and tools/hear.py config/vocab integration."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import voice_cleanup as vc


class AtomizationTest(unittest.TestCase):
    def test_lossless_boundaries(self) -> None:
        cases = [
            ("So—um—the", ["So", "um", "the"]),
            ("嗯，useState很好。", ["嗯", "，", "useState", "很", "好", "。"]),
            ("a--um–b", ["a", "um", "b"]),
            ("--no-verify follow-up", ["--no-verify", "follow-up"]),
            (
                "https://x.test/a--b?q=中 a@b.test",
                ["https://x.test/a--b?q=中", "a@b.test"],
            ),
            ('  “hello,”\tworld!  ', ["“hello,”", "world!"]),
        ]
        for text, expected in cases:
            atoms = vc.atoms_of(text)
            self.assertEqual([a.core for a in atoms.items], expected)
            rebuilt = atoms.leading + "".join(a.core + a.sep for a in atoms.items)
            self.assertEqual(rebuilt, text)


class CrfTest(unittest.TestCase):
    def test_structural_masks_prevent_half_spans(self) -> None:
        raw = {
            "start": [0.0] * 15,
            "end": [0.0] * 15,
            "trans": [[0.0] * 15 for _ in range(15)],
        }
        start, end, trans = vc._build_action_crf(raw, 0.0)
        for begin, inside, finish in ((4, 5, 6), (8, 9, 10), (11, 12, 13)):
            em = np.zeros((3, 15), dtype=np.float32)
            em[0, begin] = 20.0
            em[1, inside] = 20.0
            em[2, 0] = 10.0
            path = vc.crf_gated_decode(em, start, end, trans, 0.0)
            self.assertEqual(path, [begin, inside, finish])
            self.assertEqual(end[begin], vc.NEG_INF)
            self.assertEqual(end[inside], vc.NEG_INF)
        self.assertEqual(start[13], vc.NEG_INF)

    def test_joint_span_posterior_gate(self) -> None:
        raw = {
            "start": [0.0] * 15,
            "end": [0.0] * 15,
            "trans": [[0.0] * 15 for _ in range(15)],
        }
        start, end, trans = vc._build_action_crf(raw, 0.0)
        # Only states 0 (KEEP) and 3 (S_FILLER) compete cleanly.
        em = np.full((3, 15), -40.0, dtype=np.float32)
        em[0, 0], em[0, 3] = 0.0, 0.5
        em[1, 0], em[1, 3] = 0.0, 0.5
        em[2, 0], em[2, 3] = 10.0, 0.0
        # Per-token marginal is ~0.622, but joint posterior of deleting both is ~0.387.
        self.assertEqual(vc.crf_gated_decode(em, start, end, trans, 0.5), [0, 0, 0])
        self.assertEqual(vc.crf_gated_decode(em, start, end, trans, 0.35), [3, 3, 0])


class SafetyTest(unittest.TestCase):
    def test_protects_terms_negations_and_code(self) -> None:
        words = ["Keep", "Haiku", "and", "not", "useState"]
        actions = [
            vc.ACTION_KEEP,
            vc.ACTION_DELETE_RESTART,
            vc.ACTION_KEEP,
            vc.ACTION_DELETE_RESTART,
            vc.ACTION_DELETE_RESTART,
        ]
        vc.enforce_safety(words, actions, [False] * 5, frozenset({"haiku"}))
        self.assertEqual(actions, [vc.ACTION_KEEP] * 5)

    def test_protects_quotative_and_grammatical_like_and_subordinate_i_mean(self) -> None:
        words = ["I", "do", "like", "the", "app"]
        actions = [vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_DELETE_FILLER, vc.ACTION_KEEP, vc.ACTION_KEEP]
        vc.enforce_safety(words, actions, [False] * 5, frozenset())
        self.assertEqual(actions[2], vc.ACTION_KEEP)

        words2 = ["She", "was", "like", "wait", "stop"]
        actions2 = [vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_DELETE_FILLER, vc.ACTION_KEEP, vc.ACTION_KEEP]
        vc.enforce_safety(words2, actions2, [False] * 5, frozenset())
        self.assertEqual(actions2[2], vc.ACTION_KEEP)

        words3 = ["what", "I", "mean", "is", "um", "this"]
        actions3 = [
            vc.ACTION_KEEP,
            vc.ACTION_DELETE_FILLER,
            vc.ACTION_DELETE_FILLER,
            vc.ACTION_KEEP,
            vc.ACTION_DELETE_FILLER,
            vc.ACTION_KEEP,
        ]
        vc.enforce_safety(words3, actions3, [False] * 6, frozenset())
        self.assertEqual(actions3, [vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_DELETE_FILLER, vc.ACTION_KEEP])

    def test_all_delete_is_restored(self) -> None:
        words = ["Um,", "uh"]
        actions = [vc.ACTION_DELETE_FILLER, vc.ACTION_DELETE_FILLER]
        vc.enforce_safety(words, actions, [False, False], frozenset())
        self.assertEqual(actions, [vc.ACTION_KEEP, vc.ACTION_KEEP])


class RenderTest(unittest.TestCase):
    def test_scalar_zero_casing_and_dash_seam(self) -> None:
        self.assertEqual(vc._apply_casing("useState", 1), "UseState")
        self.assertEqual(vc._apply_casing("IPhone", 2), "iPhone")
        self.assertEqual(vc._apply_punct("So", "—", 1, "the"), ("So", " "))

    def test_render_strips_filler_and_promotes_sentence_cap(self) -> None:
        atoms = vc.atoms_of("Um, ship it.")
        n = len(atoms.items)
        left = np.zeros((n, 64), dtype=np.float32)
        right = np.zeros((n, 64), dtype=np.float32)
        case = np.zeros((n, 4), dtype=np.float32)
        pw = np.zeros((9, 131), dtype=np.float32)
        pb = np.zeros(9, dtype=np.float32)
        pb[0] = 10.0
        actions = [vc.ACTION_DELETE_FILLER, vc.ACTION_KEEP, vc.ACTION_KEEP]
        out = vc.render_clean(atoms, left, right, case, actions, pw, pb, {})
        self.assertEqual(out, "Ship it.")


class VocabularyTest(unittest.TestCase):
    def test_voice_environment_prefers_yink_and_keeps_old_installs(self) -> None:
        with patch.dict(os.environ, {"TLDRAW_SYNC_VOICE_CLEANUP": "1"}, clear=True):
            self.assertEqual(vc.yink_env("VOICE_CLEANUP"), "1")
            os.environ["YINK_VOICE_CLEANUP"] = "0"
            self.assertEqual(vc.yink_env("VOICE_CLEANUP"), "0")
            self.assertIsNone(vc.yink_env("CLEANUP_DIR"))

    def test_board_brief_priority_and_sounds_like(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            boards = Path(tmp)
            a = boards / "Mechanics (acc4ecca1f00000c)"
            b = boards / "Board UX (7592756392000006)"
            a.mkdir()
            b.mkdir()
            (a / "brief.md").write_text(
                "# Mechanics: the board now\n6 pages. Agents on it: Heron, Flint.\n",
                encoding="utf-8",
            )
            (b / "brief.md").write_text(
                "# Board UX: the board now\n2 pages. Agents on it: Sage, Fern.\n",
                encoding="utf-8",
            )
            vocab = vc.build_vocabulary(
                user_terms=["Hex"],
                sounds_like={"hyco": "Haiku", "back and": "backend", "heck": "Hex"},
                boards_dir=boards,
                session_id="acc4ecca1f00000c",
            )
            self.assertEqual(vocab.terms[:5], ("Yink", "Hex", "backend", "Haiku", "Mechanics"))
            self.assertIn("Heron", vocab.terms)
            self.assertIn("Flint", vocab.terms)
            self.assertIn("Sage", vocab.terms)
            # Only explicit user vocab goes to Whisper's initial_prompt; board names stay protected.
            self.assertEqual(vocab.whisper_prompt(), "Hex.")
            empty_prompt_vocab = vc.build_vocabulary(boards_dir=boards, session_id="acc4ecca1f00000c")
            self.assertEqual(empty_prompt_vocab.whisper_prompt(), "")
            self.assertIn("Heron", empty_prompt_vocab.terms)

            fixed = vocab.apply_sounds_like("Optional heck back and with hyco, check backend.")
            self.assertEqual(fixed, "Optional Hex backend with Haiku, check backend.")
            # Must not match substrings inside words (e.g. "check" must not become "cHex").
            self.assertEqual(vocab.apply_sounds_like("check this"), "check this")

    def test_prompt_echo_and_session_from_path(self) -> None:
        prompt = "Yink, Mechanics, Heron, Flint."
        self.assertTrue(vc.is_prompt_echo("Yink, Mechanics, Heron, Flint.", prompt))
        self.assertTrue(vc.is_prompt_echo("Yink, Mechanics, Heron", prompt))
        self.assertFalse(vc.is_prompt_echo("Can Heron check the build?", prompt))
        self.assertEqual(
            vc.session_from_path("/tmp/board-ear-acc4ecca1f00000c-abc/voice-1.webm"),
            "acc4ecca1f00000c",
        )
        self.assertIsNone(vc.session_from_path("/tmp/other/said.webm"))


class LiveModelTest(unittest.TestCase):
    folder = vc.yink_env("CLEANUP_DIR")

    @unittest.skipUnless(
        folder and vc.model_ready(Path(folder)),
        "live cleanup-v3 model directory not provided",
    )
    def test_live_tagger_cleans_fillers_and_corrections(self) -> None:
        tagger = vc.CleanupTagger(Path(self.folder))
        self.assertEqual(tagger.clean("We can, uh, ship today."), "We can ship today.")
        self.assertEqual(
            tagger.clean("Send the report on Tuesday, no wait, Wednesday."),
            "Send the report on Wednesday.",
        )
        self.assertEqual(
            tagger.clean("Keep useState and --no-verify unchanged.", ["useState"]),
            "Keep useState and --no-verify unchanged.",
        )


if __name__ == "__main__":
    unittest.main()
