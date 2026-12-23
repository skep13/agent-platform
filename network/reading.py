import contextlib
import threading
import time

import pdftext
import tools

MOST_WAITING = 3
WAIT_SECONDS = 60
DAY = 86400
READERS = 2
TOOL = "read-document"


def migrate(db):
    if "unread" not in {r[1] for r in db.execute("PRAGMA table_info(uploads)")}:
        db.execute("ALTER TABLE uploads ADD COLUMN unread TEXT NOT NULL DEFAULT ''")


class Turns:

    def __init__(self):
        self.changed = threading.Condition()
        self.waiting, self.reading, self.last_turn = [], set(), {}

    def next_in_line(self):
        free = [w for w in self.waiting if w[0] not in self.reading]
        return min(free, key=lambda w: self.last_turn.get(w[0], 0), default=None)

    def wait_for(self, member, readers):
        with self.changed:
            if sum(w[0] == member for w in self.waiting) >= MOST_WAITING:
                raise pdftext.PdfError("busy")
            place = [member]
            self.waiting.append(place)
            try:
                if not self.changed.wait_for(lambda: len(self.reading) < readers() and self.next_in_line() is place, WAIT_SECONDS):
                    raise pdftext.PdfError("busy")
                self.reading.add(member)
                self.last_turn[member] = time.monotonic()
            finally:
                self.waiting = [w for w in self.waiting if w is not place]
                self.changed.notify_all()

    def give_back(self, member):
        with self.changed:
            self.reading.discard(member)
            if not self.waiting and not self.reading:
                self.last_turn.clear()
            self.changed.notify_all()

    @contextlib.contextmanager
    def turn(self, member, readers):
        self.wait_for(member, readers)
        try:
            yield
        finally:
            self.give_back(member)


class RoomReading:

    def reading_start(self):
        self.turns = Turns()
        self.upload_lock = threading.Lock()

    def readers(self):
        return max(1, tools.whole(self.s.get("pdf_readers"), READERS))

    def read_pdf(self, member, name, data):
        if not self.tools_left(member):
            raise pdftext.PdfError("limit")
        with self.turns.turn(member, self.readers):
            began, why = time.time(), "it wasn't finished"
            call = self.count_reading(member, name, began, why)
            if not call:
                raise pdftext.PdfError("limit")
            try:
                read = pdftext.read_pdf(data)
                why = ""
                return read
            except pdftext.PdfError as e:
                why = str(e)
                raise
            finally:
                self.s.q("UPDATE tool_calls SET ok=?, ms=?, error=? WHERE id=?", (int(not why), int((time.time() - began) * 1000), why, call))

    def count_reading(self, member, name, began, why):
        added = self.s.q("INSERT INTO tool_calls(ts, owner_id, tool, target, ok, ms, error) SELECT ?,?,?,?,0,0,? "
                         "WHERE (SELECT COUNT(*) FROM tool_calls WHERE owner_id=? AND ts>?) < ?",
                         (began, member, TOOL, name, why, member, began - DAY, self.s.num("tools_per_day")))
        return added.lastrowid if added.rowcount else None

    def text_or_why(self, member, name, data):
        try:
            return self.read_pdf(member, name, data)[0], ""
        except pdftext.PdfError as e:
            return "", str(e)

    def say_if_pdfs_stay_unread(self):
        why = pdftext.why_not()
        if why:
            print(f"PDFs are saved without their text: {why}", flush=True)
