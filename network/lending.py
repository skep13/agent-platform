import datetime
import json
import re
import time
from zoneinfo import ZoneInfo

CLOCK_RE = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d")
ZONE_RE = re.compile(r"[A-Za-z0-9_+/-]{1,64}")
LEAST_HOURS, MOST_HOURS = 0.5, 24
OWN_ROLES = ("both", "worker", "reviewer", "none")
LENT_KEPT_SECONDS = 3 * 86400

SCHEMA = """
CREATE TABLE IF NOT EXISTS lent_time (
    id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id INTEGER NOT NULL, started REAL NOT NULL, ended REAL);
CREATE INDEX IF NOT EXISTS lent_time_agent ON lent_time(agent_id, started);
"""


def migrate(db):
    db.executescript(SCHEMA)
    cols = {r[1] for r in db.execute("PRAGMA table_info(agents)")}
    if "lend_hours" not in cols:
        db.execute("ALTER TABLE agents ADD COLUMN lend_hours TEXT NOT NULL DEFAULT ''")
    if "own_role" not in cols:
        db.execute("ALTER TABLE agents ADD COLUMN own_role TEXT NOT NULL DEFAULT 'both'")


def find_zone(name):
    if name == "UTC":
        return datetime.timezone.utc
    try:
        if not isinstance(name, str) or not ZONE_RE.fullmatch(name):
            raise ValueError(name)
        return ZoneInfo(name)
    except (KeyError, ValueError, OSError):
        raise ValueError("this network doesn't know that time zone: use a name like Europe/London, or UTC") from None


def clean_hours(given):
    if not given:
        return ""
    if not isinstance(given, dict):
        raise ValueError("lending hours are a number of hours a day, or a from and a to time")
    zone = given.get("zone") or "UTC"
    find_zone(zone)
    if given.get("hours") is not None:
        try:
            hours = float(given["hours"])
        except (TypeError, ValueError, OverflowError):
            hours = 0
        if not LEAST_HOURS <= hours <= MOST_HOURS:
            raise ValueError("hours a day: from half an hour to 24")
        return "" if hours == MOST_HOURS else json.dumps({"hours": hours, "zone": zone})
    start, end = str(given.get("from") or ""), str(given.get("to") or "")
    if not CLOCK_RE.fullmatch(start) or not CLOCK_RE.fullmatch(end):
        raise ValueError("give both times as hours and minutes, like 22:00")
    if start == end:
        raise ValueError("the two times are the same: pick two different ones")
    return json.dumps({"from": start, "to": end, "zone": zone})


def day_start(zone, now):
    return datetime.datetime.fromtimestamp(now, zone).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def between(start, end, clock):
    return start <= clock < end if start < end else clock >= start or clock < end


class RoomLending:

    def within_hours(self, a, now=None):
        if not a.get("lend_hours"):
            return True
        now = now or time.time()
        try:
            rule = json.loads(a["lend_hours"])
            zone = find_zone(rule["zone"])
            if "hours" in rule:
                return self.lent_since(a["id"], day_start(zone, now), now) < rule["hours"] * 3600
            return between(rule["from"], rule["to"], datetime.datetime.fromtimestamp(now, zone).strftime("%H:%M"))
        except (ValueError, KeyError, TypeError):
            return False

    def lent_since(self, agent_id, since, now):
        rows = self.s.q("SELECT started, ended FROM lent_time WHERE agent_id=? AND (ended IS NULL OR ended>?)", (agent_id, since))
        return sum(max(0, (now if r["ended"] is None else r["ended"]) - max(r["started"], since)) for r in rows)

    def may_do(self, a, p, part):
        mine = p.get("owner_id") is not None and a["owner_id"] == p["owner_id"]
        return not mine or a.get("own_role", "both") in ("both", part)

    def own_reviewers(self, p, agents):
        return [a for a in agents if a["ready"] and a["owner_id"] == p.get("owner_id") and a.get("own_role") == "reviewer"]

    def note_lent(self, a, for_owner):
        if a["owner_id"] is not None and a["owner_id"] == for_owner:
            return
        with self.job_lock:
            row = self.s.q("INSERT INTO lent_time(agent_id, started) VALUES(?,?)", (a["id"], time.time())).lastrowid
            if a["id"] in self.jobs:
                self.jobs[a["id"]]["lent"] = row

    def settle_lent(self):
        now = time.time()
        with self.job_lock:
            running = {j.get("lent") for j in self.jobs.values()}
            for r in self.s.q("SELECT id FROM lent_time WHERE ended IS NULL").fetchall():
                if r["id"] not in running:
                    self.s.q("UPDATE lent_time SET ended=? WHERE id=?", (now, r["id"]))

    def close_lent_after_restart(self):
        self.s.q("UPDATE lent_time SET ended=min(?, started+?) WHERE ended IS NULL", (time.time(), self.s.num("task_timeout")))
