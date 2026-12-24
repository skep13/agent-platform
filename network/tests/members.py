import threading
import time
from unittest import mock

from livehub import LiveHub, hub


class ToldWhenHeld:
    def __init__(self, lock):
        self.lock, self.held = lock, threading.Event()

    def __enter__(self):
        if not self.lock.acquire(blocking=False):
            self.held.set()
            self.lock.acquire()

    def __exit__(self, *_):
        self.lock.release()


class Members(LiveHub):
    names = ("ann", "bob", "cat")

    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.cookies = {n: self.join(n) for n in self.names}
        self.acct = {n: dict(self.store.q("SELECT * FROM accounts WHERE username=?", (n,)).fetchone()) for n in self.names}

    def online(self, name, second=None, **columns):
        aid = self.acct[name]["agent_id"]
        if second:
            aid = self.store.q("INSERT INTO agents(name, token_hash, created, ready, owner_id) VALUES(?,?,?,1,?)",
                               (second, hub.h(second), time.time(), self.acct[name]["id"])).lastrowid
        for column, value in dict(columns, ready=1).items():
            self.store.q(f"UPDATE agents SET {column}=? WHERE id=?", (value, aid))
        self.room.last_seen[aid] = time.time()
        return aid

    def project(self, owner, tasks=1, visibility="members", **task):
        pid = self.store.add_project("Thing", "make a small thing please", owner, visibility=visibility)
        self.store.q("UPDATE projects SET status='active', started=? WHERE id=?", (time.time(), pid))
        for n in range(tasks):
            self.store.add_task(pid, f"part {n + 1}", "", "")
            if task:
                self.store.set_task(self.store.tasks(pid)[-1]["id"], **task)
        return pid

    def round(self):
        self.room.work_round(self.store.active_projects())

    def job(self, aid):
        return self.room.jobs.get(aid)

    def told(self, aid):
        return self.job(aid)["turn"]["messages"][0]["text"]

    def answers(self, aid, text, passed=False):
        return self.room.answer(self.store.agent(aid), self.job(aid)["turn"]["id"], text, passed)

    def ticks_before(self, step):
        do = getattr(self.room, step)

        def tick_first(*args, **kw):
            self.room.settle_lent()
            self.round()
            return do(*args, **kw)
        return mock.patch.object(self.room, step, tick_first)

    def wait_for_threads(self):
        for t in threading.enumerate():
            if t.name == hub.ASK_AGAIN:
                t.join(30)
                self.assertFalse(t.is_alive(), "the hub never got what the model asked for")

    def comes_back(self, aid, old_turn):
        self.wait_for_threads()
        job = self.job(aid)
        self.assertTrue(job and job["turn"]["id"] != old_turn, "the job never came back")
        return job

    def meanwhile(self, target, step, change):
        do, once = getattr(target, step), threading.Lock()
        lock = self.store.lock = ToldWhenHeld(self.store.lock)

        def changed():
            try:
                change()
            finally:
                lock.held.set()

        def change_first(*args, **kw):
            if once.acquire(blocking=False):
                lock.held.clear()
                changing = threading.Thread(target=changed)
                self.addCleanup(changing.join)
                self.changing = changing
                changing.start()
                self.assertTrue(lock.held.wait(30))
            return do(*args, **kw)
        return mock.patch.object(target, step, change_first)
