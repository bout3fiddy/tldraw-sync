#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "mlx-whisper; sys_platform == 'darwin' and platform_machine == 'arm64'",
#   "faster-whisper; sys_platform != 'darwin' or platform_machine != 'arm64'",
#   "av<19; sys_platform != 'darwin' or platform_machine != 'arm64'",  # 19 broke faster-whisper 1.2.1
# ]
# ///
# The ear: one resident transcriber for every agent on this computer: on Apple silicon with
# mlx-whisper, on its GPU; elsewhere, as on Linux, with faster-whisper, on an NVIDIA GPU or the CPU.
# Each listener runs this file (whiteboard-listen --transcriber-stays). The first to run starts
# the ear, which loads the speech models once; each one after only passes it recordings, over a
# socket only this user can open. An agent started on another board hears at once, with no
# model of its own to load. The ear goes after half an hour with no listener.
#
# A growing phrase (phrase-<n>-so-far.*) is heard by the small model, so words show at once;
# a whole phrase or a voice message by the better one, so the words that are kept are right.
# A voice message heard as it is recorded (voice-<draft>-so-far.*, then voice-<draft>.* once
# sent) is heard a stretch at a time, cut at the speaker's pauses, and each stretch once: when
# it is sent, only what came after the last pause is new.
import fcntl, os, platform, queue, re, socket, subprocess, sys, threading, time

HOME = os.environ.get("TLDRAW_SYNC_EAR_HOME") or os.path.expanduser("~/.cache/tldraw-sync")
SOCKET = os.path.join(HOME, "ear.sock")
IDLE_S = 30 * 60
QUICK = "mlx-community/whisper-base-mlx"
GOOD = "mlx-community/whisper-large-v3-turbo"
APPLE = sys.platform == "darwin" and platform.machine() == "arm64"


# The two models, and what hears with them: (sample rate, load_audio(path), heard(sound, name)).
# Both are used from the one thread that loaded them: MLX keeps its GPU stream per thread.
def models_mlx():
    import mlx.core as mx, mlx_whisper
    from mlx_whisper.audio import SAMPLE_RATE, load_audio
    from mlx_whisper.load_models import load_model
    from mlx_whisper.transcribe import ModelHolder

    models = {name: load_model(name, dtype=mx.float16) for name in (QUICK, GOOD)}

    def heard(sound, name):
        ModelHolder.model, ModelHolder.model_path = models[name], name  # no reload
        words = mlx_whisper.transcribe(
            sound, path_or_hf_repo=name, language="en", condition_on_previous_text=False,
            word_timestamps=True, hallucination_silence_threshold=1.0,
        )
        return " ".join(words["text"].split())

    return SAMPLE_RATE, load_audio, heard


# The same models for faster-whisper, which reads the recording itself (no ffmpeg needed).
def models_faster():
    import ctranslate2
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio

    gpu = ctranslate2.get_cuda_device_count() > 0
    device, kind = ("cuda", "float16") if gpu else ("cpu", "int8")
    named = {QUICK: "base", GOOD: "large-v3-turbo"}
    models = {name: WhisperModel(named[name], device=device, compute_type=kind) for name in named}

    def heard(sound, name):
        said, _ = models[name].transcribe(
            sound, language="en", condition_on_previous_text=False,
            word_timestamps=True, hallucination_silence_threshold=1.0,
        )
        return " ".join(" ".join(part.text for part in said).split())

    return 16000, lambda path: decode_audio(path, sampling_rate=16000), heard


