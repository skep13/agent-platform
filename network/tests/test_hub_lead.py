import time
import unittest

from members import Members
import hub
import lead
import tools


class LeadReview(Members):
    def finished(self, by, tasks=2, **project):
        pid = self.project("ann", tasks=tasks, **project)
        for t in self.store.tasks(pid):
            self.store.set_task(t["id"], status="done", assignee=by, note=f"did {t['seq']}")
        return pid

    def state(self, pid):
        p = self.store.project(pid)
        return p["status"], p["lead_state"], [t["status"] for t in p["tasks"]]

    def lead_job(self, aid):
        job = self.job(aid)
        self.assertEqual(job and job["kind"], "lead")
        return job

    def test_the_whole_project_is_read_before_it_ends(self):
        bob, cat = self.online("bob"), self.online("cat")
        pid = self.finished(bob)
        self.store.save_file(pid, "a.py", "print('whole')\n", "bob", 1)
        self.round()
        self.assertEqual(self.lead_job(cat)["turn"]["kind"], "review")
        self.assertIsNone(self.job(bob))
        for part in ("make a small thing please", "part 1", "part 2", "did 2", "print('whole')"):
            self.assertIn(part, self.told(cat))
        self.round()
        self.assertEqual(self.state(pid), ("active", "reading", ["done", "done"]))
        self.answers(cat, "[approve] It all fits.")
        self.round()
        p = self.store.project(pid)
        self.assertEqual((p["status"], p["lead_state"], p["lead_note"], p["lead_name"]), ("done", "done", "It all fits.", self.store.agent(cat)["name"]))

    def test_notes_go_back_once_and_only_once(self):
        bob, cat = self.online("bob"), self.online("cat")
        pid = self.finished(bob)
        self.round()
        self.answers(cat, "[changes] Nearly.\n[note task=2]the title is missing[/note]\n[note task=9]no such task[/note]")
        self.assertEqual(self.state(pid), ("active", "notes", ["done", "todo"]))
        self.round()
        self.assertEqual(self.job(bob)["kind"], "work")
        self.assertIn("the title is missing", self.told(bob))
        self.answers(bob, "[doc]now with a title[/doc]")
        self.round()
        self.assertEqual(self.job(cat)["kind"], "review")
        self.answers(cat, "[approve] good")
        self.round()
        self.assertIsNone(self.job(cat))
        self.assertEqual(self.state(pid), ("done", "notes", ["done", "done"]))

    def test_on_a_shared_project_a_lead_cannot_send_back_its_owners_own_work(self):
        bob, cat = self.online("bob"), self.online("cat")
        second = self.online("cat", second="cat-two")
        pid = self.finished(bob, tasks=3)
        first = self.store.tasks(pid)[0]
        self.store.set_task(first["id"], assignee=second)
        self.round()
        job = self.lead_job(bob if self.job(bob) else cat if self.job(cat) else second)
        self.assertNotEqual(job["turn"]["agent_id"], bob, "bob's owner did most of it")
        reader = job["turn"]["agent_id"]
        self.assertEqual(self.told(reader).count("you can't send this one back"), 1)
        self.answers(reader, "[changes]\n[note task=1]again[/note]\n[note task=3]again[/note]")
        self.assertEqual(self.state(pid)[2], ["done", "done", "todo"])

    def test_someone_who_helped_write_it_counts_as_a_writer(self):
        bob, cat = self.online("bob"), self.online("cat")
        pid = self.finished(bob, tasks=1)
        t = self.store.tasks(pid)[0]
        self.assertTrue(self.room.may_send_back(self.store.agent(cat), self.store.project(pid), t))
        self.store.set_task(t["id"], helpers=f"[{cat}]")
        t = self.store.tasks(pid)[0]
        self.assertFalse(self.room.may_send_back(self.store.agent(cat), self.store.project(pid), t))

    def test_the_projects_owners_model_leads_when_it_can_judge_as_much(self):
        ann, bob, cat = self.online("ann"), self.online("bob"), self.online("cat")
        self.finished(bob)
        self.round()
        self.lead_job(ann)
        self.assertIsNone(self.job(cat))

    def test_a_model_that_only_does_tasks_does_not_lead(self):
        ann, bob, cat = self.online("ann", own_role="worker"), self.online("bob"), self.online("cat")
        self.finished(bob)
        self.round()
        self.assertIsNone(self.job(ann))
        self.lead_job(cat)

    def test_a_private_project_is_led_by_its_owners_model_or_nobody(self):
        ann, bob = self.online("ann"), self.online("bob")
        pid = self.finished(ann, visibility="private")
        self.round()
        self.assertIsNone(self.job(bob))
        self.lead_job(ann)
        self.answers(ann, "[changes][note task=1]tidy it[/note]")
        self.assertEqual(self.state(pid), ("active", "notes", ["todo", "done"]))

    def test_nobody_to_lead_ends_the_project_after_the_wait_and_says_so(self):
        bob = self.online("bob")
        pid = self.finished(bob)
        self.round()
        self.assertEqual(self.state(pid)[0], "active")
        self.store.q("UPDATE tasks SET updated=? WHERE project_id=?", (time.time() - self.store.num("review_wait") - 1, pid))
        self.round()
        p = self.store.project(pid)
        self.assertEqual((p["status"], p["lead_state"]), ("done", "skipped"))
        self.assertIn("not reviewed as a whole", p["lead_note"])
        self.assertIsNone(self.job(bob))

    def test_two_failed_readings_end_it(self):
        bob, cat = self.online("bob"), self.online("cat")
        pid = self.finished(bob)
        for _ in range(lead.TRIES):
            self.assertEqual(self.state(pid)[0], "active")
            self.round()
            self.lead_job(cat)
            self.answers(cat, "", passed=True)
        self.round()
        self.assertEqual(self.state(pid)[:2], ("done", "skipped"))

    def test_it_can_be_turned_off(self):
        self.store.set("lead_review", "off")
        bob, cat = self.online("bob"), self.online("cat")
        pid = self.finished(bob)
        self.round()
        self.assertIsNone(self.job(cat))
        self.assertEqual(self.state(pid)[0], "done")

    def test_a_lead_that_drops_out_is_replaced_and_paid_once(self):
        bob, cat, ann = self.online("bob"), self.online("cat"), self.online("ann", own_role="none")
        pid = self.finished(ann)
        self.round()
        first = bob if self.job(bob) else cat
        other = cat if first == bob else bob
        self.store.save_file(pid, "a.py", "kept = 1\n", "ann", 1)
        turn = self.lead_job(first)["turn"]["id"]
        self.answers(first, "[read]a.py[/read]")
        self.comes_back(first, turn)
        self.room.let_go(first)
        self.assertEqual(self.state(pid)[1], "")
        self.round()
        self.lead_job(other)
        self.assertIn("Carry on from what was finished", self.told(other))
        self.assertFalse(self.room.answer(self.store.agent(first), turn, "[approve]", False))
        self.answers(other, "[approve] fine")
        ledger = {r["owner_id"]: (r["given"], r["used"]) for r in self.store.q("SELECT * FROM ledger")}
        self.assertEqual(sorted(ledger.values()), [(0, 1), (1, 0)])

    def test_a_restart_asks_again(self):
        bob, cat = self.online("bob"), self.online("cat")
        pid = self.finished(bob)
        self.round()
        self.assertEqual(self.state(pid)[1], "reading")
        self.room = hub.Room(self.store)
        self.assertEqual(self.state(pid)[1], "")
        self.online("bob"), self.online("cat")
        self.round()
        self.lead_job(cat)

    def test_a_research_loop_has_no_lead(self):
        bob, cat = self.online("bob"), self.online("cat")
        pid = self.finished(bob)
        self.store.q("UPDATE projects SET max_rounds=1, round=1 WHERE id=?", (pid,))
        self.store.q("UPDATE tasks SET round=1 WHERE project_id=?", (pid,))
        self.round()
        self.assertEqual({j["kind"] for j in self.room.jobs.values()}, {"ideas"})


class Notes(unittest.TestCase):
    def test_notes_are_found_however_they_are_written(self):
        said = "[note task=1]a[/note] [NOTE task=\"2\"] b\nc [note task=#3]d"
        self.assertEqual(tools.NOTES.findall(said), [(1, "a"), (2, "b\nc"), (3, "d")])
        self.assertEqual(tools.NOTES.findall("[note]x[/note] [note task=x]y[/note]"), [])

    def test_a_long_reply_takes_no_longer_than_its_length(self):
        for text in ("[note task=1]" * 60_000, "[note " * 100_000, "[note" + " " * 300_000, "[note task=1" * 60_000):
            began = time.process_time()
            tools.NOTES.findall(text)
            self.assertLess(time.process_time() - began, 3)


if __name__ == "__main__":
    unittest.main()
