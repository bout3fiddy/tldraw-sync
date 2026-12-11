#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "mlx-whisper; sys_platform == 'darwin' and platform_machine == 'arm64'",
#   "faster-whisper; sys_platform != 'darwin' or platform_machine != 'arm64'",
#   "av<19; sys_platform != 'darwin' or platform_machine != 'arm64'",  # 19 broke faster-whisper 1.2.1
#   "onnxruntime",
#   "tokenizers",
# ]
# ///
# The ear: one resident transcriber for every agent on this computer: on Apple silicon with
# mlx-whisper, on its GPU; elsewhere, as on Linux, with faster-whisper, on an NVIDIA GPU or, with
# smaller English models, the CPU. Or, as ~/.config/tldraw-sync/voice.toml chooses, by a service
# with the person's own key: OpenAI or Groq, or another that answers as OpenAI does (url, model).
# An ear whose voice.toml changes goes after its next recording; the one after starts anew.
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
import fcntl, io, os, platform, queue, re, socket, subprocess, sys, sysconfig, threading, time
import tomllib, urllib.request, uuid, wave
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voice_cleanup import (
    BoardVocabCache,
    CleanupTagger,
    ensure_cleanup_model,
    is_prompt_echo,
    model_ready,
    session_from_path,
)

HOME = os.environ.get("TLDRAW_SYNC_EAR_HOME") or os.path.expanduser("~/.cache/tldraw-sync")
SOCKET = os.path.join(HOME, "ear.sock")
IDLE_S = 30 * 60
CACHE_BYTES = 1 << 30  # what MLX may keep of the GPU buffers it frees
REST_S = 10  # a quiet spell, after which it keeps none
QUICK = "mlx-community/whisper-base-mlx"
GOOD = "mlx-community/whisper-large-v3-turbo"
FASTER_GPU = {QUICK: "base", GOOD: "large-v3-turbo"}
FASTER_CPU = {QUICK: "base.en", GOOD: "small.en"}
APPLE = sys.platform == "darwin" and platform.machine() == "arm64"
CONFIG = os.path.join(
    os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "tldraw-sync", "voice.toml"
)
SERVICES = {  # where each service hears, and with which model
    "openai": ("https://api.openai.com/v1/audio/transcriptions", "gpt-4o-mini-transcribe"),
    "groq": ("https://api.groq.com/openai/v1/audio/transcriptions", "whisper-large-v3-turbo"),
}


# Where recordings are heard: here, unless voice.toml names a service and the key for it.
# Also reads optional vocabulary hints, sounds-like replacements, and cleanup switch.
def chosen():
    base = {"hear": "here", "cleanup": True, "vocab": [], "sounds_like": {}}
    if os.environ.get("TLDRAW_SYNC_VOICE_CLEANUP") == "0":
        base["cleanup"] = False
    try:
        with open(CONFIG, "rb") as file:
            told = tomllib.load(file)
    except FileNotFoundError:
        return base
    except (OSError, tomllib.TOMLDecodeError) as error:
        print(f"voice.toml: {error}; hearing here", file=sys.stderr, flush=True)
        return base
    if isinstance(told.get("cleanup"), bool) and os.environ.get("TLDRAW_SYNC_VOICE_CLEANUP") != "0":
        base["cleanup"] = told["cleanup"]
    if isinstance(told.get("vocab"), list):
        base["vocab"] = [term for term in told["vocab"] if isinstance(term, str)]
    if isinstance(told.get("sounds_like"), dict):
        base["sounds_like"] = {
            k: v for k, v in told["sounds_like"].items()
            if isinstance(k, str) and isinstance(v, str)
        }
    hear, key = told.get("hear", "here"), told.get("key")
    if hear == "here":
        return base
    if hear not in SERVICES or not isinstance(key, str) or not key:
        print(f"voice.toml: hear {hear!r} is one of here, {', '.join(SERVICES)}, and a service"
              " needs its key; hearing here", file=sys.stderr, flush=True)
        return base
    url, model = SERVICES[hear]
    return {
        **base,
        "hear": hear,
        "key": key,
        "url": told.get("url", url),
        "model": told.get("model", model),
    }


def config_stamp():
    try:
        return os.stat(CONFIG).st_mtime_ns
    except OSError:
        return None


# The packages this ear runs from. uv can build its environment anew under a running ear, when
# the script's needs change or its cache is cleared, and what the ear had not yet read is gone:
# on 2026-12-08 the quick model's mel filters went so, and every phrase heard as it was said
# came back empty. An ear whose packages change goes before its next recording, and the
# listener that sent it starts one that reads them anew. Only the folder itself is compared:
# what lands in it as the ear runs, such as compiled bytecode, is no change.
def packages_stamp():
    try:
        return os.stat(sysconfig.get_paths()["purelib"]).st_ino
    except OSError:
        return None