def ear():
    os.makedirs(HOME, mode=0o700, exist_ok=True)
    lock = open(os.path.join(HOME, "ear.lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return  # another ear has it
    if os.path.exists(SOCKET):
        os.unlink(SOCKET)  # left by an ear that died: the lock says none is running
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(SOCKET)
    os.chmod(SOCKET, 0o600)
    server.listen(16)

    import numpy as np

    SAMPLE_RATE, load_audio, heard = models_mlx() if APPLE else models_faster()
    jobs = queue.PriorityQueue()  # a voice message still being recorded waits behind the rest
    order = iter(range(1 << 62))
    state = {"listeners": 0, "quiet_since": time.time()}

    # Recordings from every listener wait their turn, and are heard on the thread that loaded
    # the models.
    def hear(path):
        voice = re.match(r"voice-([0-9a-f-]{36})(-so-far)?\.", os.path.basename(path))
        if voice:
            return hear_voice(path, voice.group(1), voice.group(2) is None)
        return heard(path, QUICK if "-so-far" in os.path.basename(path) else GOOD)

    drafts = {}  # draft: where its next stretch starts, the words before it, when last heard
    sent = {}  # draft: when its message was heard whole; later sound of it is not heard
    frame = SAMPLE_RATE // 50  # 20 ms
    pause = 25  # frames of quiet, half a second, that end a stretch

    # Which 20 ms frames are quiet. Quiet is measured against the recording's own floor, so a
    # loud room cuts as a still one.
    def quiet_frames(sound):
        count = len(sound) // frame
        if count == 0:
            return np.ones(0, dtype=bool)
        loud = np.sqrt((sound[: count * frame].reshape(count, frame) ** 2).mean(axis=1))
        return loud < max(float(np.percentile(loud, 10)) * 3, 0.004)

    # Where the speaker paused after `start`: the middle of each half second of quiet.
    def pauses(quiet, start):
        cuts, run = [], 0
        for at in range(start // frame, len(quiet)):
            run = run + 1 if quiet[at] else 0
            if run == pause:
                cuts.append((at - pause // 2) * frame)
        return cuts

    def hear_voice(path, draft, whole):
        now = time.time()
        for old in [d for d, kept in drafts.items() if now - kept["at"] > 900]:
            del drafts[old]
        for old in [d for d, at in sent.items() if now - at > 900]:
            del sent[old]
        if draft in sent:
            return "" if not whole else heard(path, GOOD)
        if whole and draft not in drafts:
            return heard(path, GOOD)  # never heard while recorded: all of it, at once
        kept = drafts.setdefault(draft, {"start": 0, "words": [], "at": 0})
        kept["at"] = now
        sound = load_audio(path)
        quiet = quiet_frames(sound)
        for cut in pauses(quiet, kept["start"]):
            if cut - kept["start"] >= SAMPLE_RATE:  # a stretch is a second at least
                kept["words"].append(heard(sound[kept["start"] : cut], GOOD))
                kept["start"] = cut
        if whole:
            # The last words, unless what follows the last pause is quiet: heard already.
            if not quiet[kept["start"] // frame :].all():
                kept["words"].append(heard(sound[kept["start"] :], GOOD))
            del drafts[draft]
            sent[draft] = now
        return " ".join(words for words in kept["words"] if words)

    def serve(conn):
        state["listeners"] += 1
        try:
            with conn, conn.makefile("r") as lines:
                for line in lines:
                    path, reply = line.strip(), queue.Queue()
                    early = re.match(r"voice-.*-so-far\.", os.path.basename(path)) is not None
                    jobs.put((int(early), next(order), path, reply))
                    conn.sendall((reply.get() + "\n").encode())
        except OSError:
            pass
        finally:
            state["listeners"] -= 1
            state["quiet_since"] = time.time()

    def leave_when_idle():
        while True:
            time.sleep(60)
            if state["listeners"] == 0 and time.time() - state["quiet_since"] > IDLE_S:
                os.unlink(SOCKET)
                os._exit(0)

    def accept():
        while True:
            conn, _ = server.accept()
            threading.Thread(target=serve, args=(conn,), daemon=True).start()

    threading.Thread(target=leave_when_idle, daemon=True).start()
    threading.Thread(target=accept, daemon=True).start()
    while True:
        _, _, path, reply = jobs.get()
        try:
            reply.put(hear(path) if path else "")
        except Exception as error:
            reply.put("")
            print(f"hear failed: {error}", file=sys.stderr, flush=True)


def reach():
    def connect():
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        conn.connect(SOCKET)
        return conn

    try:
        return connect()
    except OSError:
        pass
    os.makedirs(HOME, mode=0o700, exist_ok=True)
    log = open(os.path.join(HOME, "ear.log"), "a")
    subprocess.Popen(
        [sys.executable, "-u", os.path.abspath(__file__), "--ear"],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=log, start_new_session=True,
    )
    deadline = time.time() + 30
    while time.time() < deadline:
        try:
            return connect()
        except OSError:
            time.sleep(0.05)
    return None


class Listener:
    def __init__(self):
        self.conn = None

    def ask(self, path):
        for _ in range(2):  # an ear that went away is started again, once
            if self.conn is None:
                self.conn = reach()
                self.answers = self.conn and self.conn.makefile("r")
            if self.conn is None:
                return ""
            try:
                self.conn.sendall((path + "\n").encode())
                words = self.answers.readline()
                if words.endswith("\n"):
                    return words.strip()
            except OSError:
                pass
            self.conn = None
        return ""


if sys.argv[1:] == ["--ear"]:
    ear()
elif sys.argv[1:]:
    print(Listener().ask(os.path.abspath(sys.argv[1])), flush=True)
else:
    listener = Listener()
    listener.ask("")  # reach the ear now, so its models load before anything is said
    for line in sys.stdin:
        print(listener.ask(line.strip()) if line.strip() else "", flush=True)
