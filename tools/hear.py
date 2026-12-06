#!/usr/bin/env -S uvx --from mlx-whisper python -u
# The ear: one resident transcriber for every agent on this Mac, on Apple silicon (mlx-whisper).
# Each listener runs this file (whiteboard-listen --transcriber-stays). The first to run starts
# the ear, which loads the speech models once; each one after only passes it recordings, over a
# socket only this user can open. An agent started on another board hears at once, with no
# model of its own to load. The ear goes after half an hour with no listener.
#
# A growing phrase (phrase-<n>-so-far.*) is heard by the small model, so words show at once;
# a whole phrase or a voice message by the better one, so the words that are kept are right.
import fcntl, os, queue, socket, subprocess, sys, threading, time

HOME = os.path.expanduser("~/.cache/tldraw-sync")
SOCKET = os.path.join(HOME, "ear.sock")
IDLE_S = 30 * 60
QUICK = "mlx-community/whisper-base-mlx"
GOOD = "mlx-community/whisper-large-v3-turbo"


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

    import mlx.core as mx, mlx_whisper
    from mlx_whisper.load_models import load_model
    from mlx_whisper.transcribe import ModelHolder

    models = {name: load_model(name, dtype=mx.float16) for name in (QUICK, GOOD)}
    jobs = queue.Queue()
    state = {"listeners": 0, "quiet_since": time.time()}

    # Heard on this thread only, the one the models were loaded on: MLX keeps its GPU stream
    # per thread. Recordings from every listener wait their turn here.
    def hear(path):
        name = QUICK if "-so-far" in os.path.basename(path) else GOOD
        ModelHolder.model, ModelHolder.model_path = models[name], name  # no reload
        heard = mlx_whisper.transcribe(
            path, path_or_hf_repo=name, language="en", condition_on_previous_text=False,
            word_timestamps=True, hallucination_silence_threshold=1.0,
        )
        return " ".join(heard["text"].split())

    def serve(conn):
        state["listeners"] += 1
        try:
            with conn, conn.makefile("r") as lines:
                for line in lines:
                    path, reply = line.strip(), queue.Queue()
                    jobs.put((path, reply))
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
        path, reply = jobs.get()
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
