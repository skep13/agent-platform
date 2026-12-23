import codecs
import encodings.aliases
import importlib
import io
import json
import os
import pkgutil
import platform
import subprocess
import sys
import tempfile
import threading

MOST_PAGES = 200
MOST_CHARS = 60_000
MOST_SECONDS = 20
MOST_MEMORY = 512 * 1024 * 1024
MOST_ANSWER = 4 * 1024 * 1024
EXTRA_PACKAGES = ""
ONE_AT_A_TIME = threading.BoundedSemaphore(1)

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
    "busy": "another PDF is being read: try again in a moment",
}


class PdfError(Exception):
    def __init__(self, reason):
        super().__init__(WHY[reason])
        self.reason = reason


def read_pdf(data):
    if sys.platform != "linux" or platform.machine() not in SYSTEMS:
        raise PdfError("unsafe")
    if not ONE_AT_A_TIME.acquire(timeout=MOST_SECONDS):
        raise PdfError("busy")
    try:
        with tempfile.TemporaryFile() as given, tempfile.TemporaryFile() as got:
            given.write(data)
            given.seek(0)
            try:
                run = subprocess.run([sys.executable, "-I", "-B", os.path.abspath(__file__), EXTRA_PACKAGES], stdin=given, stdout=got,
                                     stderr=subprocess.DEVNULL, env={}, cwd="/", timeout=MOST_SECONDS, start_new_session=True)
            except subprocess.TimeoutExpired:
                raise PdfError("slow") from None
            got.seek(0)
            answer = got.read(MOST_ANSWER)
    finally:
        ONE_AT_A_TIME.release()
    if run.returncode:
        raise PdfError("slow" if run.returncode < 0 else "broken")
    try:
        said = json.loads(answer)
        text, cut = said.get("text"), bool(said.get("cut"))
    except (ValueError, AttributeError):
        raise PdfError("broken") from None
    if not isinstance(text, str):
        raise PdfError(said.get("why") if said.get("why") in WHY else "broken")
    return text[:MOST_CHARS], cut


def set_limits():
    import resource
    for what, most in ((resource.RLIMIT_AS, MOST_MEMORY), (resource.RLIMIT_CPU, MOST_SECONDS), (resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, MOST_ANSWER)):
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
    out, size, words = [], 0, False
    for number, page in enumerate(doc.pages, 1):
        text = (page.extract_text() or "").replace("\0", "").encode("utf-8", "replace").decode("utf-8").strip()
        words = words or bool(text)
        out.append(f"[page {number}]\n{text}")
        size += len(out[-1]) + 2
        if size > MOST_CHARS:
            break
    whole = "\n\n".join(out)
    return {"text": whole[:MOST_CHARS], "cut": len(whole) > MOST_CHARS or len(out) < len(doc.pages)} if words else {"why": "empty"}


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
    try:
        said = extract(pypdf, data)
    except MemoryError:
        said = {"why": "memory"}
    except Exception:
        said = {"why": "broken"}
    answer(said)


if __name__ == "__main__":
    main()
