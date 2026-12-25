import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from livehub import hub
from members import Members
import carry
import connector

LOOKS = "[read]notes.txt[/read]"
TRIES_HALF = "[file path=app.py]\nprint('half')\n[/file]\n[tool name=calc]\n1 + 1\n[/tool]"


class Drafts(unittest.TestCase):
    def test_the_newest_version_of_each_file_is_kept(self):
        kept = carry.add_drafts({}, carry.draft_blocks("[file path=a.py]\none\n[/file][edit path=b.py][old]x[/old][new]y[/new][/edit]"), 1000)
        kept = carry.add_drafts(kept, carry.draft_blocks("[file path=a.py]\ntwo\n[/file][file path=b.py]\nall of b\n[/file][doc]Hello[/doc]"), 1000)
        self.assertEqual(list(kept), ["file a.py", "file b.py", "doc"])
        self.assertIn("two", kept["file a.py"])

    def test_only_so_much_is_kept(self):
        kept = carry.add_drafts({}, {"file a": "a" * 60, "file b": "b" * 60}, 100)
        self.assertEqual(list(kept), ["file b"])
        self.assertIn("too long to pass on", carry.add_drafts({}, {"file big": "x" * 5000}, 100)["file big"])


class StandIns(Members):
    def setUp(self):
        super().setUp()
        self.addCleanup(self.wait_for_threads)

    def polls(self, name, instance="a" * 16):
        agent = self.store.agent_by_name(name) if isinstance(name, str) else self.store.agent(name)
        with mock.patch.object(hub, "POLL_WAIT", 0.01):
            return self.room.poll(agent, instance)

    def quiet_for(self, aid, seconds):
        self.room.drop_silent()
        job = self.job(aid)
        for key in ("sent", "beat", "delivered"):
            if key in job:
                job[key] -= seconds
        self.room.last_seen[aid] -= seconds

    def ledger(self):
        return {r["owner_id"]: (r["given"], r["used"]) for r in self.store.q("SELECT * FROM ledger")}

    def given_anew(self, aid, name):
        self.assertIsNone(self.job(aid))
        self.online(name)
        self.round()
        self.assertEqual(self.polls(aid)["id"], self.job(aid)["turn"]["id"], "the turn it never collected is gone, so the new one comes first")

    def test_a_model_that_comes_back_gets_its_new_turn_first(self):
        bob = self.online("bob")
        self.project("ann")
        self.round()
        self.quiet_for(bob, 10000)
        self.room.drop_silent()
        self.given_anew(bob, "bob")

    def test_a_stranger_that_was_stopped_gets_its_next_turn_first(self):
        bob, pid = self.online("bob"), self.project("ann")
        self.round()
        self.made_private(pid)
        self.project("cat")
        self.given_anew(bob, "bob")

    def test_what_was_kept_goes_with_the_project(self):
        pid, other = self.project("ann"), self.project("ann")
        for of in (pid, other):
            self.store.q("INSERT INTO checkpoints(project_id, kind, task_id, found) VALUES(?, 'work', 1, 'something private')", (of,))
        self.store.delete_project(pid)
        self.assertEqual([r["project_id"] for r in self.store.q("SELECT project_id FROM checkpoints")], [other])

    def started_by_bob(self):
        bob = self.online("bob")
        pid = self.project("ann")
        self.store.save_file(pid, "notes.txt", "the magic number is 42", "ann", 0)
        self.round()
        for text in (LOOKS, TRIES_HALF):
            self.polls(bob)
            turn = self.job(bob)["turn"]["id"]
            self.assertTrue(self.answers(bob, text))
            self.comes_back(bob, turn)
        self.polls(bob)
        return bob, pid

    def test_another_model_carries_on_with_what_was_finished(self):
        bob, pid = self.started_by_bob()
        late = self.job(bob)["turn"]["id"]
        self.quiet_for(bob, 1000)
        cat = self.online("cat")
        self.round()
        self.assertIsNone(self.job(bob))
        self.assertEqual(self.job(cat)["project_id"], pid)
        self.assertIn("the magic number is 42", self.told(cat))
        self.assertIn("print('half')", self.told(cat))
        self.assertEqual((self.job(cat)["looked"], self.job(cat)["tooled"]), (1, 1), "what was used up stays used up")
        self.assertFalse(self.room.answer(self.store.agent(bob), late, "[doc]too late[/doc]", False), "the late answer is refused")
        self.assertEqual(self.store.tasks(pid)[0]["assignee"], cat)
        self.assertTrue(self.answers(cat, "[doc]all done[/doc]"))
        self.assertEqual((self.store.tasks(pid)[0]["status"], self.store.tasks(pid)[0]["doc_part"]), ("review", "all done"))
        self.assertEqual(self.ledger(), {self.acct["cat"]["id"]: (1, 0), self.acct["ann"]["id"]: (0, 1)}, "one job, counted once")
        self.assertIsNone(self.room.checkpoint(pid, "work", self.store.tasks(pid)[0]["id"]))

    def test_an_answer_to_an_earlier_step_is_refused_while_the_next_one_runs(self):
        bob = self.online("bob")
        pid = self.project("ann")
        self.store.save_file(pid, "a.py", "x = 1\n", "ann", 1)
        self.round()
        first = self.job(bob)["turn"]["id"]
        self.answers(bob, "[read]a.py[/read]")
        self.comes_back(bob, first)
        self.assertFalse(self.room.answer(self.store.agent(bob), first, "[doc]sent twice[/doc]", False))
        self.assertIsNotNone(self.job(bob))
        self.assertEqual(self.store.tasks(pid)[0]["status"], "working")

    def test_a_tick_between_two_steps_gives_the_model_no_second_job(self):
        bob = self.online("bob")
        pid = self.project("ann", tasks=2)
        self.store.save_file(pid, "a.py", "x = 1\n", "ann", 1)
        self.round()
        first = self.job(bob)["turn"]["id"]
        with self.ticks_before("look_again"):
            self.answers(bob, "[read]a.py[/read]")
        self.assertEqual(self.comes_back(bob, first)["task_id"], self.store.tasks(pid)[0]["id"])
        self.assertEqual([t["status"] for t in self.store.tasks(pid)], ["working", "todo"])

    def test_a_job_taken_away_while_its_answer_is_read_is_not_given_back(self):
        bob = self.online("bob")
        pid = self.project("ann")
        self.round()
        look = self.room.look_again

        def skipped_first(*args):
            self.assertEqual(self.request("POST", f"/api/projects/{pid}/tasks/{self.store.tasks(pid)[0]['id']}/skip", {}, cookie=self.cookies["ann"])[0], 200)
            return look(*args)
        with mock.patch.object(self.room, "look_again", skipped_first):
            self.answers(bob, "[read]a.py[/read]")
        self.assertIsNone(self.job(bob))
        self.assertEqual(self.store.q("SELECT COUNT(*) c FROM checkpoints").fetchone()["c"], 0)

    def test_an_answer_that_breaks_the_hub_does_not_keep_its_model_busy(self):
        bob = self.online("bob")
        self.project("ann")
        self.round()
        with mock.patch.object(self.room, "finish_job", side_effect=RuntimeError), self.assertRaises(RuntimeError):
            self.answers(bob, "[doc]done[/doc]")
        self.assertIsNone(self.job(bob))

    def test_a_model_with_a_beating_heart_keeps_its_job(self):
        bob, _ = self.started_by_bob()
        self.quiet_for(bob, 1000)
        self.assertTrue(self.room.beat(bob, self.job(bob)["turn"]["id"]))
        self.round()
        self.assertIsNotNone(self.job(bob))
        self.assertFalse(self.room.beat(bob, "another turn"))

    def test_an_old_connector_that_sends_no_beats_keeps_its_job_until_time_is_up(self):
        bob = self.online("bob")
        self.project("ann")
        self.round()
        self.polls(bob, "")
        self.quiet_for(bob, 1000)
        self.round()
        self.assertIsNotNone(self.job(bob))
        self.job(bob)["deadline"] = 0
        self.round()
        self.assertIsNone(self.job(bob))

    def test_a_job_nobody_picked_up_moves_on_and_is_never_handed_out_late(self):
        bob = self.online("bob")
        pid = self.project("ann")
        self.round()
        self.round()
        turn = self.job(bob)["turn"]
        self.quiet_for(bob, 1000)
        cat = self.online("cat")
        self.round()
        self.assertEqual(self.job(cat)["project_id"], pid)
        self.assertIsNone(self.polls(bob))
        self.room.inbox[bob].put(turn)
        self.assertIsNone(self.polls(bob))

    def test_a_connector_that_asks_for_work_again_gets_it_once_more_and_then_loses_it(self):
        bob, pid = self.started_by_bob()
        turn = self.job(bob)["turn"]
        self.assertIsNone(self.polls(bob, "b" * 16), "a second connector with the same key says nothing about the first")
        self.assertEqual(self.polls(bob), turn)
        self.assertEqual(self.job(bob)["turn"], turn)
        self.assertIsNone(self.polls(bob))
        self.assertIsNone(self.job(bob))
        self.assertEqual(self.store.tasks(pid)[0]["status"], "todo")

    def test_a_restarted_connector_gets_its_job_back_when_the_old_one_stopped_beating(self):
        bob, _ = self.started_by_bob()
        turn = self.job(bob)["turn"]
        self.quiet_for(bob, hub.carry.BEAT_EVERY)
        self.assertIsNone(self.polls(bob, "b" * 16), "one late beat is not a restart")
        self.quiet_for(bob, hub.carry.BEAT_EVERY * hub.carry.BEATS_MISSED)
        self.assertEqual(self.polls(bob, "b" * 16), turn)
        self.quiet_for(bob, hub.carry.BEAT_EVERY)
        self.assertEqual(self.job(bob)["instance"], "b" * 16)
        self.assertTrue(self.answers(bob, "[file path=app.py]\nprint('all')\n[/file]"))

    def test_a_connector_that_asks_while_its_tool_runs_does_not_get_the_old_turn(self):
        bob = self.online("bob")
        self.project("ann")
        self.round()
        started, done = threading.Event(), threading.Event()
        self.addCleanup(done.set)

        def slow_tool(*_, **__):
            started.set()
            done.wait(30)
            return "42"
        for instance in ("a" * 16, ""):
            with self.subTest(instance=instance), mock.patch.object(self.room, "call_tool", slow_tool):
                started.clear()
                done.clear()
                old = self.polls(bob, instance)["id"]
                self.assertTrue(self.answers(bob, TRIES_HALF))
                self.assertTrue(started.wait(30))
                self.assertIsNone(self.polls(bob, instance))
                done.set()
                self.comes_back(bob, old)

    def test_the_stand_in_must_be_allowed_to_take_the_project(self):
        bob, pid = self.started_by_bob()
        self.store.q("UPDATE projects SET visibility='private' WHERE id=?", (pid,))
        self.quiet_for(bob, 1000)
        cat = self.online("cat")
        self.round()
        self.assertIsNone(self.job(cat))
        ann = self.online("ann")
        self.round()
        self.assertIn("print('half')", self.told(ann))

    def made_private(self, pid):
        self.assertEqual(self.request("POST", f"/api/projects/{pid}/visibility", {"visibility": "private"}, cookie=self.cookies["ann"])[0], 200)

    def test_a_project_made_private_stops_a_strangers_work_at_once(self):
        bob, pid = self.started_by_bob()
        turn = self.job(bob)["turn"]["id"]
        self.made_private(pid)
        self.assertIsNone(self.job(bob))
        self.assertFalse(self.room.answer(self.store.agent(bob), turn, LOOKS, False), "it reads no more files")
        self.assertEqual((self.store.tasks(pid)[0]["status"], self.store.tasks(pid)[0]["declined"]), ("todo", []))
        self.round()
        self.assertIsNone(self.job(bob))
        ann = self.online("ann")
        self.room.ensure_project()                   # it waited in the queue for a model of its owner's
        self.round()
        self.assertIn("print('half')", self.told(ann))

    def test_a_project_made_private_stops_a_strangers_review_and_lead(self):
        ann, bob = self.acct["ann"]["agent_id"], self.online("bob")
        for status, reviewing, after in (("review", "review", "review"), ("done", "lead", "done")):
            with self.subTest(kind=reviewing):
                pid = self.project("ann", status=status, assignee=ann)
                self.round()
                self.assertEqual(self.job(bob)["kind"], reviewing)
                self.made_private(pid)
                self.assertIsNone(self.job(bob))
                p = self.store.project(pid)
                self.assertEqual((p["tasks"][0]["status"], p["tasks"][0]["reviewer_name"], p["lead_state"]), (after, None, ""))
                self.store.finish_project(pid, "done", "")

    def test_the_owners_own_model_and_other_projects_go_on(self):
        ann, bob = self.online("ann"), self.online("bob")
        mine, other = self.project("ann"), self.project("ann")
        self.round()
        self.assertEqual((self.job(ann)["project_id"], self.job(bob)["project_id"]), (mine, other))
        self.made_private(mine)
        self.assertEqual((self.job(ann)["project_id"], self.job(bob)["project_id"]), (mine, other))
        self.request("POST", f"/api/projects/{other}/visibility", {"visibility": "public"}, cookie=self.cookies["ann"])
        self.assertIsNotNone(self.job(bob))

    def test_an_answer_being_read_when_the_project_goes_private_gets_no_files(self):
        bob = self.online("bob")
        pid = self.project("ann")
        self.store.save_file(pid, "notes.txt", "the magic number is 42", "ann", 0)
        self.round()
        look = self.room.look_again

        def private_first(*args):
            self.made_private(pid)
            return look(*args)
        with mock.patch.object(self.room, "look_again", private_first):
            self.assertTrue(self.answers(bob, LOOKS))
        self.assertIsNone(self.job(bob))
        self.assertEqual(self.store.tasks(pid)[0]["status"], "todo")
        self.assertIsNone(self.polls(bob))

    def test_a_tool_still_running_when_the_project_goes_private_tells_the_stranger_nothing(self):
        bob = self.online("bob")
        pid = self.project("ann")
        self.round()
        job, going, finished = self.job(bob), threading.Event(), threading.Event()
        self.room.jobs.pop(bob)
        self.addCleanup(finished.set)
        self.room.ask_again(job, self.store.agent(bob), "", lambda: going.set() or finished.wait() and "a secret", False, "go on")
        self.assertTrue(going.wait(30))
        self.made_private(pid)
        finished.set()
        self.wait_for_threads()
        self.assertIsNone(self.job(bob))
        self.assertIsNone(self.polls(bob))
        self.assertEqual(self.store.tasks(pid)[0]["status"], "todo")

    def test_a_model_whose_answer_is_read_while_the_project_goes_private_gets_no_second_job(self):
        bob = self.online("bob")
        pid, other = self.project("ann"), self.project("ann")
        self.round()
        do, seen = self.room.handed_in, []

        def private_first(*args):
            self.made_private(pid)
            self.round()
            seen.append(self.job(bob)["project_id"])
            return do(*args)
        with mock.patch.object(self.room, "handed_in", private_first):
            self.assertTrue(self.answers(bob, "[doc]all of it[/doc]"))
        self.assertEqual(seen, [pid])
        self.assertIsNone(self.job(bob))
        self.assertEqual((self.store.tasks(pid)[0]["doc_part"], self.store.tasks(other)[0]["status"]), ("all of it", "todo"))

    def test_a_newcomer_goes_on_with_its_tryout_when_a_project_goes_private(self):
        bob, pid = self.online("bob"), self.project("ann")
        self.room.send_tryout(self.store.agent(bob))
        self.made_private(pid)
        self.assertEqual(self.job(bob)["kind"], "tryout")

    def test_a_connector_that_asks_for_work_while_its_answer_is_read_loses_nothing(self):
        bob, pid = self.online("bob"), self.project("ann")
        self.round()
        self.polls(bob)
        do, held = self.room.handed_in, []

        def asked_first(*args):
            self.polls(bob)
            held.append(self.job(bob))
            return do(*args)
        with mock.patch.object(self.room, "handed_in", asked_first):
            self.answers(bob, "[doc]all of it[/doc]")
        self.assertIsNotNone(held[0])
        self.assertEqual(self.store.tasks(pid)[0]["doc_part"], "all of it")

    def test_a_task_skipped_while_its_job_is_taken_back_stays_skipped(self):
        bob, pid = self.online("bob"), self.project("ann")
        self.round()
        withdrawn, task = self.room.job_withdrawn, self.store.tasks(pid)[0]["id"]

        def skipped_first(job):
            self.assertEqual(self.request("POST", f"/api/projects/{pid}/tasks/{task}/skip", {}, cookie=self.cookies["ann"])[0], 200)
            return withdrawn(job)
        with mock.patch.object(self.room, "job_withdrawn", skipped_first):
            self.made_private(pid)
        self.assertIsNone(self.job(bob))
        self.assertEqual(self.store.task(task)["status"], "skipped")

    def test_a_model_that_was_removed_may_not_see_a_private_project(self):
        bob, pid = self.online("bob"), self.project("ann")
        self.round()
        self.store.q("DELETE FROM agents WHERE id=?", (bob,))
        self.made_private(pid)
        self.assertIsNone(self.job(bob))
        self.assertEqual(self.store.tasks(pid)[0]["status"], "todo")

    def test_nobodys_model_may_not_see_nobodys_private_project(self):
        bob, pid = self.online("bob"), self.project("ann")
        self.store.q("UPDATE agents SET owner_id=NULL WHERE id=?", (bob,))
        self.store.q("UPDATE projects SET owner_id=NULL WHERE id=?", (pid,))
        self.assertFalse(self.room.is_outsider(bob, pid))
        self.store.set_visibility(pid, "private")
        self.assertTrue(self.room.is_outsider(bob, pid))

    def test_a_job_handed_out_while_the_project_goes_private_is_taken_back(self):
        for step in ("carry_into", "note_lent"):
            for tasks in (1, 0):
                with self.subTest(step=step, tasks=tasks):
                    bob, cat = self.online("bob"), self.online("cat")
                    pid = self.project("ann", tasks=tasks)
                    do = getattr(self.room, step)

                    def private_first(*args):
                        self.made_private(pid)
                        return do(*args)
                    with mock.patch.object(self.room, step, private_first):
                        self.round()
                    self.assertEqual((self.job(bob), self.job(cat)), (None, None))
                    self.assertIsNone(self.polls(bob))
                    self.assertEqual([t["status"] for t in self.store.tasks(pid)], ["todo"] * tasks)
                    self.store.finish_project(pid, "done", "")

    def handed_out_before(self, step):
        do = getattr(self.store, step)

        def after_a_round(*args):
            self.round()
            self.assertTrue(self.room.jobs)
            return do(*args)
        return mock.patch.object(self.store, step, after_a_round)

    def test_a_job_handed_out_in_the_middle_of_a_deletion_ends_with_it(self):
        ann, bob = self.online("ann"), self.online("bob")
        pid = self.project("ann")
        self.store.q("UPDATE projects SET status='queued' WHERE id=?", (pid,))
        with self.handed_out_before("delete_project"), \
                mock.patch.object(self.store, "active_projects", lambda: [self.store.project(pid)] if self.store.project(pid) else []):
            self.assertEqual(self.request("POST", f"/api/projects/{pid}/delete", {}, cookie=self.cookies["ann"])[0], 200)
        self.assertEqual((self.room.jobs, [self.room.inbox[a].qsize() for a in (ann, bob) if a in self.room.inbox]), ({}, [0]))

    def test_a_job_handed_out_in_the_middle_of_an_accounts_deletion_ends_with_it(self):
        self.online("bob")
        for step, owner in (("delete_project", "ann"), ("remove_agent", "cat")):
            with self.subTest(step):
                gone = {"ann": "ann", "cat": "bob"}[owner]
                pid = self.project(owner)
                with self.handed_out_before(step):
                    self.assertEqual(self.request("POST", "/api/me/delete", {"password": "a-long-password"}, cookie=self.cookies[gone])[0], 200)
                self.assertEqual(self.room.jobs, {})
                self.assertEqual([t["status"] for t in self.store.tasks(pid)], [] if owner == "ann" else ["todo"])
        self.assertEqual(self.store.q("SELECT * FROM checkpoints").fetchall(), [])

    def test_a_job_handed_out_while_its_project_is_stopped_and_deleted_is_taken_back(self):
        for step in ("carry_into", "note_lent"):
            with self.subTest(step=step):
                bob, pid = self.online("bob"), self.project("ann", visibility="members")
                do = getattr(self.room, step)

                def deleted_first(*given):
                    self.room.end_project(pid, "cancelled", "stopped")
                    self.room.drop_jobs(pid)
                    self.store.delete_project(pid)
                    return do(*given)
                before = self.store.recent(200)
                with mock.patch.object(self.room, step, deleted_first), mock.patch.object(self.room, "ensure_project"):
                    self.round()
                self.assertIsNone(self.job(bob))
                self.assertIsNone(self.polls(bob))
                said = [m["text"] for m in self.store.recent(200) if m not in before]
                self.assertFalse([text for text in said if "is working on" in text])

    def test_the_same_model_carries_on_when_there_is_nobody_else_but_not_for_ever(self):
        bob, pid = self.started_by_bob()
        for drops in range(1, 4):
            self.assertIsNotNone(self.job(bob), drops)
            self.quiet_for(bob, 1000)
            self.room.drop_silent()
            self.online("bob")
            self.round()
        self.assertIsNone(self.job(bob))
        self.assertEqual(self.store.tasks(pid)[0]["declined"], [bob])

    def test_nobody_whose_draft_went_into_the_work_reviews_it(self):
        bob, pid = self.started_by_bob()
        self.quiet_for(bob, 1000)
        ann = self.online("ann")
        self.round()
        self.answers(ann, "[doc]finished it[/doc]")
        self.online("bob")
        self.round()
        self.assertIsNone(self.job(bob), "half of it is Bob's own work")
        cat = self.online("cat")
        self.round()
        self.assertEqual(self.job(cat)["kind"], "review")

    def test_a_reviewer_that_only_looked_things_up_may_be_replaced_and_the_review_counts_once(self):
        ann, bob = self.online("ann"), self.online("bob")
        pid = self.project("ann", status="review", assignee=ann)
        self.store.save_file(pid, "notes.txt", "the magic number is 42", "ann", 0)
        self.round()
        self.polls(bob)
        first = self.job(bob)["turn"]["id"]
        self.answers(bob, "[read]notes.txt[/read]")
        self.comes_back(bob, first)
        self.polls(bob)
        self.quiet_for(bob, 1000)
        cat = self.online("cat")
        self.round()
        self.assertEqual(self.job(cat)["kind"], "review")
        self.assertIn("magic number is 42", self.told(cat))
        self.answers(cat, "[approve] good")
        self.assertEqual(self.store.tasks(pid)[0]["status"], "done")
        self.assertEqual(self.ledger(), {self.acct["cat"]["id"]: (1, 0), self.acct["ann"]["id"]: (0, 1)})

    def test_a_planner_that_drops_does_not_use_up_the_tries(self):
        bob = self.online("bob")
        self.online("cat")
        pid = self.project("ann", tasks=0)
        self.store.set("min_agents", "1")
        self.round()
        planner = next(iter(self.room.jobs))
        self.quiet_for(planner, 1000)
        self.round()
        self.assertNotIn(pid, self.room.plan_tries)
        self.assertNotIn(planner, self.room.jobs)
        self.assertEqual([j["kind"] for j in self.room.jobs.values()], ["plan"])
        self.assertIn(bob, (planner, *self.room.jobs))

    def test_a_tool_that_finishes_after_its_model_left_is_not_run_again(self):
        bob = self.online("bob")
        self.project("ann")
        self.round()
        self.polls(bob)
        job, going, finished = self.job(bob), threading.Event(), threading.Event()
        self.room.jobs.pop(bob)
        def slow():
            going.set()
            finished.wait()
            return "the slow answer"
        self.addCleanup(finished.set)
        self.room.ask_again(job, self.store.agent(bob), TRIES_HALF, slow, False, "go on", tooled=1)
        self.assertTrue(going.wait(30))
        self.room.let_go(bob)
        finished.set()
        self.wait_for_threads()
        cat = self.online("cat")
        self.room.last_seen.pop(bob)
        self.round()
        self.assertIn("the slow answer", self.told(cat))
        self.assertEqual(self.job(cat)["tooled"], 1)

    def test_a_job_the_hub_is_busy_with_is_not_the_models_silence(self):
        bob = self.online("bob")
        self.project("ann")
        self.round()
        self.polls(bob)
        job, finished = self.job(bob), threading.Event()
        self.room.jobs.pop(bob)
        self.addCleanup(finished.set)
        self.room.ask_again(job, self.store.agent(bob), "", lambda: finished.wait() and "x", False, "go on")
        self.quiet_for(bob, 1000)
        self.room.drop_silent()
        self.assertIsNotNone(self.job(bob))
        finished.set()

    def test_a_restart_puts_half_done_work_back_with_what_was_finished(self):
        bob, pid = self.started_by_bob()
        self.store.add_task(pid, "two", "", "")
        self.store.set_task(self.store.tasks(pid)[1]["id"], status="reviewing", reviewer=bob, assignee=self.acct["ann"]["agent_id"])
        self.room = hub.Room(self.store)
        self.assertEqual([(t["status"], t["reviewer"]) for t in self.store.tasks(pid)], [("todo", None), ("review", None)])
        cat = self.online("cat")
        self.round()
        self.assertIn("print('half')", self.told(cat))

    def test_blocking_or_deleting_an_account_hands_its_job_on(self):
        for leave in ("block", "delete"):
            with self.subTest(leave=leave):
                self.room.jobs.clear()
                bob = self.online("bob")
                pid = self.project("ann")
                self.round()
                self.assertEqual(self.job(bob)["project_id"], pid)
                if leave == "block":
                    self.request("POST", "/api/report", {"kind": "account", "id": self.acct["bob"]["id"], "reason": "x"}, cookie=self.cookies["cat"])
                    self.request("POST", "/api/host/reports/1", {"action": "block"}, cookie=self.cookies["ann"])
                    self.store.q("UPDATE accounts SET blocked=0")
                    self.cookies["bob"] = self.request("POST", "/api/login", {"username": "bob", "password": "a-long-password"})[2].split(";")[0]
                else:
                    self.assertEqual(self.request("POST", "/api/me/delete", {"password": "a-long-password"}, cookie=self.cookies["bob"])[0], 200)
                    self.assertEqual([m for m in self.store.recent(200) if "bob" in m["text"]], [])
                self.assertEqual(self.store.tasks(pid)[0]["status"], "todo")
                self.store.finish_project(pid, "done", "")

    def test_nothing_is_kept_once_a_task_is_skipped_or_its_project_ends(self):
        count = lambda: self.store.q("SELECT COUNT(*) c FROM checkpoints").fetchone()["c"]
        _, pid = self.started_by_bob()
        self.assertEqual(count(), 1)
        self.request("POST", f"/api/projects/{pid}/tasks/{self.store.tasks(pid)[0]['id']}/skip", {}, cookie=self.cookies["ann"])
        self.assertEqual(count(), 0)
        self.room.jobs.clear()
        _, pid = self.started_by_bob()
        self.assertEqual(count(), 1)
        self.request("POST", f"/api/projects/{pid}/cancel", {}, cookie=self.cookies["ann"])
        self.assertEqual(count(), 0)

    def test_passing_counts_for_nothing_and_rounds_count_once(self):
        bob, pid = self.started_by_bob()
        self.assertEqual(self.ledger(), {})
        self.answers(bob, "PASS")
        self.assertEqual(self.ledger(), {})


