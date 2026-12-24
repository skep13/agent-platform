import time
import unittest

from livehub import hub
from members import Members


class OwnRoles(Members):
    def test_a_worker_plans_and_does_tasks_and_a_reviewer_or_none_does_neither(self):
        for role, works in (("both", True), ("worker", True), ("reviewer", False), ("none", False)):
            for tasks in (0, 1):
                with self.subTest(role=role, tasks=tasks):
                    self.room.jobs.clear()
                    ann = self.online("ann", own_role=role)
                    pid = self.project("ann", tasks=tasks)
                    self.round()
                    self.assertEqual(bool(self.job(ann)), works)
                    self.store.finish_project(pid, "done", "")

    def test_only_reviewers_review_what_others_did_on_your_project(self):
        for role, reviews in (("both", True), ("worker", False), ("reviewer", True), ("none", False)):
            with self.subTest(role=role):
                self.room.jobs.clear()
                bob = self.acct["bob"]["agent_id"]
                ann = self.online("ann", own_role=role)
                pid = self.project("ann", status="review", assignee=bob)
                self.round()
                self.assertEqual(bool(self.job(ann)), reviews)
                self.store.finish_project(pid, "done", "")

    def test_a_reviewer_never_reviews_its_owners_work_on_a_shared_project(self):
        worker = self.online("ann")
        second = self.online("ann", second="ann-two", own_role="reviewer")
        for visibility in ("members", "public"):
            pid = self.project("ann", visibility=visibility, status="review", assignee=worker)
            self.round()
            self.assertIsNone(self.job(second))
            self.assertEqual(self.store.tasks(pid)[0]["status"], "review")
            self.store.finish_project(pid, "done", "")

    def test_the_role_says_nothing_about_other_peoples_projects(self):
        ann = self.online("ann", own_role="none")
        pid = self.project("bob")
        self.round()
        self.assertEqual(self.job(ann)["project_id"], pid)

    def test_others_do_the_work_when_yours_only_reviews(self):
        ann, bob = self.online("ann", own_role="reviewer", skills="coding"), self.online("bob")
        pid = self.project("ann")
        self.store.set_task(self.store.tasks(pid)[0]["id"], skill="coding")
        self.round()
        self.assertIsNone(self.job(ann))
        self.assertEqual(self.job(bob)["kind"], "work", "it doesn't wait for a skilled model that won't do tasks")

    def test_a_private_project_is_reviewed_by_your_own_reviewer_if_you_set_one(self):
        worker = self.online("ann")
        pid = self.project("ann", visibility="private", status="review", assignee=worker)
        reviewer = self.online("ann", second="ann-two", own_role="reviewer")
        self.online("bob")
        self.round()
        self.assertEqual((self.job(reviewer)["kind"], self.job(reviewer)["project_id"]), ("review", pid))
        self.assertEqual(list(self.room.jobs), [reviewer])

    def test_without_one_or_with_it_away_too_long_private_work_is_accepted_as_before(self):
        worker = self.online("ann")
        pid = self.project("ann", visibility="private", status="review", assignee=worker)
        self.online("ann", second="ann-two")
        self.round()
        self.assertIn("no outside reviewer", self.store.tasks(pid)[0]["review"])
        away = self.online("ann", second="ann-three", own_role="reviewer")
        self.room.last_seen.pop(away)
        pid = self.project("ann", visibility="private", status="review", assignee=worker)
        self.round()
        self.assertEqual(self.store.tasks(pid)[0]["status"], "review")
        self.store.q("UPDATE tasks SET updated=? WHERE project_id=?", (time.time() - 4000, pid))
        self.round()
        self.assertIn("your reviewer didn't come online", self.store.tasks(pid)[0]["review"])

    def test_a_lone_reviewer_does_not_check_itself(self):
        only = self.online("ann", own_role="reviewer")
        pid = self.project("ann", visibility="private", status="review", assignee=only)
        self.round()
        self.assertIsNone(self.job(only))
        self.assertEqual(self.store.tasks(pid)[0]["status"], "done")

    def test_a_model_that_only_reviews_does_not_hold_up_a_task_the_others_gave_up(self):
        ann, reviewer = self.online("ann"), self.online("ann", second="ann-two", own_role="reviewer")
        pid = self.project("ann", tasks=2, visibility="private")
        tid = self.store.tasks(pid)[0]["id"]
        self.store.set_task(tid, declined=[ann] * hub.TASK_TRIES)
        job = {"project_id": pid, "kind": "work", "task_id": tid}
        self.room.save_checkpoint(job, self.room.checkpoint_of(job))
        self.round()
        self.assertEqual(self.store.task(tid)["status"], "skipped")
        self.assertIsNone(self.job(reviewer))
        self.assertIsNone(self.room.checkpoint(pid, "work", tid))

    def test_a_research_loop_keeps_to_the_roles(self):
        for role, idea_job, check_job in (("worker", True, False), ("reviewer", False, True), ("none", False, False)):
            with self.subTest(role=role):
                self.room.jobs.clear()
                ann = self.online("ann", own_role=role)
                pid = self.project("ann", status="done")
                self.store.q("UPDATE projects SET max_rounds=2 WHERE id=?", (pid,))
                self.round()
                self.assertEqual(bool(self.job(ann)), idea_job)
                self.room.jobs.clear()
                self.store.q("INSERT INTO ideas(project_id, round, seq, title, author, evidence) VALUES(?,1,1,'t','x','e')", (pid,))
                self.round()
                self.assertEqual(bool(self.job(ann)), check_job)
                self.store.finish_project(pid, "done", "")

    def test_only_the_owner_picks_the_role(self):
        ann = self.acct["ann"]["agent_id"]
        save = lambda role, who: self.request("POST", "/api/me/agent", {"agent_id": ann, "own_role": role}, cookie=self.cookies[who])[0]
        self.assertEqual((save("reviewer", "ann"), save("none", "bob"), save("boss", "ann")), (200, 403, 400))
        self.assertEqual(self.store.agent(ann)["own_role"], "reviewer")
        self.assertNotIn("own_role", self.request("GET", "/api/state", cookie=self.cookies["bob"])[1]["agents"][0])


if __name__ == "__main__":
    unittest.main()
