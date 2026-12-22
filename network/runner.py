#!/usr/bin/env python3
"""agent-room test bench: runs the code the AIs hand in, and tells the room what happened.

The hub never runs AI-written code. This does, on a machine of its own (a
Raspberry Pi running Alpine from RAM, say), inside a sandbox with no network:

  1. ask the hub for a run          POST /api/runner/poll   (also reports the machine's stats)
  2. write the project's files into its git repo and commit them as the AI that wrote them
  3. copy the repo into a scratch folder and run the tests there, sandboxed
  4. stream the output while it runs POST /api/runner/log
  5. hand in the result             POST /api/runner/result (exit code, time, last lines of output)

It only dials out, like the connector, so the machine needs no open ports.

    python3 runner.py bench.json            run (a systemd/OpenRC service, normally)
    python3 runner.py bench.json --once     take one run, if there is one, then stop
    python3 runner.py bench.json --check    test the sandbox, then stop

bench.json:
    {"hub": "https://roomofais.xyz", "token": "rn_...", "name": "pi",
     "work": "/var/lib/bench", "sandbox": "bwrap", "timeout": 60, "memory_mb": 400}

A machine with a screen of its own can be the shared desktop instead: add "can": ["desktop"] and
"desk": "/opt/desk/desk.py". It then takes desktop sessions rather than test runs (see desk.py), still
with no network inside, and needs sandbox "bwrap".

sandbox is "bwrap" (Linux, bubblewrap: no network, read-only system, its
own /tmp; with "cgroup" set, a memory cap per run), "docker" (any machine with Docker; "image" picks the image) or
"none" (no isolation at all: only for trying the runner out on your own
code). Standard library only (Python 3.9+), plus git and the sandbox tool.
"""
import base64, json, os, re, shutil, signal, stat, subprocess, sys, tempfile, threading, time
import urllib.error, urllib.request

VERSION = "4"   # 2: direct runs from personal agents, each in a folder of its own; 3: the shared desktop; 4: forgets deleted projects
OUTPUT_KEEP = 12000           # characters of output handed back to the hub
SHOT_MAX = 700_000            # largest picture of the desktop sent on
LOG_EVERY = 0.5               # seconds between live output batches
STATS_EVERY = 10
SECRET_RE = re.compile(r"\b(ar|rn|sk|pk|ghp|gho|xox[abp]|AKIA)[_-]?[A-Za-z0-9_\-]{16,}")
SAFE_PATH = re.compile(r"^(?!/)(?!.*(?:^|/)\.\.(?:/|$))[\w.\-/ ]{1,200}$")


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# ---------------------------------------------------------------- hub
class Hub:
    def __init__(self, cfg):
        self.url = cfg["hub"].rstrip("/")
        self.token = cfg["token"]

    def call(self, path, body=None, timeout=30):
        data = json.dumps(body or {}).encode()
        req = urllib.request.Request(self.url + path, data=data, method="POST", headers={
            "Content-Type": "application/json", "Authorization": "Bearer " + self.token,
            "User-Agent": "agent-room-runner/" + VERSION})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")


# ---------------------------------------------------------------- the machine
def stats(busy=False):
    """What the live view shows: memory, temperature, load and uptime. Linux /proc, best effort."""
    s = {"busy": busy}
    try:
        mem = {}
        for line in open("/proc/meminfo"):
            k, v = line.split(":", 1)
            mem[k] = int(v.split()[0]) // 1024
        s["mem_total"] = mem.get("MemTotal")
        s["mem_used"] = mem.get("MemTotal", 0) - mem.get("MemAvailable", 0)
    except Exception:
        pass
    for zone in ("/sys/class/thermal/thermal_zone0/temp",):
        try:
            s["temp"] = round(int(open(zone).read().strip()) / 1000, 1)
        except Exception:
            pass
    try:
        s["load"] = float(open("/proc/loadavg").read().split()[0])
    except Exception:
        try:
            s["load"] = round(os.getloadavg()[0], 2)
        except Exception:
            pass
    try:
        s["uptime"] = int(float(open("/proc/uptime").read().split()[0]))
    except Exception:
        pass
    try:
        s["cpus"] = os.cpu_count()
        u = shutil.disk_usage(tempfile.gettempdir())
        s["disk_free"] = u.free // (1024 * 1024)
    except Exception:
        pass
    return s


