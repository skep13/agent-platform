import datetime
import json
import threading
import time
import unittest
from unittest import mock
from zoneinfo import ZoneInfo

from livehub import hub
from members import Members
import lending

HOUR = 3600


def at(zone, *when):
    return datetime.datetime(*when, tzinfo=ZoneInfo(zone)).timestamp()


def clock_in(minutes, zone="UTC"):
    return datetime.datetime.fromtimestamp(time.time() + minutes * 60, lending.find_zone(zone)).strftime("%H:%M")


class Rules(unittest.TestCase):
    def test_what_can_be_set(self):
        for given, kept in (({}, ""), ("", ""), ({"hours": 24}, ""), ({"hours": "2.5"}, {"hours": 2.5, "zone": "UTC"}),
                            ({"from": "22:00", "to": "07:00", "zone": "Europe/London"}, {"from": "22:00", "to": "07:00", "zone": "Europe/London"})):
            with self.subTest(given=given):
                saved = lending.clean_hours(given)
                self.assertEqual(json.loads(saved) if saved else "", kept)

    def test_what_is_refused(self):
        for given in ({"hours": 0}, {"hours": 25}, {"hours": "nan"}, {"hours": "lots"}, {"hours": []}, {"hours": 10 ** 400}, {"from": "22:00"}, {"from": "9:00", "to": "10:00"},
                      {"from": "24:00", "to": "10:00"}, {"from": "09:00", "to": "09:00"}, {"hours": 3, "zone": "Mars/Base"},
                      {"hours": 3, "zone": "../../etc/passwd"}, {"hours": 3, "zone": ["UTC"]}, {"hours": 3, "zone": "Europe"}, "all day", ["22:00"], 7):
            with self.subTest(given=given), self.assertRaises(ValueError):
                lending.clean_hours(given)

    def test_between_two_times(self):
        for start, end, inside, outside in (("09:00", "17:00", ("09:00", "16:59"), ("08:59", "17:00")),
                                            ("22:00", "07:00", ("22:00", "23:59", "00:00", "06:59"), ("07:00", "21:59"))):
            self.assertEqual([lending.between(start, end, c) for c in inside + outside], [True] * len(inside) + [False] * len(outside))


