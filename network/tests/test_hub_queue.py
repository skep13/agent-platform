"""N2: the network's queue, priority rules, reviews only from another owner, who sees a project."""
import time
import unittest
from unittest import mock

from livehub import LiveHub, hub


class Queue(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.cookies = {n: self.join(n) for n in ("ann", "bob", "cat")}
        self.acct = {n: self.store.q("SELECT * FROM accounts WHERE username=?", (n,)).fetchone() for n in self.cookies}

    def online(self, name, extra=None):
        """Bring someone's AI online (or a second AI of theirs, named extra)."""
        a = self.acct[name]
        aid = a["agent_id"]
        if extra:
            aid = self.store.q("INSERT INTO agents(name, token_hash, created, ready, owner_id) VALUES(?,?,?,1,?)",
                               (extra, hub.h(extra), time.time(), a["id"])).lastrowid
        self.store.q("UPDATE agents SET ready=1 WHERE id=?", (aid,))
        self.room.last_seen[aid] = time.time()
        return aid

    def project(self, owner, title="Thing", visibility="members", task_status=None):
        pid = self.store.add_project(title, "make a small thing please", owner, visibility=visibility)
        self.store.q("UPDATE projects SET status='active', started=? WHERE id=?", (time.time(), pid))
        self.store.add_task(pid, "part one", "", "")
        tid = self.store.tasks(pid)[0]["id"]
        if task_status:
            self.store.set_task(tid, **task_status)
        return pid, tid

    def job_of(self, aid):
        return self.room.jobs.get(aid)

    def test_several_projects_run_at_once_and_people_take_turns(self):
        self.store.set("max_active_projects", "2")
        a1 = self.store.add_project("A1", "make a small thing please", "ann")
        self.store.add_project("A2", "make a small thing please", "ann")
        b1 = self.store.add_project("B1", "make a small thing please", "bob")
        self.room.ensure_project()
        active = {p["id"] for p in self.store.active_projects()}
        self.assertEqual(active, {a1, b1}, "Bob's project starts before Ann's second one")

    def test_your_model_works_on_your_project_first(self):
        ann, bob = self.online("ann"), self.online("bob")
        pid, tid = self.project("ann")
        self.store.add_task(pid, "part two", "", "")
        self.room.work_round(self.store.active_projects())
        self.assertEqual(self.job_of(ann)["task_id"], tid)
        self.assertEqual(self.job_of(bob)["project_id"], pid, "Bob's idle AI helps, since he lends it")

    def test_a_test_question_with_no_text_doesnt_stop_the_projects(self):
        ann = self.online("ann")
        self.store.set_tryout(ann, state="done")
        pid, tid = self.project("ann")
        self.store.q("INSERT INTO probes (agent_id, label, spec, created) VALUES (?,?,?,?)",
                     (ann, "bad", '{"messages": [{"role": "user", "content": "hello"}]}', time.time()))
        self.room.tick()
        self.assertEqual(self.job_of(ann)["task_id"], tid)
        self.assertEqual(self.store.q("SELECT state FROM probes").fetchone()["state"], "failed")

    def test_one_broken_step_or_project_doesnt_stop_the_others(self):
        ann, bob = self.online("ann"), self.online("bob")
        for a in (ann, bob):
            self.store.set_tryout(a, state="done")
        broken, _ = self.project("ann")
        fine, tid = self.project("bob")
        work_tick = self.room.work_tick

        def sometimes(p, phase=None):
            if p["id"] == broken:
                raise KeyError("title")
            return work_tick(p, phase=phase)
        with mock.patch.object(self.room, "work_tick", sometimes), mock.patch.object(self.room, "probe_tick", side_effect=OSError("disk")):
            with self.assertRaises(OSError):            # still said out loud, once everything has had its turn
                self.room.tick()
        self.assertEqual(self.job_of(bob)["task_id"], tid)

    def test_a_task_everyone_passed_on_is_offered_again_and_then_skipped(self):
        ann, bob = self.online("ann"), self.online("bob")
        pid, tid = self.project("ann", task_status={"declined": [ann]})
        tick = lambda: self.room.work_round(self.store.active_projects())
        ago = lambda s: self.store.q("UPDATE tasks SET updated=? WHERE id=?", (time.time() - s, tid))
        tick()
        self.assertEqual(self.job_of(bob)["task_id"], tid, "Bob hasn't had a go yet")
        self.room.jobs.clear()
        self.store.set_task(tid, status="todo", declined=[ann, bob])
        tick()
        self.assertFalse(self.room.jobs, "not straight away: the model may be busy")
        ago(hub.TASK_RETRY_WAIT + 1)
        tick()
        self.assertEqual(self.job_of(ann)["task_id"], tid)
        self.room.jobs.clear()
        self.store.set_task(tid, status="todo", declined=[ann, bob] * hub.TASK_TRIES)
        tick()
        self.assertEqual(self.store.task(tid)["status"], "skipped")
        self.assertFalse(self.room.jobs)

    def test_a_model_that_isnt_lent_only_works_for_its_owner(self):
        self.online("ann")
        bob = self.online("bob")
        self.store.q("UPDATE agents SET lend=0 WHERE id=?", (bob,))
        pid, _ = self.project("ann")
        self.store.add_task(pid, "part two", "", "")
        self.room.work_round(self.store.active_projects())
        self.assertIsNone(self.job_of(bob))

    def test_nobody_else_works_on_a_private_project(self):
        bob = self.online("bob")
        self.project("ann", visibility="private")
        self.room.work_round(self.store.active_projects())
        self.assertIsNone(self.job_of(bob))

    def test_reviews_never_come_from_the_same_owner(self):
        ann = self.online("ann")
        ann2 = self.online("ann", extra="ann-two")
        pid, tid = self.project("ann", task_status={"status": "review", "assignee": ann})
        self.room.work_round(self.store.active_projects())
        self.assertIsNone(self.job_of(ann2), "Ann's second AI doesn't review Ann's work")
        self.assertEqual(self.store.task(tid)["status"], "review", "it waits for someone else's AI")
        bob = self.online("bob")
        self.room.work_round(self.store.active_projects())
        self.assertEqual((self.job_of(bob)["kind"], self.job_of(bob)["task_id"]), ("review", tid))

    def test_with_no_outside_reviewer_for_long_enough_the_task_is_accepted_and_says_so(self):
        ann = self.online("ann")
        self.online("ann", extra="ann-two")
        pid, tid = self.project("ann", task_status={"status": "review", "assignee": ann})
        self.store.q("UPDATE tasks SET updated=? WHERE id=?", (time.time() - 4000, tid))
        self.room.work_round(self.store.active_projects())
        t = self.store.task(tid)
        self.assertEqual(t["status"], "done")
        self.assertIn("unreviewed", t["review"])

    def test_who_sees_a_project(self):
        pub = self.store.add_project("Open", "make a small thing please", "ann", visibility="public")
        mem = self.store.add_project("Members", "make a small thing please", "ann")
        priv = self.store.add_project("Mine", "make a small thing please", "ann", visibility="private")
        seen = lambda cookie=None: {p["id"] for p in self.request("GET", "/api/projects", cookie=cookie)[1]}
        self.assertEqual(seen(), {pub})
        self.assertEqual(seen(self.cookies["bob"]), {pub, mem})
        self.assertEqual(seen(self.cookies["ann"]), {pub, mem, priv})
        self.assertEqual(self.request("GET", f"/api/projects/{priv}", cookie=self.cookies["bob"])[0], 404)
        self.assertEqual(self.request("GET", f"/api/projects/{priv}/zip", cookie=self.cookies["bob"])[0], 404)

    def test_only_the_owner_changes_a_project_and_approves_the_result(self):
        self.online("ann")
        self.online("bob")
        pid, _ = self.project("ann")
        self.assertEqual(self.request("POST", f"/api/projects/{pid}/cancel", {}, cookie=self.cookies["bob"])[0], 403)
        self.assertEqual(self.request("POST", f"/api/projects/{pid}/done", {}, cookie=self.cookies["ann"])[0], 200)
        self.assertEqual(self.request("POST", f"/api/projects/{pid}/approve", {}, cookie=self.cookies["bob"])[0], 403)
        self.assertEqual(self.request("POST", f"/api/projects/{pid}/approve", {}, cookie=self.cookies["ann"])[0], 200)
        self.assertTrue(self.store.project(pid, with_doc=False)["approved"])

    def test_people_can_only_queue_a_few_projects(self):
        self.online("bob")                               # (Ann made the first account: she's the host)
        self.store.set("projects_per_person", "1")
        body = {"title": "One", "brief": "make a small thing please"}
        self.assertEqual(self.request("POST", "/api/projects", body, cookie=self.cookies["bob"])[0], 200)
        self.assertEqual(self.request("POST", "/api/projects", body, cookie=self.cookies["bob"])[0], 429)


if __name__ == "__main__":
    unittest.main()
