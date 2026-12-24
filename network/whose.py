import json
import os
import re
import shutil
from collections import namedtuple

DELETE, CUT, KEEP = "delete", "cut", "keep"
NUMBER, IN_LIST, AS_KEY = "number", "list", "key"

Ref = namedtuple("Ref", "table column to when_gone made shape only", defaults=(KEEP, None, NUMBER, "1"))

MAILED_AT = f"expires - CASE kind WHEN 'reset' THEN 3600 ELSE {2 * 86400} END"
SIGNED_IN_AT = f"expires - {30 * 86400}"

REFS = (
    Ref("agents", "owner_id", "accounts", CUT),
    Ref("sessions", "account_id", "accounts", DELETE, SIGNED_IN_AT),
    Ref("identities", "account_id", "accounts", DELETE, "created"),
    Ref("email_tokens", "account_id", "accounts", DELETE, MAILED_AT),
    Ref("shop_tools", "account_id", "accounts", DELETE, "created"),
    Ref("tool_calls", "owner_id", "accounts", DELETE, "ts"),
    Ref("ledger", "owner_id", "accounts", DELETE),
    Ref("handoffs", "owner_id", "accounts", DELETE, "created"),
    Ref("projects", "owner_id", "accounts", CUT, "created"),
    Ref("uploads", "account_id", "accounts", CUT, "created"),
    Ref("runs", "owner_id", "accounts", CUT, "created"),
    Ref("reports", "reporter_id", "accounts", CUT, "ts"),
    Ref("reports", "target_id", "accounts", CUT, "ts", only="kind IN ('account','privacy')"),
    Ref("shop_tools", "reporters", "accounts", shape=IN_LIST),

    Ref("accounts", "agent_id", "agents"),
    Ref("invites", "agent_id", "agents", DELETE),
    Ref("reset_requests", "agent_id", "agents", DELETE, "created"),
    Ref("probes", "agent_id", "agents", DELETE, "created"),
    Ref("lent_time", "agent_id", "agents", DELETE, "started"),
    Ref("searches", "agent_id", "agents", DELETE, "ts"),
    Ref("tasks", "assignee", "agents", CUT, "updated"),
    Ref("tasks", "reviewer", "agents", CUT, "updated"),
    Ref("projects", "lead_by", "agents", CUT),
    Ref("tasks", "declined", "agents", CUT, shape=IN_LIST),
    Ref("tasks", "helpers", "agents", CUT, shape=IN_LIST),
    Ref("checkpoints", "writers", "agents", CUT, shape=IN_LIST),
    Ref("checkpoints", "dropped", "agents", CUT, shape=AS_KEY),

    Ref("tasks", "project_id", "projects"),
    Ref("files", "project_id", "projects"),
    Ref("ideas", "project_id", "projects"),
    Ref("uploads", "project_id", "projects"),
    Ref("handoffs", "project_id", "projects"),
    Ref("checkpoints", "project_id", "projects"),
    Ref("messages", "project_id", "projects"),
    Ref("searches", "project_id", "projects"),
    Ref("runs", "project_id", "projects"),
    Ref("runs", "for_project", "projects"),
    Ref("reports", "target_id", "projects", only="kind='project'"),
    Ref("reports", "target_id", "uploads", only="kind='upload'"),
    Ref("runs", "task_id", "tasks"),
    Ref("checkpoints", "task_id", "tasks"),
    Ref("shots", "run_id", "runs"),
)

OWN_NUMBER = re.compile(r"\bid INTEGER PRIMARY KEY\b(?!\s+AUTOINCREMENT)")
LISTS_OF_NAMES = ("hosts",)
NOBODY = "!none"
MB = 1 << 20
COPIES_WHILE_UPGRADING = 3.25


class NoRoomToUpgrade(Exception):
    pass


def refs_to(table):
    return [r for r in REFS if r.to == table]


def cut_value(db, ref):
    can_be_empty = not next(c["notnull"] for c in db.execute(f"PRAGMA table_info({ref.table})") if c["name"] == ref.column)
    return None if can_be_empty else 0


def let_go(db, ref, where, args=()):
    where = f"({ref.only}) AND {where}"
    if ref.when_gone == DELETE:
        db.execute(f"DELETE FROM {ref.table} WHERE {where}", args)
    elif ref.when_gone == CUT:
        db.execute(f"UPDATE {ref.table} SET {ref.column}=? WHERE {where}", (cut_value(db, ref), *args))