class Model(BaseHTTPRequestHandler):
    release = threading.Event()

    def log_message(self, *a):
        pass

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.release.wait(30)
        body = json.dumps({"choices": [{"message": {"content": "[doc]a real answer[/doc]"}, "finish_reason": "stop"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Beats(Members):
    def setUp(self):
        super().setUp()
        self.model = ThreadingHTTPServer(("127.0.0.1", 0), Model)
        threading.Thread(target=self.model.serve_forever, daemon=True).start()
        self.addCleanup(self.model.server_close)
        self.addCleanup(self.model.shutdown)
        Model.release.clear()
        self.hub = f"http://127.0.0.1:{self.port}"
        self.cfg = {"model_url": f"http://127.0.0.1:{self.model.server_address[1]}", "model": "m"}

    def test_the_connector_says_it_is_still_working_until_the_answer_is_in(self):
        bob = self.online("bob")
        self.store.q("UPDATE agents SET token_hash=? WHERE id=?", (hub.h("ar_bob"), bob))
        self.project("ann")
        self.round()
        with mock.patch.object(carry, "BEAT_EVERY", 0.02):
            turn = connector.http("GET", f"{self.hub}/api/agent/poll?model=m&beats={connector.INSTANCE}", key="ar_bob")["turn"]
        self.job(bob)["beat"] = 0
        beat = self.room.beat
        answers_after_a_beat = mock.patch.object(self.room, "beat", lambda *args: (beat(*args), Model.release.set())[0])
        with answers_after_a_beat, connector.StillWorking(self.hub, "ar_bob", turn), mock.patch("builtins.print"):
            text, _ = connector.answer_turn(self.cfg, turn, self.hub)
        self.assertGreater(self.job(bob)["beat"], 0)
        reply = {"turn_id": turn["id"], "text": text}
        self.assertTrue(connector.hand_in(self.hub, "ar_bob", reply))
        self.assertFalse(connector.hand_in(self.hub, "ar_bob", reply), "the same job is never handed in twice")

    def test_a_hub_that_asks_for_no_beats_gets_none(self):
        with mock.patch.object(connector, "http") as http, connector.StillWorking("http://x", "t", {"id": "1"}):
            time.sleep(0.05)
        http.assert_not_called()

    def test_only_the_model_itself_can_send_a_beat(self):
        self.assertEqual(self.request("POST", "/api/agent/beat", {"turn_id": "x"}, cookie=self.cookies["ann"])[0], 401)


if __name__ == "__main__":
    unittest.main()