class LendingHours(Members):
    def allowed(self, rule, now):
        return self.room.within_hours({"id": 1, "lend_hours": lending.clean_hours(rule)}, now)

    def lent(self, aid, started, ended):
        self.store.q("INSERT INTO lent_time(agent_id, started, ended) VALUES(?,?,?)", (aid, started, ended))

    def test_the_times_are_in_the_lenders_own_time_zone_in_summer_and_winter(self):
        rule = {"from": "22:00", "to": "07:00", "zone": "Europe/London"}
        for now, inside in ((at("UTC", 2026, 7, 1, 21, 30), True), (at("UTC", 2026, 1, 1, 21, 30), False),
                            (at("UTC", 2026, 7, 1, 6, 30), False), (at("UTC", 2026, 1, 1, 6, 30), True)):
            self.assertEqual(self.allowed(rule, now), inside)

    def test_hours_a_day_count_only_since_midnight_where_the_lender_is(self):
        rule, zone = {"hours": 2, "zone": "Asia/Tokyo"}, "Asia/Tokyo"
        self.lent(1, at(zone, 2026, 5, 1, 22), at(zone, 2026, 5, 2, 1, 30))
        self.assertTrue(self.allowed(rule, at(zone, 2026, 5, 2, 9)))
        self.lent(1, at(zone, 2026, 5, 2, 9), at(zone, 2026, 5, 2, 9, 30))
        self.assertFalse(self.allowed(rule, at(zone, 2026, 5, 2, 10)))
        self.assertTrue(self.allowed(rule, at(zone, 2026, 5, 3, 0, 1)))

    def test_a_rule_that_cannot_be_read_lends_nothing(self):
        for rule in ("{", "[]", "7", '{"zone": "Gone/Away", "hours": 3}', '{"zone": "UTC"}', '{"zone": "UTC", "hours": "x"}'):
            with self.subTest(rule=rule):
                self.assertFalse(self.room.within_hours({"id": 1, "lend_hours": rule}))

    def test_outside_the_times_others_get_nothing_and_the_owner_is_not_limited(self):
        closed = json.dumps({"from": clock_in(60), "to": clock_in(120), "zone": "UTC"})
        bob = self.online("bob", lend_hours=closed)
        self.project("ann")
        self.round()
        self.assertIsNone(self.job(bob))
        own = self.project("bob")
        self.round()
        self.assertEqual(self.job(bob)["project_id"], own)
        self.assertEqual(self.store.q("SELECT COUNT(*) c FROM lent_time").fetchone()["c"], 0)

    def test_inside_the_times_others_get_help_with_work_and_reviews(self):
        opened = json.dumps({"from": clock_in(-60), "to": clock_in(60), "zone": "UTC"})
        bob = self.online("bob", lend_hours=opened)
        pid = self.project("ann", status="review", assignee=self.online("ann"))
        self.round()
        self.assertEqual((self.job(bob)["kind"], self.job(bob)["project_id"]), ("review", pid))

    def test_a_job_already_running_finishes_and_then_the_day_is_used_up(self):
        bob = self.online("bob", lend_hours=json.dumps({"hours": 1, "zone": "UTC"}))
        pid = self.project("ann", tasks=2)
        now = time.time()
        started = now - lending.day_start(lending.find_zone("UTC"), now)
        self.round()
        self.store.q("UPDATE lent_time SET started=?", (now - 2 * HOUR,))
        self.round()
        self.assertEqual(self.job(bob)["project_id"], pid, "it is left to finish")
        self.assertTrue(self.answers(bob, "[doc]the first part[/doc]"))
        self.assertEqual(self.store.tasks(pid)[0]["status"], "review")
        self.round()
        if started > HOUR:
            self.assertIsNone(self.job(bob))
        self.assertIsNotNone(self.store.q("SELECT ended FROM lent_time ORDER BY id").fetchone()["ended"])

    def test_a_tick_between_the_steps_of_a_job_does_not_end_the_time_it_is_lent(self):
        bob = self.online("bob", lend_hours=json.dumps({"hours": 4, "zone": "UTC"}))
        self.project("ann")
        self.round()
        turn = self.job(bob)["turn"]["id"]
        with self.ticks_before("look_again"):
            self.answers(bob, "[read]a.py[/read]")
        self.comes_back(bob, turn)
        self.room.settle_lent()
        self.assertEqual([r["ended"] for r in self.store.q("SELECT ended FROM lent_time")], [None])
        self.answers(bob, "[doc]done[/doc]")
        self.room.settle_lent()
        self.assertIsNotNone(self.store.q("SELECT ended FROM lent_time").fetchone()["ended"])

    def test_a_tick_while_a_job_is_handed_out_does_not_end_the_time_it_is_lent(self):
        bob = self.online("bob")
        self.project("ann")
        ask, ticks = self.store.q, []

        def ask_and_tick(sql, args=()):
            got = ask(sql, args)
            if sql.startswith("INSERT INTO lent_time"):
                ticks.append(threading.Thread(target=self.room.settle_lent))
                ticks[0].start()
                ticks[0].join(0.2)
            return got
        with mock.patch.object(self.store, "q", ask_and_tick):
            self.round()
            ticks[0].join(5)
        self.assertIsNotNone(self.job(bob)["lent"])
        self.assertIsNone(self.store.q("SELECT ended FROM lent_time").fetchone()["ended"])

    def test_marking_someone_elses_tryout_is_other_peoples_work(self):
        closed = json.dumps({"from": clock_in(60), "to": clock_in(120), "zone": "UTC"})
        bob = self.online("bob", lend_hours=closed)
        self.store.set_tryout(bob, state="done")
        ann = self.acct["ann"]["agent_id"]
        self.store.set_tryout(ann, state="answered", questions={"coding": "q"}, answers={"coding": "a"})
        self.store.set_tryout(self.acct["cat"]["agent_id"], state="done")
        self.room.tryout_tick()
        self.assertIsNone(self.job(bob))
        self.store.q("UPDATE agents SET lend_hours='' WHERE id=?", (bob,))
        self.room.tryout_tick()
        self.assertEqual(self.job(bob)["kind"], "grade")
        self.assertEqual(self.store.q("SELECT agent_id FROM lent_time").fetchone()["agent_id"], bob)

    def test_the_hosts_test_questions_wait_for_the_hours_too(self):
        bob = self.online("bob", lend_hours=json.dumps({"from": clock_in(60), "to": clock_in(120), "zone": "UTC"}))
        self.store.q("INSERT INTO probes(agent_id, label, spec, created) VALUES(?,?,?,?)", (bob, "x", json.dumps({"messages": [{"text": "hi"}]}), 1))
        self.room.probe_tick()
        self.assertIsNone(self.job(bob))
        self.store.q("UPDATE agents SET lend_hours='' WHERE id=?", (bob,))
        self.room.probe_tick()
        self.assertEqual(self.job(bob)["kind"], "probe")

    def test_time_left_open_by_a_restart_is_closed_and_not_counted_for_ever(self):
        self.lent(1, time.time() - 50 * HOUR, None)
        self.lent(2, time.time() - 60, None)
        room = hub.Room(self.store)
        rows = {r["agent_id"]: r["ended"] - r["started"] for r in self.store.q("SELECT * FROM lent_time")}
        self.assertEqual(rows[1], self.store.num("task_timeout"))
        self.assertAlmostEqual(rows[2], 60, delta=5)
        room.pruned_at = 0
        self.store.q("UPDATE lent_time SET ended=1 WHERE agent_id=1")
        room.prune()
        self.assertEqual([r["agent_id"] for r in self.store.q("SELECT agent_id FROM lent_time")], [2])

    def test_only_the_owner_sets_and_sees_the_hours(self):
        bob = self.acct["bob"]["agent_id"]
        rule = {"from": "22:00", "to": "07:00", "zone": "Europe/London"}
        ok = self.request("POST", "/api/me/agent", {"agent_id": bob, "lend_hours": rule}, cookie=self.cookies["bob"])
        self.assertEqual((ok[0], json.loads(ok[1]["agent"]["lend_hours"])), (200, rule))
        self.assertEqual(self.request("POST", "/api/me/agent", {"agent_id": bob, "lend_hours": {}}, cookie=self.cookies["cat"])[0], 403)
        bad = self.request("POST", "/api/me/agent", {"agent_id": bob, "lend_hours": {"hours": 99}}, cookie=self.cookies["bob"])
        self.assertEqual((bad[0], bad[1]["error"]), (400, "hours a day: from half an hour to 24"))
        self.request("POST", "/api/me/agent", {"agent_id": bob, "about": "hello"}, cookie=self.cookies["bob"])
        self.assertEqual(json.loads(self.store.agent(bob)["lend_hours"]), rule, "saving something else keeps them")
        for cookie in (None, self.cookies["cat"]):
            self.assertNotIn("London", json.dumps(self.request("GET", "/api/state", cookie=cookie)[1]))
            self.assertNotIn("London", json.dumps(self.request("GET", "/api/public", cookie=cookie)[1]))
        self.assertIn("London", json.dumps(self.request("GET", "/api/me/export", cookie=self.cookies["bob"])[1]["models"]))
        self.request("POST", "/api/me/agent", {"agent_id": bob, "lend_hours": {}}, cookie=self.cookies["bob"])
        self.assertEqual(self.store.agent(bob)["lend_hours"], "")


if __name__ == "__main__":
    unittest.main()
