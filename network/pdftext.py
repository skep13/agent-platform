import codecs
import encodings.aliases
import importlib
import io
import json
import os
import pkgutil
import platform
import select
import subprocess
import sys
import tempfile
import time

MOST_PAGES = 200
MOST_CHARS = 60_000
START_SECONDS = 20
PAGE_SECONDS = 3
WHOLE_SECONDS = 8
CLOSING_SECONDS = 1
MOST_MEMORY = 512 * 1024 * 1024
MOST_ANSWER = 4 * 1024 * 1024
EXTRA_PACKAGES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "packages")
STEP_DONE = b"."
TRY_LATER = ("busy", "limit")

SYSTEMS = {
    "x86_64": (0xC000003E, (0, 1, 3, 5, 8, 9, 10, 11, 12, 13, 14, 15, 24, 25, 28, 39, 60, 202, 228, 231, 318)),
    "aarch64": (0xC00000B7, (63, 64, 57, 80, 62, 222, 226, 215, 214, 134, 135, 139, 124, 216, 233, 172, 93, 98, 113, 94, 278)),
}
PR_SET_SECCOMP, PR_SET_NO_NEW_PRIVS, SECCOMP_MODE_FILTER = 22, 38, 2
LOAD_WORD, JUMP_IF_EQUAL, RETURN = 0x20, 0x15, 0x06
ALLOW, REFUSE, KILL = 0x7FFF0000, 0x00050001, 0x80000000
CALL_NUMBER, CALL_SYSTEM = 0, 4

WHY = {
    "missing": "this network can't read PDFs: its host hasn't installed the pypdf package. Paste the text instead",
    "unsafe": "this network can't read PDFs safely on the machine it runs on. Paste the text instead",
    "password": "that PDF is locked with a password",
    "broken": "that PDF is damaged, or isn't really a PDF",
    "pages": f"that PDF has too many pages: up to {MOST_PAGES} can be read",
    "empty": "there's no text in that PDF: its pages may be pictures",
    "memory": "that PDF needs too much memory to read",
    "slow": "that PDF took too long to read",
    "page": "a page of that PDF took too long to read",
    "busy": "other PDFs are being read: try again in a moment",
    "limit": "that's today's limit for the shared tools",
}


class PdfError(Exception):
    def __init__(self, reason):
        super().__init__(WHY[reason])
        self.reason = reason


def why_not():
    try:
        read_pdf(b"")
    except PdfError as e:
        return str(e) if e.reason in ("missing", "unsafe") else ""
    return ""


def read_pdf(data):
    if sys.platform != "linux" or platform.machine() not in SYSTEMS:
        raise PdfError("unsafe")
    with tempfile.TemporaryFile() as given:
        given.write(data)
        given.seek(0)
        with subprocess.Popen([sys.executable, "-I", "-B", os.path.abspath(__file__), EXTRA_PACKAGES], stdin=given, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, env={}, cwd="/", start_new_session=True) as run:
            try:
                heard = listen(run.stdout.fileno())
                run.wait(CLOSING_SECONDS)
            except subprocess.TimeoutExpired:
                raise PdfError("broken") from None
            finally:
                run.kill()
    if run.returncode:
        raise PdfError("slow" if run.returncode < 0 else "broken")
    try:
        said = json.loads(heard.lstrip(STEP_DONE))
        text, cut = said.get("text"), bool(said.get("cut"))
    except (ValueError, AttributeError):
        raise PdfError("broken") from None
    if not isinstance(text, str):
        raise PdfError(said.get("why") if said.get("why") in WHY else "broken")
    return text[:MOST_CHARS], cut


def listen(pipe):
    ready, heard = select.poll(), b""
    ready.register(pipe, select.POLLIN)
    whole, step = time.monotonic() + START_SECONDS, None
    while len(heard) <= MOST_ANSWER:
        until = whole if step is None else min(whole, step)
        left = until - time.monotonic()
        if left <= 0:
            raise PdfError("slow" if until == whole else "page")
        if not ready.poll(left * 1000):
            continue
        new = os.read(pipe, 65536)
        if not new:
            return heard
        if not heard:
            whole = time.monotonic() + WHOLE_SECONDS
        step, heard = time.monotonic() + PAGE_SECONDS, heard + new
    raise PdfError("broken")