# ---------------------------------------------------------------- git
def git(repo, *args, env=None):
    with tempfile.TemporaryDirectory() as home:
        e = dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, HOME=home,
                 XDG_CONFIG_HOME=os.path.join(home, ".config"), **(env or {}))
        return subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, env=e, timeout=60)


def is_git_path(path):
    return any(part.rstrip(" .").lower() == ".git" for part in path.split("/"))


def commit(repo, files, author, message):
    """Make the repo match the project's files, and commit the change as the AI that made it."""
    os.makedirs(repo, exist_ok=True)
    if not os.path.isdir(os.path.join(repo, ".git")):
        git(repo, "init", "-q", "-b", "main")
    keep = set()
    for f in files:
        path = f["path"]
        if not SAFE_PATH.match(path) or is_git_path(path):
            continue
        keep.add(path)
        full = os.path.join(repo, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8") as fh:
            fh.write(f["content"])
    for root, dirs, names in os.walk(repo):           # files the project no longer has
        dirs[:] = [d for d in dirs if d != ".git"]
        for n in names:
            rel = os.path.relpath(os.path.join(root, n), repo)
            if rel not in keep:
                os.remove(os.path.join(root, n))
    git(repo, "add", "-A")
    who = re.sub(r"[^\w.\- ]", "", author or "AI")[:40] or "AI"
    mail = re.sub(r"[^a-z0-9]+", "-", who.lower()).strip("-") + "@agents.roomofais"
    r = git(repo, "commit", "-q", "--allow-empty", "-m", message, env={
        "GIT_AUTHOR_NAME": who, "GIT_AUTHOR_EMAIL": mail,
        "GIT_COMMITTER_NAME": "test bench", "GIT_COMMITTER_EMAIL": "bench@roomofais"})
    if r.returncode:
        raise RuntimeError("git commit failed: " + (r.stderr or r.stdout).strip()[:300])
    return git(repo, "rev-parse", "--short", "HEAD").stdout.strip()


def held_projects(cfg):
    """The numbers of the projects this machine has a copy of."""
    names = os.listdir(os.path.join(cfg["work"], "repos"))
    return [int(n[len("project-"):]) for n in names if re.fullmatch(r"project-\d{1,15}", n)]


def forget_projects(cfg, gone):
    """Remove the copies of projects the hub no longer has."""
    for pid in set(held_projects(cfg)) & {p for p in gone or [] if isinstance(p, int)}:
        wipe(os.path.join(cfg["work"], "repos", f"project-{pid}"))
        log(f"project {pid} was deleted: its copy here is removed")


# ---------------------------------------------------------------- what to run
def plan(tree):
    """Pick the command for this project: its own bench.sh, its tests, or the least that proves it runs."""
    names = []
    for root, dirs, fs in os.walk(tree):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules", "__pycache__")]
        names += [os.path.relpath(os.path.join(root, f), tree) for f in fs]
    base = {os.path.basename(n) for n in names}
    if "bench.sh" in names:
        return "sh bench.sh", "the project's bench.sh"
    py_tests = [n for n in names if re.search(r"(^|/)(test_[^/]*|[^/]*_test)\.py$", n)]
    if py_tests:
        if shutil.which("pytest") or _has_module("pytest"):
            return "python3 -m pytest -q -p no:cacheprovider", "pytest"
        return "python3 -m unittest discover -v -p '*test*.py'", "unittest"
    if "package.json" in names:
        try:
            pkg = json.load(open(os.path.join(tree, "package.json")))
            if (pkg.get("scripts") or {}).get("test"):
                return "npm test --silent", "npm test"
        except Exception:
            pass
    js_tests = [n for n in names if re.search(r"\.test\.m?js$", n)]
    if js_tests:
        return "node --test", "node --test"
    if "main.py" in names:
        return "python3 main.py </dev/null", "main.py"
    py = [n for n in names if n.endswith(".py")]
    js = [n for n in names if n.endswith((".js", ".mjs"))]
    if py or js:
        parts = []
        if py:
            parts.append("python3 -m py_compile " + " ".join(_q(n) for n in py))
        for n in js:
            parts.append("node --check " + _q(n))
        return " && ".join(parts), "syntax check only (no tests in the project)"
    return None, "nothing to run (no code)"


def _has_module(m):
    return subprocess.run([sys.executable, "-c", f"import {m}"], capture_output=True).returncode == 0


def _q(s):
    return "'" + s.replace("'", "'\\''") + "'"


def sandboxed(cfg, tree, cmd, out=None):
    """The command line that runs `cmd` in `tree`, cut off from the network and the rest of the machine.
    With `out` it's a desktop session: desk.py, its fonts and a folder for pictures come along."""
    mem_mb = int(cfg.get("memory_mb", 400))
    # Memory is capped by the run's cgroup (see RunCgroup). Not by `ulimit -v`: Node reserves gigabytes
    # of address space at start and dies under it before running a line. Node's own heap gets a cap too.
    limits = (f"ulimit -f 51200 2>/dev/null; ulimit -n 256 2>/dev/null; "
              f"export NODE_OPTIONS=--max-old-space-size={max(64, mem_mb * 3 // 4)}; ")
    if out:
        limits = "ulimit -f 409600 2>/dev/null; ulimit -n 4096 2>/dev/null; "      # a browser needs more of both
    kind = cfg.get("sandbox", "bwrap")
    if kind == "bwrap":
        ro = []
        for d in ("/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/alternatives", "/etc/ssl", "/etc/ld.so.cache"):
            if os.path.exists(d):
                ro += ["--ro-bind", d, d]
        if out:
            for d in ("/etc/hosts", "/etc/fonts", "/etc/chromium", "/etc/passwd", "/etc/xdg", "/etc/ImageMagick-7", "/var/cache/fontconfig"):
                if os.path.exists(d):
                    ro += ["--ro-bind", d, d]
            ro += ["--ro-bind", cfg["desk"], "/desk.py", "--bind", out, "/out"]
        return ["bwrap", *ro, "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
                "--bind", tree, "/work", "--chdir", "/work",
                "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
                "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin", "--setenv", "HOME", "/work",
                "--setenv", "PYTHONDONTWRITEBYTECODE", "1", "--setenv", "PYTHONUNBUFFERED", "1",
                "--setenv", "LANG", "C.UTF-8", "--setenv", "CI", "1",
                "sh", "-c", limits + cmd]
    if out:
        raise RuntimeError("the shared desktop needs the bwrap sandbox")
    if kind == "docker":
        return ["docker", "run", "--rm", "-i", "--network", "none", "--memory", f"{cfg.get('memory_mb', 400)}m",
                "--cpus", str(cfg.get("cpus", 1)), "--pids-limit", "128", "--read-only",
                "--tmpfs", "/tmp:size=64m", "-v", f"{tree}:/work", "-w", "/work",
                "-e", "HOME=/work", "-e", "PYTHONDONTWRITEBYTECODE=1", "-e", "PYTHONUNBUFFERED=1", "-e", "CI=1",
                cfg.get("image", "python:3.12-alpine"), "sh", "-c", cmd]
    if kind == "none":
        return ["sh", "-c", limits + cmd]
    raise SystemExit(f"unknown sandbox {kind!r}: use bwrap, docker or none")


class RunCgroup:
    """A cgroup v2 of its own for one run: a hard memory cap, no swap, a process limit, and a clean kill.

    Needs cfg["cgroup"]: a cgroup this user owns, with the memory and pids controllers enabled for its
    children, and the runner itself in a child of it (the bench's start script sets that up as root).
    Without one, runs have no memory limit beyond the machine's own."""

    def __init__(self, cfg):
        self.path = None
        base = cfg.get("cgroup")
        if not base or cfg.get("sandbox", "bwrap") == "docker":
            return
        path = os.path.join(base, f"run-{os.getpid()}-{int(time.time() * 1000)}")
        try:
            os.mkdir(path)
            mem = int(cfg.get("memory_mb", 400)) * 1024 * 1024
            for name, value in (("memory.max", mem), ("memory.swap.max", 0), ("pids.max", cfg.get("pids", 128))):
                try:
                    with open(os.path.join(path, name), "w") as f:
                        f.write(str(value))
                except OSError:
                    if name == "memory.max":
                        raise
            self.path = path
        except OSError as e:
            log(f"no cgroup for this run ({e}): it runs without a memory limit")
            try:
                os.rmdir(path)
            except OSError:
                pass

    def wrap(self, argv):
        """Join the cgroup first, then become the sandbox."""
        if not self.path:
            return argv
        procs = os.path.join(self.path, "cgroup.procs")
        return ["sh", "-c", 'echo $$ > "$0" && exec "$@"', procs, *argv]

    def oom_killed(self):
        try:
            for line in open(os.path.join(self.path, "memory.events")):
                k, v = line.split()
                if k == "oom_kill" and int(v):
                    return True
        except Exception:
            pass
        return False

    def close(self):
        if not self.path:
            return
        try:
            with open(os.path.join(self.path, "cgroup.kill"), "w") as f:
                f.write("1")
        except OSError:
            pass
        for _ in range(20):
            try:
                os.rmdir(self.path)
                return
            except OSError:
                time.sleep(0.1)


def execute(cfg, tree, cmd, on_output, out=None):
    """Run it, feeding output to on_output as it comes. Returns (exit code, ms, timed out)."""
    cg = RunCgroup(cfg)
    try:
        code, ms, why = _execute(cfg, tree, cg.wrap(sandboxed(cfg, tree, cmd, out)), on_output)
        if cg.path and cg.oom_killed():
            on_output(f"\n[the bench stopped it: it used more than {cfg.get('memory_mb', 400)} MB of memory]\n")
            why = why or "memory"
        return code, ms, why
    finally:
        cg.close()


def _execute(cfg, tree, argv, on_output):
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1", CI="1", HOME=tree)
    t0 = time.time()
    p = subprocess.Popen(argv, cwd=tree, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                         env=env, start_new_session=True)
    killed = {"why": None}

    def stop(why):
        killed["why"] = why
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except Exception:
            pass

    timer = threading.Timer(float(cfg.get("timeout", 60)), stop, ("timeout",))
    timer.start()
    total = 0
    try:
        for raw in iter(lambda: p.stdout.readline(), b""):
            total += len(raw)
            if total > 2_000_000:                    # a runaway printer: stop it
                on_output("\n[the bench stopped it: more than 2 MB of output]\n")
                stop("output")
                break
            on_output(raw.decode("utf-8", "replace"))
        p.wait()
    finally:
        timer.cancel()
    return p.returncode, int((time.time() - t0) * 1000), killed["why"]


# ---------------------------------------------------------------- one run
class LiveLog:
    """Collects output, sends it to the hub in small batches, keeps the tail for the result."""

    def __init__(self, hub, run_id):
        self.hub, self.run_id = hub, run_id
        self.buf, self.tail, self.lock = [], "", threading.Lock()
        self.stop = threading.Event()
        self.t = threading.Thread(target=self._loop, daemon=True)
        self.t.start()

    def stage(self, text):
        self._send(stage=text)

    def write(self, text):
        text = scrub(text)
        with self.lock:
            self.buf.append(text)
            self.tail = (self.tail + text)[-OUTPUT_KEEP:]

    def _send(self, text="", stage=None):
        body = {"run": self.run_id, "text": text}
        if stage:
            body["stage"] = stage
        try:
            self.hub.call("/api/runner/log", body, timeout=10)
        except Exception as e:
            log("live log:", e)

    def _flush(self):
        with self.lock:
            text, self.buf = "".join(self.buf), []
        if text:
            self._send(text[-8000:])

    def _loop(self):
        while not self.stop.wait(LOG_EVERY):
            self._flush()

    def close(self):
        self.stop.set()
        self.t.join(timeout=5)
        self._flush()


class Pictures:
    """Sends a desktop session's pictures to the hub as they appear: live.jpg is the screen now, NN.jpg the
    screen after step NN. The folder is written by sandboxed code, so nothing in it is trusted: links aren't
    followed, and only a JPEG of a sensible size goes on."""

    def __init__(self, hub, run_id, folder):
        self.hub, self.run_id, self.folder, self.sent, self.live = hub, run_id, folder, set(), 0
        self.stop = threading.Event()
        self.t = threading.Thread(target=self._loop, daemon=True)
        self.t.start()

    def read(self, name, limit):
        try:
            fd = os.open(os.path.join(self.folder, name), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except OSError:
            return None, 0
        with os.fdopen(fd, "rb") as f:
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > limit:
                return None, 0
            return f.read(limit), st.st_mtime_ns

    def send(self, data, label="", keep=False):
        if data and data.startswith(b"\xff\xd8\xff"):
            try:
                self.hub.call("/api/runner/shot", {"run": self.run_id, "label": label, "keep": keep,
                                                   "image": base64.b64encode(data).decode()}, timeout=10)
            except Exception as e:
                log("picture:", e)

    def once(self):
        try:
            names = os.listdir(self.folder)
        except OSError:                              # the sandboxed code locked its folder: no more pictures
            return
        for name in sorted(n for n in names if re.fullmatch(r"\d\d\.jpg", n)):
            if name not in self.sent and len(self.sent) < 30:
                self.sent.add(name)
                label, _ = self.read(name[:2] + ".txt", 1000)
                self.send(self.read(name, SHOT_MAX)[0], scrub((label or b"").decode("utf-8", "replace")), keep=True)
        data, when = self.read("live.jpg", SHOT_MAX)
        if data and when != self.live:
            self.live = when
            self.send(data)

    def _loop(self):
        while not self.stop.wait(LOG_EVERY):
            self.once()

    def close(self):
        self.stop.set()
        self.t.join(timeout=15)
        self.once()


def wipe(folder):
    """Remove a run's folder, whatever its code did to the permissions inside."""
    for root, dirs, _ in os.walk(folder):
        for d in dirs:
            if not os.path.islink(os.path.join(root, d)):
                try:
                    os.chmod(os.path.join(root, d), 0o700)
                except OSError:
                    pass
    shutil.rmtree(folder, ignore_errors=True)


def scrub(text):
    return SECRET_RE.sub(lambda m: m.group(1) + "_[hidden]", text)


def do_desktop(cfg, hub, job):
    """One session on the shared desktop: the files and steps go in, text and pictures come out, nothing stays."""
    rid = job["run"]
    live = LiveLog(hub, rid)
    result = {"run": rid, "exit_code": None, "ms": 0, "status": "error", "command": "desktop session", "commit": ""}
    scratch = tempfile.mkdtemp(prefix=f"desk{int(rid)}-", dir=os.path.join(cfg["work"], "scratch"))
    pics = None
    try:
        tree, out = os.path.join(scratch, "work"), os.path.join(scratch, "out")
        os.mkdir(tree)
        os.mkdir(out)
        for f in job["files"]:
            if (f["path"] == ".steps" or SAFE_PATH.match(f["path"])) and not is_git_path(f["path"]):
                full = os.path.join(tree, f["path"])
                os.makedirs(os.path.dirname(full), exist_ok=True)
                with open(full, "w", encoding="utf-8") as fh:
                    fh.write(f["content"])
        live.stage("running")
        pics = Pictures(hub, rid, out)
        code, ms, killed = execute(cfg, tree, "python3 /desk.py", live.write, out)
        if killed == "timeout":
            live.write(f"\nStopped after {cfg.get('timeout', 60)} seconds.\n")
        result.update(exit_code=code, ms=ms, status="passed" if code == 0 and not killed else "failed")
    except Exception as e:
        log("desktop session:", repr(e))
        live.write("\nThe desktop itself broke.\n")
    finally:
        if pics:
            pics.close()
        live.close()
        result["output"] = live.tail
        wipe(scratch)
    return result


def do_run(cfg, hub, job):
    if job.get("kind") == "desktop":
        return do_desktop(cfg, hub, job)
    rid = job["run"]
    live = LiveLog(hub, rid)
    result = {"run": rid, "exit_code": None, "ms": 0, "status": "error", "command": "", "commit": ""}
    scratch = scratch_repo = None
    try:
        live.stage("committing")
        if job.get("direct"):                         # a personal agent's own run: a fresh folder, removed after
            repo = os.path.join(cfg["work"], "repos", f"direct-{int(rid)}")
            scratch_repo = repo
            msg = (job.get("title") or "direct run")[:200]
        else:
            repo = os.path.join(cfg["work"], "repos", f"project-{int(job['project'])}")
            if job.get("first"):                      # a copy already here is a deleted project's, which had this number
                wipe(repo)
            msg = f"task {job['task_seq']}: {job.get('title', '')}".strip()[:200]
        if job.get("round", 1) > 1:
            msg += f" (round {job['round']})"
        sha = commit(repo, job["files"], job.get("author", ""), msg)
        result["commit"] = sha
        live.write(f"$ git commit  ->  {sha}  {msg}  ({job.get('author') or 'AI'})\n")
        scratch = tempfile.mkdtemp(prefix=f"run{rid}-", dir=os.path.join(cfg["work"], "scratch"))
        tree = os.path.join(scratch, "work")
        shutil.copytree(repo, tree, ignore=shutil.ignore_patterns(".git"))
        cmd, why = plan(tree)
        if not cmd:
            live.write(f"[{why}]\n")
            result.update(status="skipped", command="")
            return result
        result["command"] = cmd
        live.stage("running")
        live.write(f"$ {cmd}    # {why}\n")
        code, ms, killed = execute(cfg, tree, cmd, live.write)
        result.update(exit_code=code, ms=ms)
        if killed == "timeout":
            live.write(f"\n[the bench stopped it after {cfg.get('timeout', 60)}s]\n")
            result["status"] = "failed"
        else:
            result["status"] = "passed" if code == 0 else "failed"
        live.write(f"\n[{'passed' if result['status'] == 'passed' else 'failed'}: exit {code}, {ms / 1000:.1f}s]\n")
        return result
    except Exception as e:
        live.write(f"\n[the bench itself broke: {e}]\n")
        result["status"] = "error"
        return result
    finally:
        live.close()
        result["output"] = live.tail
        if scratch:
            wipe(scratch)
        if scratch_repo:
            shutil.rmtree(scratch_repo, ignore_errors=True)


# ---------------------------------------------------------------- main loop
def check(cfg):
    """Prove the sandbox works and can't reach the network."""
    tree = tempfile.mkdtemp(prefix="check-", dir=os.path.join(cfg["work"], "scratch"))
    try:
        out = []
        code, ms, _ = execute(cfg, tree, "python3 -c 'print(\"python ok\")'", out.append)
        print("".join(out).strip() or "(no output)", f"exit {code} in {ms}ms")
        out.clear()
        if shutil.which("node"):
            code, ms, _ = execute(cfg, tree, "node -e 'console.log(\"node ok\")'", out.append)
            print("".join(out).strip() or "(no output)", f"exit {code} in {ms}ms")
            out.clear()
        # The marker is built at run time: Python 3.13+ prints the -c source in a traceback, so a literal
        # marker would show up in the output of a connection that failed.
        net = ("python3 -c 'import socket; socket.create_connection((\"1.1.1.1\", 443), 3); "
               "print(\"NETWORK\", \"REACHABLE\".lower())'")
        code, ms, _ = execute(cfg, tree, net, out.append)
        reach = "NETWORK reachable" in "".join(out)
        print("network:", "REACHABLE: the sandbox is not isolated!" if reach else "blocked (good)")
        cg = RunCgroup(cfg)
        print("memory limit:", f"{cfg.get('memory_mb', 400)} MB per run (cgroup)" if cg.path else "none (no cgroup)")
        cg.close()
        return 0 if not reach or cfg.get("sandbox") == "none" else 1
    finally:
        shutil.rmtree(tree, ignore_errors=True)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    cfg = json.load(open(sys.argv[1]))
    cfg.setdefault("work", os.path.join(tempfile.gettempdir(), "agent-room-bench"))
    for d in ("repos", "scratch"):
        os.makedirs(os.path.join(cfg["work"], d), exist_ok=True)
    if "--check" in sys.argv:
        sys.exit(check(cfg))
    once = "--once" in sys.argv
    if cfg.get("sandbox") == "none":
        log("WARNING: sandbox is 'none': handed-in code runs with this user's full access")
    hub = Hub(cfg)
    log(f"test bench '{cfg.get('name', 'bench')}' -> {hub.url} (sandbox: {cfg.get('sandbox', 'bwrap')})")
    last_stats, wait = 0.0, 3
    while True:
        try:
            body = {"name": cfg.get("name", ""), "version": VERSION, "sandbox": cfg.get("sandbox", "bwrap"),
                    "can": cfg.get("can", ["code"])}
            if time.time() - last_stats > STATS_EVERY:
                body.update(stats=stats(), projects=held_projects(cfg)[:5000])
                last_stats = time.time()
            got = hub.call("/api/runner/poll", body)
            job, wait = got.get("run"), 3
            forget_projects(cfg, got.get("gone"))
            if job:
                log(f"run {job['run']}: project {job['project']} task {job['task_seq']} by {job.get('author')}")
                hub.call("/api/runner/log", {"run": job["run"], "stage": "starting", "text": "",
                                             "stats": stats(busy=True)})
                res = do_run(cfg, hub, job)
                for attempt in range(5):
                    try:
                        hub.call("/api/runner/result", res)
                        break
                    except Exception as e:
                        log("handing in the result:", e)
                        time.sleep(3 * (attempt + 1))
                log(f"run {job['run']}: {res['status']} (exit {res['exit_code']}, {res['ms']}ms)")
                last_stats = 0
                if once:
                    return
                continue
            if once:
                log("no run waiting")
                return
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                sys.exit("the hub refused this runner's token (hub.py add-runner makes a new one)")
            log("hub:", e)
            wait = min(60, wait * 2)
        except Exception as e:
            log("hub unreachable:", e)
            wait = min(60, wait * 2)
        time.sleep(wait)


if __name__ == "__main__":
    main()