def take_out(db, ref, number):
    for r in db.execute(f"SELECT rowid AS row, {ref.column} AS held FROM {ref.table} WHERE instr({ref.column}, ?)>0", (str(number),)).fetchall():
        held = json.loads(r["held"])
        kept = [n for n in held if n != number] if ref.shape == IN_LIST else {k: v for k, v in held.items() if k != str(number)}
        db.execute(f"UPDATE {ref.table} SET {ref.column}=? WHERE rowid=?", (json.dumps(kept), r["row"]))


def forget(db, table, number):
    for ref in refs_to(table):
        if ref.shape == NUMBER:
            let_go(db, ref, f"{ref.column}=?", (number,))
        elif ref.when_gone == CUT:
            take_out(db, ref, number)
    db.execute(f"DELETE FROM {table} WHERE id=?", (number,))


def forget_what_is_gone(db):
    for ref in REFS:
        if ref.shape == NUMBER and ref.when_gone != KEEP:
            let_go(db, ref, f"{ref.column} IS NOT NULL AND {ref.column}<>0 AND {ref.column} NOT IN (SELECT id FROM {ref.to})")


def forget_what_came_before(db):
    for ref in REFS:
        if ref.made and ref.when_gone != KEEP:
            let_go(db, ref, f"{ref.made} < (SELECT o.created FROM {ref.to} o WHERE o.id={ref.table}.{ref.column})")


def highest_named(db, ref):
    if ref.shape == NUMBER:
        return db.execute(f"SELECT MAX({ref.column}) FROM {ref.table} WHERE {ref.only}").fetchone()[0] or 0
    held = [json.loads(r[0]) for r in db.execute(f"SELECT DISTINCT {ref.column} FROM {ref.table}")]
    return max((int(n) for numbers in held for n in numbers if n is not None), default=0)


def highest_given(db, table):
    numbers = [highest_named(db, ref) for ref in refs_to(table)]
    numbers.append(db.execute(f"SELECT MAX(id) FROM {table}").fetchone()[0] or 0)
    if table == "projects":
        numbers.append(int((db.execute("SELECT v FROM settings WHERE k='last_deleted_project'").fetchone() or [0])[0]))
    return max(numbers)


def number_for_good(db, table, sql):
    indexes = [r[0] for r in db.execute("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL", (table,))]
    last = highest_given(db, table)
    db.execute(f"ALTER TABLE {table} RENAME TO {table}_before")
    db.execute(OWN_NUMBER.sub("id INTEGER PRIMARY KEY AUTOINCREMENT", sql, count=1))
    db.execute(f"INSERT INTO {table} SELECT * FROM {table}_before")
    db.execute(f"DROP TABLE {table}_before")
    for index in indexes:
        db.execute(index)
    db.execute("DELETE FROM sqlite_sequence WHERE name=?", (table,))
    db.execute("INSERT INTO sqlite_sequence(name, seq) VALUES(?,?)", (table, last))


def tables_to_copy(db):
    return {r[0]: r[1] for r in db.execute("SELECT name, sql FROM sqlite_master WHERE type='table'") if OWN_NUMBER.search(r[1])}


def room_to_upgrade(db):
    size = db.execute("PRAGMA page_count").fetchone()[0] * db.execute("PRAGMA page_size").fetchone()[0]
    return size, int(size * COPIES_WHILE_UPGRADING) + MB


def free_space(path):
    try:
        disk = shutil.disk_usage(os.path.dirname(os.path.realpath(path)))
    except OSError:
        return None
    return disk.free if disk.total else None


def check_room(db, path):
    if not tables_to_copy(db):
        return
    size, needed = room_to_upgrade(db)
    free = free_space(path)
    if free is not None and free < needed:
        raise NoRoomToUpgrade(f"Not enough free space to upgrade the database. {path} is {size / MB:.0f} MB, and the upgrade needs "
                              f"{needed / MB:.0f} MB free on that disk; {free / MB:.0f} MB is. Nothing was changed. "
                              "Free some space, then start the hub again.")


def migrate(db):
    db.commit()
    db.execute("BEGIN IMMEDIATE")
    try:
        used_again = tables_to_copy(db)
        for table, sql in used_again.items():
            number_for_good(db, table, sql)
        if "accounts" in used_again:
            forget_what_came_before(db)
        forget_what_is_gone(db)
        db.commit()
    except BaseException:
        db.rollback()
        raise


def name_in_lists(listed, old, new=None):
    names = [n.strip() for n in (listed or "").split(",") if n.strip()]
    if old.lower() not in [n.lower() for n in names]:
        return listed
    left = [new if n.lower() == old.lower() else n for n in names]
    return ",".join(n for n in left if n) or NOBODY