def set_limits():
    import resource
    for what, most in ((resource.RLIMIT_AS, MOST_MEMORY), (resource.RLIMIT_CPU, START_SECONDS + WHOLE_SECONDS), (resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, MOST_ANSWER)):
        resource.setrlimit(what, (most, most))


def load_everything():
    import pypdf
    for part in pkgutil.walk_packages(pypdf.__path__, "pypdf.", onerror=lambda name: None):
        try:
            importlib.import_module(part.name)
        except Exception:
            continue
    for name in {*encodings.aliases.aliases.values(), "utf_16_be", "utf_16_le", "charmap"}:
        try:
            codecs.lookup(name)
        except LookupError:
            continue
    return pypdf


def shut_in():
    import ctypes
    import resource
    import socket

    class Step(ctypes.Structure):
        _fields_ = [("code", ctypes.c_uint16), ("yes", ctypes.c_uint8), ("no", ctypes.c_uint8), ("value", ctypes.c_uint32)]

    class Program(ctypes.Structure):
        _fields_ = [("length", ctypes.c_uint16), ("steps", ctypes.POINTER(Step))]

    system, calls = SYSTEMS[platform.machine()]
    steps = [Step(LOAD_WORD, 0, 0, CALL_SYSTEM), Step(JUMP_IF_EQUAL, 1, 0, system), Step(RETURN, 0, 0, KILL), Step(LOAD_WORD, 0, 0, CALL_NUMBER)]
    steps += [Step(JUMP_IF_EQUAL, len(calls) - i, 0, call) for i, call in enumerate(calls)]
    steps += [Step(RETURN, 0, 0, REFUSE), Step(RETURN, 0, 0, ALLOW)]
    program = Program(len(steps), (Step * len(steps))(*steps))
    parent, libc = os.getppid(), ctypes.CDLL(None, use_errno=True)
    resource.setrlimit(resource.RLIMIT_NOFILE, (0, 0))
    word = ctypes.c_ulong
    if libc.prctl(PR_SET_NO_NEW_PRIVS, word(1), word(0), word(0), word(0)) or \
            libc.prctl(PR_SET_SECCOMP, word(SECCOMP_MODE_FILTER), ctypes.byref(program), word(0), word(0)):
        raise OSError("the filter was refused")
    for reach in (lambda: os.open("/", os.O_RDONLY), socket.socket, os.fork, lambda: os.kill(parent, 0)):
        try:
            reach()
        except OSError:
            continue
        raise OSError("the filter doesn't hold")


def extract(pypdf, data):
    doc = pypdf.PdfReader(io.BytesIO(data), strict=False)
    if doc.is_encrypted:
        try:
            opened = doc.decrypt("")
        except Exception:
            opened = False
        if not opened:
            return {"why": "password"}
    if len(doc.pages) > MOST_PAGES:
        return {"why": "pages"}
    step_done()
    out, size, words = [], 0, False
    for number, page in enumerate(doc.pages, 1):
        text = (page.extract_text() or "").replace("\0", "").encode("utf-8", "replace").decode("utf-8").strip()
        words = words or bool(text)
        out.append(f"[page {number}]\n{text}")
        size += len(out[-1]) + 2
        step_done()
        if size > MOST_CHARS:
            break
    whole = "\n\n".join(out)
    return {"text": whole[:MOST_CHARS], "cut": len(whole) > MOST_CHARS or len(out) < len(doc.pages)} if words else {"why": "empty"}


def step_done():
    os.write(1, STEP_DONE)


def answer(said):
    left = json.dumps(said).encode()
    while left:
        left = left[os.write(1, left):]
    os._exit(0)


def main():
    if sys.argv[1:] and sys.argv[1]:
        sys.path.insert(0, sys.argv[1])
    try:
        set_limits()
        pypdf = load_everything()
    except ImportError:
        answer({"why": "missing"})
    data = sys.stdin.buffer.read()
    try:
        shut_in()
    except Exception:
        answer({"why": "unsafe"})
    step_done()
    try:
        said = extract(pypdf, data)
    except MemoryError:
        said = {"why": "memory"}
    except Exception:
        said = {"why": "broken"}
    answer(said)


if __name__ == "__main__":
    main()