# The two models, and what hears with them: (sample rate, load_audio(path), heard(sound, name),
# rest()). Both are used from the one thread that loaded them: MLX keeps its GPU stream per thread.
# rest() gives back what the models held only while hearing; it is called after a quiet spell.
def models_mlx():
    import mlx.core as mx, mlx_whisper
    from mlx_whisper.audio import SAMPLE_RATE, load_audio
    from mlx_whisper.load_models import load_model
    from mlx_whisper.transcribe import ModelHolder

    models = {name: load_model(name, dtype=mx.float16) for name in (QUICK, GOOD)}
    # MLX keeps the GPU buffers it frees, to reuse them, up to a limit as large as the
    # computer's memory. Each recording is a new length, so each needs buffers of new sizes,
    # and the kept ones only grew: 4.4 GB beside 1.8 GB of models after 8 hours (2026-12-11).
    # Keep at most CACHE_BYTES, and none after REST_S with nothing to hear.
    mx.set_cache_limit(CACHE_BYTES)

    def heard(sound, name, prompt=""):
        ModelHolder.model, ModelHolder.model_path = models[name], name  # no reload
        kwargs = {
            "path_or_hf_repo": name,
            "language": "en",
            "condition_on_previous_text": False,
            "word_timestamps": True,
            "hallucination_silence_threshold": 1.0,
        }
        if prompt:
            kwargs["initial_prompt"] = prompt
        words = mlx_whisper.transcribe(sound, **kwargs)
        text = " ".join(words["text"].split())
        return "" if is_prompt_echo(text, prompt) else text

    return SAMPLE_RATE, load_audio, heard, mx.clear_cache


# The same models for faster-whisper, which reads the recording itself (no ffmpeg needed).
def models_faster():
    import ctranslate2
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio

    # On a CPU the large model hears 12 s of speech in 5 s even on fast cores, so the CPU gets
    # the small English ones: 2 s, and 0.8 s for the words shown while the person speaks.
    gpu = ctranslate2.get_cuda_device_count() > 0
    device, kind = ("cuda", "float16") if gpu else ("cpu", "int8")
    named = FASTER_GPU if gpu else FASTER_CPU
    models = {name: WhisperModel(named[name], device=device, compute_type=kind) for name in named}

    def heard(sound, name, prompt=""):
        kwargs = {
            "language": "en",
            "condition_on_previous_text": False,
            "word_timestamps": True,
            "hallucination_silence_threshold": 1.0,
        }
        if prompt:
            kwargs["initial_prompt"] = prompt
        said, _ = models[name].transcribe(sound, **kwargs)
        text = " ".join(" ".join(part.text for part in said).split())
        return "" if is_prompt_echo(text, prompt) else text

    return 16000, lambda path: decode_audio(path, sampling_rate=16000), heard, lambda: None


