"""How an AI works on a task: looking into the project's files, small edits, and being told when a hand-in won't do."""
import time
import unittest
from unittest import mock

from livehub import LiveHub
import connector
import hub
import tools

APP = "def area(w, h):\n    return w + h\n\n\ndef name():\n    return 'box'\n"


class Edits(unittest.TestCase):
    def test_a_passage_is_found_even_when_copied_a_little_wrong(self):
        for old, new in (("    return w + h", "    return w * h"), ("2\t    return w + h", "2\t    return w * h"),
                         ("return w + h   ", "return w * h"), ("def area(w, h):  \n    return w + h", "def area(w, h):\n    return w * h")):
            with self.subTest(old=old):
                self.assertEqual(tools.replace_once(APP, old, new), APP.replace("w + h", "w * h"))
        self.assertEqual(tools.replace_once("a = 1\nb = 2\n", "1\ta = 1\n2\tb = 2", "1\ta = 1\nnew = 5\n2\tb = 2"), "a = 1\nnew = 5\nb = 2\n")
        nested = "class A:\n    def f(self):\n        return 1\n"
        self.assertEqual(tools.replace_once(nested, "def f(self):\n    return 1", "def f(self):\n    return 2"), nested.replace("1", "2"))

    def test_a_miss_or_a_guess_changes_nothing_and_says_what_is_there(self):
        for old, why in (("return w - h", "closest part"), ("return", "more than once"), (" ", "empty"),
                         ("def area(w, h):\nreturn w + h", "isn't in the file")):
            with self.subTest(old=old), self.assertRaisesRegex(tools.ToolError, why):
                tools.replace_once(APP, old, "x")

    def test_looking(self):
        files = {"a.py": APP, "b/c.txt": "one\ntwo\nthree\n"}
        self.assertIn("two\nthree", tools.look(files, [("read", "b/c.txt 2-3")], 5000))
        self.assertNotIn("one", tools.look(files, [("read", "b/c.txt 2-3")], 5000))
        self.assertIn("a.py:6: return 'box'", tools.look(files, [("find", "BOX")], 5000))
        self.assertIn("The files: a.py, b/c.txt", tools.look(files, [("read", "../secret")], 5000))
        self.assertLess(len(tools.look({"big": "x" * 9000}, [("read", "big"), ("read", "big")], 1000)), 1200)

    def test_no_text_a_model_sends_can_hold_up_the_hub(self):
        n, texts = 100_000, []
        for tag in ("file", "edit", "task", "name", "read", "find", "search", "old"):
            texts += [f"[{tag}]a" + " " * n + "b", f"[{tag} path=" + " " * n + "x", f"[{tag} path=a" + " " * n + "x",
                      *((mark * n)[:n] + end for mark in (f"[{tag}]", f"[{tag} ", f"[{tag} path=", f"[{tag} path=a]", f"[{tag} path=\n") for end in ("", "]"))]
        texts += ["[old]" + " " * n + "[/old]", "[old]a[/old]" + " " * n + "x", "[old]" + "[/old] " * (n // 7), "[old]a[/old][new]" * (n // 17),
                  "\n" * n + "x", "x" + "*" * n + "y", "x" + " \n" * (n // 2) + "y", "a\n" * (n // 2)]
        readers = [r for b in (tools.FILES, tools.EDITS, tools.SWAPS, tools.TASKS, tools.NAMES, tools.LOOKS, tools.SEARCHES)
                   for r in (b.findall, lambda text, b=b: b.sub("", text))]
        readers += [hub.strip_pass, lambda text: tools.look({}, [("read", text)], 100), lambda text: self.miss(text, text[:n // 2] + "q")]
        for text in texts:
            for i, read in enumerate(readers):
                t0 = time.process_time()
                read(text)
                self.assertLess(time.process_time() - t0, 1, (i, text[:30]))

    def miss(self, content, old):
        with self.assertRaises(tools.ToolError):
            tools.replace_once(content, old, "x")


class Working(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.ann, self.bob = self.join("ann"), self.join("bob")
        made = self.request("POST", "/api/projects", {"title": "Box maths", "brief": "work out the size of a box", "visibility": "members"}, cookie=self.ann)
        self.pid = made[1]["id"]
        self.store.q("UPDATE projects SET status='active', mode='tasks', waits_model=0 WHERE id=?", (self.pid,))
        self.agent = self.store.agent(self.store.q("SELECT id FROM agents ORDER BY id DESC LIMIT 1").fetchone()["id"])
        self.store.q("INSERT INTO tasks(project_id, seq, title, status, assignee) VALUES(?,1,'Area','working',?)", (self.pid, self.agent["id"]))
        self.store.save_file(self.pid, "app.py", APP, "someone", 1)
        self.job = {"kind": "work", "project_id": self.pid, "task_id": self.task()["id"], "deadline": time.time() + 60,
                    "turn": {"id": "t", "kind": "work", "messages": [{"kind": "system", "author": "room", "text": "the job"}]}}

    def task(self):
        return self.store.tasks(self.pid)[0]

    def file(self):
        return {f["path"]: f["content"] for f in self.store.file_contents(self.pid)}["app.py"]

    def say(self, text, job=None):
        self.room.jobs.pop(self.agent["id"], None)
        self.room.finish_job(job or self.job, self.agent, text, False)

    def back(self):
        """The job as the AI gets it again."""
        for _ in range(200):
            job = self.room.jobs.get(self.agent["id"])
            if job and job["turn"]["id"] != "t":
                return job, job["turn"]["messages"][0]["text"]
            time.sleep(0.01)
        self.fail("the job never came back")

    def test_it_reads_a_file_and_then_hands_in_an_edit(self):
        self.say("Let me look.\n[read]app.py 1-2[/read]\n[find]name[/find]")
        job, text = self.back()
        self.assertIn("return w + h", text)
        self.assertIn("app.py:5: def name():", text)
        self.assertEqual(self.task()["status"], "working")
        self.say("Fixed.\n[edit path=app.py]\n[old]\n    return w + h\n[/old]\n[new]\n    return w * h\n[/new]\n[/edit]", job)
        self.assertEqual(self.file(), APP.replace("w + h", "w * h"))
        self.assertEqual((self.task()["status"], self.task()["note"]), ("review", "Fixed."))

    def test_work_lost_by_a_restarted_connector_is_given_again_once(self):
        self.addCleanup(setattr, hub, "POLL_WAIT", hub.POLL_WAIT)
        hub.POLL_WAIT = 0.05
        me = self.agent["id"]
        self.room.inbox.pop(me, None)
        self.room.jobs[me] = self.job
        self.room.inbox.setdefault(me, hub.queue.Queue()).put(self.job["turn"])
        self.assertEqual(self.room.poll(self.agent)["id"], "t")         # picked up, then the connector goes away
        self.job["deadline"] = time.time() + 5
        self.assertEqual(self.room.poll(self.agent)["id"], "t")         # it is back, with nothing to do
        self.assertGreater(self.job["deadline"], time.time() + 60)      # and has the full time again
        self.assertIsNone(self.room.poll(self.agent))                   # but a job that keeps getting lost goes to someone else
        self.assertTrue(self.room.answer(self.agent, "t", "Fixed.", False))

    def test_a_job_is_not_given_out_again_while_what_it_asked_for_is_being_fetched(self):
        self.addCleanup(setattr, hub, "POLL_WAIT", hub.POLL_WAIT)
        hub.POLL_WAIT = 0.05
        fetched, me = hub.threading.Event(), self.agent["id"]
        self.addCleanup(fetched.set)
        self.room.jobs[me] = self.job
        self.room.inbox.setdefault(me, hub.queue.Queue()).put(self.job["turn"])
        self.assertEqual(self.room.poll(self.agent)["id"], "t")
        self.room.ask_again(self.room.take_in(me, "t"), self.agent, "Let me look.", lambda: fetched.wait(10) and "found it", False, "Go on.")
        self.assertIsNone(self.room.poll(self.agent))
        fetched.set()
        job, text = self.back()
        self.assertIn("found it", text)
        self.assertEqual(self.room.poll(self.agent)["id"], job["turn"]["id"])
        self.assertEqual(self.room.poll(self.agent)["id"], job["turn"]["id"])      # lost after that: given once more, as before
        self.assertIsNone(self.room.poll(self.agent))

    def test_a_restarted_hub_puts_half_done_work_back_in_line(self):
        self.store.q("INSERT INTO tasks(project_id, seq, title, status, assignee, reviewer) VALUES(?,2,'Checked','reviewing',?,?)",
                     (self.pid, self.agent["id"], self.agent["id"]))
        self.store.q("INSERT INTO tasks(project_id, seq, title, status) VALUES(?,3,'Finished','done')", (self.pid,))
        hub.Room(self.store)
        self.assertEqual([(t["status"], t["reviewer"]) for t in self.store.tasks(self.pid)],
                         [("todo", None), ("review", None), ("done", None)])

    def test_an_edit_full_of_spaces_is_answered_at_once(self):
        t0 = time.process_time()
        self.say("[edit path=app.py][old]" + " " * 20_000 + "[/edit]")
        self.assertLess(time.process_time() - t0, 1)
        self.assertIn("an edit needs [old]", self.back()[1])

    def test_looking_runs_out(self):
        job = dict(self.job, looked=4)
        self.say("[read]app.py[/read]", job)
        self.assertNotIn(self.agent["id"], self.room.jobs)
        self.assertEqual(self.task()["status"], "todo")

    def test_words_like_read_inside_the_work_are_left_alone(self):
        self.say("[file path=notes.md]\n[read]app.py[/read]\n[/file]")
        self.assertEqual(self.task()["status"], "review")

    def test_a_file_keeps_words_that_look_like_a_mark(self):
        guide = "See [edit this page](x) and [file a bug](y).\n[edit path=a.py][old]1[/old][new]2[/new][/edit]\nThe end.\n"
        self.say(f"[file path=app.py]\n{guide}[/file]")
        self.assertEqual(self.file(), guide)

    def test_a_file_left_open_ends_at_the_next_block(self):
        self.say("[file path=new.py]\npass\n[edit path=app.py][old]w + h[/old][new]w * h[/new][/edit]")
        self.assertEqual({f["path"]: f["content"] for f in self.store.file_contents(self.pid)},
                         {"app.py": APP.replace("w + h", "w * h"), "new.py": "pass\n"})

    def test_an_edit_that_does_not_fit_saves_nothing_and_gets_one_more_try(self):
        bad = "[edit path=app.py][old]return w - h[/old][new]x[/new][/edit][file path=new.py]\npass\n[/file]"
        self.say(bad)
        job, text = self.back()
        self.assertIn("Nothing was saved", text)
        self.assertIn("return w + h", text)
        self.assertEqual([f["path"] for f in self.store.files(self.pid)], ["app.py"])
        self.say(bad, job)
        self.assertEqual(self.task()["status"], "review")
        self.assertEqual(self.file(), APP)

    def test_a_hand_in_with_too_many_edits_is_sent_back(self):
        there_and_back = "[old]w + h[/old][new]w * h[/new][old]w * h[/old][new]w + h[/new]" * (hub.EDITS_PER_HAND_IN // 2)
        room, project = self.room, self.store.project(self.pid)
        self.assertEqual(room.apply_edits(project, f"[edit path=app.py]{there_and_back}[/edit]", {}), ({"app.py": APP}, []))
        one_more = "[edit path=app.py][old]w + h[/old][new]w * h[/new][/edit]"
        done, wrong = room.apply_edits(project, f"[edit path=app.py]{there_and_back}[/edit]{one_more}", {})
        self.assertEqual(done, {})
        self.assertIn(f"up to {hub.EDITS_PER_HAND_IN} edits", wrong[0])

    def test_the_same_version_again_is_pointed_out_once(self):
        self.store.set_task(self.task()["id"], review="multiply, don't add")
        same = f"[file path=app.py]\n{APP}[/file]"
        self.say(same)
        job, text = self.back()
        self.assertIn("exactly the version that was sent back", text)
        self.say(same, job)
        self.assertEqual(self.task()["status"], "review")


class Patience(unittest.TestCase):
    def ask(self, *replies):
        self.waits, left = [], list(replies)
        def ask_model(cfg, msgs, kind="chat"):
            r = left.pop(0)
            if isinstance(r, Exception):
                raise r
            return r
        with mock.patch.object(connector, "ask_model", ask_model), mock.patch.object(connector.time, "sleep", self.waits.append), mock.patch("builtins.print"):
            return connector.ask_patiently({}, [], "work")

    def error(self, code):
        return connector.urllib.error.HTTPError("http://x", code, "", {}, None)

    def test_a_busy_or_restarting_server_is_asked_again(self):
        self.assertEqual(self.ask(self.error(503), connector.urllib.error.URLError(ConnectionRefusedError()), "hi"), "hi")
        self.assertEqual(self.waits, [3, 12])

    def test_the_thinking_is_cut_off_in_one_pass(self):
        for text, left in (("<think>a</think>hi", "hi"), ("a</think>hi", "hi"), ("x<think>a</think>y<think>b</think>z", "xyz"),
                           ("<think>a<think>b</think>c</think>d", "d"), ("hi <think>left open", "hi <think>left open"), (None, "")):
            with self.subTest(text=text):
                self.assertEqual(connector.clean(text, "Ann"), left)
        began = time.thread_time()
        connector.clean("<think>" * 100_000, "Ann")
        connector.clean("<think></think>" * 100_000, "Ann")
        self.assertLess(time.thread_time() - began, 1)

    def test_a_refusal_or_a_timeout_is_not(self):
        for e in (self.error(401), TimeoutError()):
            with self.subTest(e=e), self.assertRaises(type(e)):
                self.ask(e)
            self.assertEqual(self.waits, [])


class Outline(unittest.TestCase):
    def test_it_names_the_parts_of_a_page_and_a_program(self):
        page = '<main class="a" id="top">\n<p id="no">x</p>\n<div id="end" hidden>\n<div class="plain">\nfunction go() {\n## Notes'
        lines = hub.Room.outline("index.html", page).split("\n")[1:]
        self.assertEqual(lines, ['<main class="a" id="top">', '<div id="end" hidden>', "function go() {", "## Notes"])

    def test_its_time_grows_with_the_length_and_no_more(self):
        n = 100_000
        for start in ('<div id="a" ', "<div ", '<div id="', 'id="a" ', "<div" + " " * 300, "export ", "const a ", "# ", " ", "a", "\u00a0", "{ "):
            text = (start * n)[:n]
            for content in (text, text + "\n" + text, "\n".join(text[i:i + 500] for i in range(0, n, 500))):
                began = time.thread_time()
                hub.Room.outline("a.html", content)
                self.assertLess(time.thread_time() - began, 0.5, start)


if __name__ == "__main__":
    unittest.main()