# A service hears what it is sent: a recording as it came, a stretch of one as a WAV. Here only
# the sound is read, to cut it at the speaker's pauses; no model is loaded.
def models_service(service):
    if APPLE:
        from mlx_whisper.audio import SAMPLE_RATE, load_audio
    else:
        from faster_whisper.audio import decode_audio

        SAMPLE_RATE = 16000
        load_audio = lambda path: decode_audio(path, sampling_rate=SAMPLE_RATE)  # noqa: E731
    import numpy as np

    def wav(sound):
        out = io.BytesIO()
        with wave.open(out, "wb") as made:
            made.setnchannels(1)
            made.setsampwidth(2)
            made.setframerate(SAMPLE_RATE)
            made.writeframes((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())
        return out.getvalue()

    def heard(sound, name, prompt=""):
        if isinstance(sound, str):
            with open(sound, "rb") as file:
                data, called = file.read(), os.path.basename(sound)
        else:
            data, called = wav(sound), "stretch.wav"
        mark = uuid.uuid4().hex
        fields = {"model": service["model"], "language": "en", "response_format": "text"}
        if prompt:
            fields["prompt"] = prompt
        body = b"".join(
            f'--{mark}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{value}\r\n'.encode()
            for field, value in fields.items()
        )
        body += (f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="{called}"\r\n'
                 "Content-Type: application/octet-stream\r\n\r\n").encode() + data
        body += f"\r\n--{mark}--\r\n".encode()
        asked = urllib.request.Request(service["url"], data=body, method="POST", headers={
            "Authorization": f"Bearer {service['key']}",
            "Content-Type": f"multipart/form-data; boundary={mark}",
        })
        with urllib.request.urlopen(asked, timeout=30) as answer:
            text = " ".join(answer.read().decode("utf-8").split())
            return "" if is_prompt_echo(text, prompt) else text

    return SAMPLE_RATE, load_audio, heard, lambda: None


def models():
    service = chosen()
    print(f"ear: hearing {service['hear']}", file=sys.stderr, flush=True)
    if service["hear"] != "here":
        return models_service(service)
    return models_mlx() if APPLE else models_faster()


# The speech models this computer hears with, fetched before anything is said, as install asks:
# "got <bytes> <total>" twice a second as they come, then "done". A service needs none.
def fetch():
    # Plain downloads grow in the cache as they come, so they can be counted; quiet, as the
    # count is what is shown.
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    import fnmatch
    from huggingface_hub import HfApi, snapshot_download
    from huggingface_hub.constants import HF_HUB_CACHE

    if chosen()["cleanup"]:
        ensure_cleanup_model(HOME, quiet=True)
    if chosen()["hear"] != "here":
        print("done", flush=True)
        return
    if APPLE:
        wanted = [(QUICK, None), (GOOD, None)]  # mlx-whisper takes all of each
    else:
        import ctranslate2
        from faster_whisper.utils import _MODELS

        named = FASTER_GPU if ctranslate2.get_cuda_device_count() > 0 else FASTER_CPU
        patterns = ["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json",
                    "vocabulary.*"]  # what faster-whisper's download_model takes
        wanted = [(_MODELS[named[name]], patterns) for name in (QUICK, GOOD)]
    total = 0
    try:
        for repo, patterns in wanted:
            files = HfApi().model_info(repo, files_metadata=True).siblings
            total += sum(file.size or 0 for file in files if patterns is None
                         or any(fnmatch.fnmatch(file.rfilename, pattern) for pattern in patterns))
    except Exception as error:  # the sizes are for the count alone
        print(f"sizes unknown: {error}", file=sys.stderr, flush=True)
    blobs = [os.path.join(HF_HUB_CACHE, "models--" + repo.replace("/", "--"), "blobs")
             for repo, _ in wanted]

    def got():
        count = 0
        for folder in blobs:
            for place, _, names in os.walk(folder):
                for name in names:
                    try:
                        count += os.path.getsize(os.path.join(place, name))
                    except OSError:
                        pass  # a part finished and renamed as it was counted
        return min(count, total) if total else count

    done = threading.Event()

    def report():
        while not done.wait(0.5):
            print(f"got {got()} {total}", flush=True)

    threading.Thread(target=report, daemon=True).start()
    for repo, patterns in wanted:
        snapshot_download(repo, allow_patterns=patterns)
    done.set()
    print(f"got {total or got()} {total}", flush=True)
    print("done", flush=True)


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

    stamp, packages = config_stamp(), packages_stamp()
    settings = chosen()
    SAMPLE_RATE, load_audio, heard, rest = models()
    vocab_cache = BoardVocabCache()
    cleanup_box: dict[str, CleanupTagger | None] = {"tagger": None}

    def load_cleanup():
        folder = ensure_cleanup_model(HOME)
        if folder is None:
            return
        try:
            cleanup_box["tagger"] = CleanupTagger(folder)
            print("ear: cleanup tagger ready", file=sys.stderr, flush=True)
        except Exception as error:
            print(f"ear: cleanup tagger disabled: {error}", file=sys.stderr, flush=True)

    if settings["cleanup"]:
        cached = Path(os.environ.get("TLDRAW_SYNC_CLEANUP_DIR") or Path(HOME) / "cleanup-v3")
        if model_ready(cached):
            load_cleanup()
        else:
            threading.Thread(target=load_cleanup, daemon=True).start()

    jobs = queue.PriorityQueue()  # a voice message still being recorded waits behind the rest
    order = iter(range(1 << 62))
    state = {"listeners": 0, "quiet_since": time.time()}

    def finish_text(raw, vocab, whole):
        if not raw:
            return ""
        text = vocab.apply_sounds_like(raw)
        tagger = cleanup_box["tagger"] if (whole and settings["cleanup"]) else None
        if tagger is None:
            return text
        try:
            return tagger.clean(text, protected_terms=vocab.terms)
        except Exception as error:
            print(f"ear: cleanup failed, keeping raw: {error}", file=sys.stderr, flush=True)
            return text

    # Recordings from every listener wait their turn, and are heard on the thread that loaded
    # the models.
    def hear(path):
        vocab = vocab_cache.get(
            settings["vocab"], settings["sounds_like"], session_from_path(path)
        )
        prompt = vocab.whisper_prompt()
        voice = re.match(r"voice-([0-9a-f-]{36})(-so-far)?\.", os.path.basename(path))
        if voice:
            whole = voice.group(2) is None
            raw = hear_voice(path, voice.group(1), whole, prompt)
            return finish_text(raw, vocab, whole)
        partial = "-so-far" in os.path.basename(path)
        raw = heard(path, QUICK if partial else GOOD, prompt)
        return finish_text(raw, vocab, not partial)

    drafts = {}  # draft: where its next stretch starts, the words before it, when last heard
    sent = {}  # draft: when its message was heard whole; later sound of it is not heard
    frame = SAMPLE_RATE // 50  # 20 ms
    # A 0.7 s pause after at least 15 s of speech: short clips are heard whole so Whisper keeps
    # full sentence context (and the cleanup tagger sees whole clauses), while long clips still
    # finish early chunks before Send.
    pause = 35
    min_stretch = SAMPLE_RATE * 15

    # Which 20 ms frames are quiet. Quiet is measured against the recording's own floor, so a
    # loud room cuts as a still one.
    def quiet_frames(sound):
        count = len(sound) // frame
        if count == 0:
            return np.ones(0, dtype=bool)
        loud = np.sqrt((sound[: count * frame].reshape(count, frame) ** 2).mean(axis=1))
        return loud < max(float(np.percentile(loud, 10)) * 3, 0.004)

    # Where the speaker paused after `start`: the middle of each quiet pause.
    def pauses(quiet, start):
        cuts, run = [], 0
        for at in range(start // frame, len(quiet)):
            run = run + 1 if quiet[at] else 0
            if run == pause:
                cuts.append((at - pause // 2) * frame)
        return cuts

    def chunk_prompt(prompt, prior_words):
        if not prior_words:
            return prompt
        tail = " ".join(prior_words)[-160:].strip()
        return f"{prompt} {tail}".strip() if prompt else tail

    def hear_voice(path, draft, whole, prompt=""):
        now = time.time()
        for old in [d for d, kept in drafts.items() if now - kept["at"] > 900]:
            del drafts[old]
        for old in [d for d, at in sent.items() if now - at > 900]:
            del sent[old]
        if draft in sent:
            return "" if not whole else heard(path, GOOD, prompt)
        if whole and draft not in drafts:
            return heard(path, GOOD, prompt)  # never heard while recorded: all of it, at once
        kept = drafts.setdefault(draft, {"start": 0, "words": [], "at": 0})
        kept["at"] = now
        sound = load_audio(path)
        if not whole and len(sound) - kept["start"] < min_stretch:
            return ""
        quiet = quiet_frames(sound)
        for cut in pauses(quiet, kept["start"]):
            if cut - kept["start"] >= min_stretch:
                hint = chunk_prompt(prompt, kept["words"])
                kept["words"].append(heard(sound[kept["start"] : cut], GOOD, hint))
                kept["start"] = cut
        if whole:
            # The last words, unless what follows the last pause is quiet: heard already.
            if not quiet[kept["start"] // frame :].all():
                hint = chunk_prompt(prompt, kept["words"])
                kept["words"].append(heard(sound[kept["start"] :], GOOD, hint))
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
    rested = True
    while True:
        try:  # quiet for REST_S since the last recording: rest, then wait as long as it takes
            _, _, path, reply = jobs.get(timeout=None if rested else REST_S)
        except queue.Empty:
            rest()
            rested = True
            continue
        rested = False
        if packages_stamp() != packages:  # each listener's ear asks again, of an ear made anew
            print("ear: its packages changed; going", file=sys.stderr, flush=True)
            os.unlink(SOCKET)
            os._exit(0)
        try:
            reply.put(hear(path) if path else "")
        except Exception as error:
            reply.put("")
            print(f"hear failed: {error}", file=sys.stderr, flush=True)
        if config_stamp() != stamp:  # chosen anew: the next recording starts an ear that reads it
            os.unlink(SOCKET)
            os._exit(0)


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
elif sys.argv[1:] == ["--fetch"]:
    fetch()
elif sys.argv[1:]:
    print(Listener().ask(os.path.abspath(sys.argv[1])), flush=True)
else:
    listener = Listener()
    listener.ask("")  # reach the ear now, so its models load before anything is said
    for line in sys.stdin:
        print(listener.ask(line.strip()) if line.strip() else "", flush=True)
