import secrets
import time

import tools

KIND = "lead"
READING, SENT_BACK, REVIEWED, SKIPPED = "reading", "notes", "done", "skipped"
TRIES = 2
MOST_NOTE_CHARS = 2000

GUIDE = (
    "You are {name}, the lead on a group project. Every task has been done and checked on its own; you read the "
    "whole. Check that the parts fit together, that nothing in the brief is missing, and that the result is right. "
    "If it is good enough, start your reply with [approve] and say in a few sentences what was made. If something "
    "must change, start with [changes] and write one note for each task that has to be done again, like this:\n"
    "[note task=2]what must change, short and specific[/note]\n"
    "This is the only time tasks can be sent back, so name everything that matters and nothing that doesn't. "
    "Don't do the work yourself."
)


def migrate(db):
    cols = {r[1] for r in db.execute("PRAGMA table_info(projects)")}
    for name, kind in (("lead_state", "TEXT NOT NULL DEFAULT ''"), ("lead_by", "INTEGER"), ("lead_note", "TEXT NOT NULL DEFAULT ''")):
        if name not in cols:
            db.execute(f"ALTER TABLE projects ADD COLUMN {name} {kind}")


class RoomLead:

    def lead_start(self):
        self.lead_tries = {}
        self.set_lead_where("lead_state=?", (READING,), lead_state="")

    def set_lead_where(self, where, given, **columns):
        self.s.q(f"UPDATE projects SET {', '.join(f'{c}=?' for c in columns)} WHERE {where}", (*columns.values(), *given))

    def set_lead(self, project_id, **columns):
        self.set_lead_where("id=?", (project_id,), **columns)

    def by_another_owner(self, a, task):
        return all(a["id"] != w["id"] if w["owner_id"] is None or a["owner_id"] is None else a["owner_id"] != w["owner_id"]
                   for w in self.writers_of(task))

    def may_send_back(self, a, p, task):
        if task["status"] != "done":
            return False
        return p.get("visibility") == "private" or self.by_another_owner(a, task)

    def pick_lead(self, p, tasks, agents):
        def fitness(a):
            own = p.get("owner_id") is not None and a["owner_id"] == p["owner_id"]
            return (sum(self.may_send_back(a, p, t) for t in tasks), sum(a["id"] != t["assignee"] for t in tasks), own,
                    "review" in a["skills"], (a.get("scores") or {}).get("review", 0), -self.last_worked.get(a["id"], 0))
        return max(agents, key=fitness) if agents else None

    def lead_still_to_come(self, p, tasks, phase, idle, ready, everyone):
        if p["lead_state"] in (SENT_BACK, REVIEWED, SKIPPED) or self.s.get("lead_review") != "on":
            return False
        if phase == "own" or p["lead_state"] == READING:
            return True
        done = [t for t in tasks if t["status"] == "done"]
        able = [a for a in ready if self.may_do(a, p, "reviewer") and any(self.may_send_back(a, p, t) for t in done)]
        if not able:
            since = max((t["updated"] or 0 for t in tasks), default=0)
            if done and time.time() - since <= self.s.num("review_wait"):
                return True
            self.no_lead(p["id"], "no model that may review it was online")
            return False
        able = self.stand_ins_first(self.checkpoint(p["id"], KIND), able)
        a = self.pick_lead(p, done, [a for a in idle if a in able])
        if a:
            self.dispatch_lead(a, p, tasks, everyone)
        return True

    def no_lead(self, project_id, why):
        self.set_lead(project_id, lead_state=SKIPPED, lead_note=f"(not reviewed as a whole: {why})")
        self.forget_step({"project_id": project_id, "kind": KIND, "task_id": None})

    def lead_body(self, a, p, tasks):
        def about(t):
            fixed = "" if self.may_send_back(a, p, t) else " (you can't send this one back)"
            return f"#{t['seq']} [{t['status']}] {t['title']}{fixed}\n{t['detail']}\nTheir note: {t['note'] or '(none)'}"
        return ("Every task, and what was said when it was handed in:\n" + "\n\n".join(map(about, tasks))
                + f"\n\nThe project's files:\n{self.files_context(p['id'], int(self.s.num('task_context_chars')))}"
                + f"\n\nThe shared document:\n{self.doc_tail(p)}")

    def dispatch_lead(self, a, p, tasks, everyone):
        kept, attached, name = self.checkpoint(p["id"], KIND), self.pictures_of(p["id"], a), a["name"]
        turn = {
            "id": secrets.token_hex(8), "kind": "review", "agent_id": a["id"], "agent_name": name, "you": name,
            "topic": p["title"], "project": {"id": p["id"], "title": p["title"]}, "task": None,
            "guidelines": GUIDE.format(name=name) + self.search_note() + self.look_note() + self.tools_note(),
            "participants": [{"name": x["name"], "about": x["about"], "online": True} for x in everyone],
            "messages": [{"kind": "system", "author": "room", "text": self.project_head(p, attached) + "\n\n"
                          + self.lead_body(a, p, tasks) + self.carried_text(kept)}],
            "max_tokens": 3000, "pictures": attached,
        }
        counts = self.carry_into(a, kept, None)
        self.set_lead(p["id"], lead_state=READING, lead_by=a["id"])
        with self.job_lock:
            self.jobs[a["id"]] = dict(counts, turn=turn, kind=KIND, task_id=None, project_id=p["id"],
                                      deadline=time.time() + self.s.num("task_timeout"))
        self.job_sent(a, p, turn, f"{name} is reviewing the whole project")

    def finish_lead(self, job, agent, p, text, sent_back):
        if p["lead_state"] != READING:
            return
        self.handed_in(job, agent, p)
        a, tasks = self.s.agent(agent["id"]), {t["seq"]: t for t in self.s.tasks(p["id"])}
        notes = {}
        for seq, note in tools.NOTES.findall(text) if sent_back else ():
            if note and seq in tasks and a and self.may_send_back(a, p, tasks[seq]):
                notes[seq] = "\n".join(filter(None, (notes.get(seq), note)))
        for seq, note in notes.items():
            self.s.set_task(tasks[seq]["id"], status="todo", review=note[:MOST_NOTE_CHARS])
        said = "\n".join([tools.VERDICT_WORDS.sub("", tools.NOTES.sub("", text)).strip(), *(f"Task {n}: {x}" for n, x in notes.items())]).strip()
        self.set_lead(p["id"], lead_state=SENT_BACK if notes else REVIEWED, lead_by=agent["id"], lead_note=said[:MOST_NOTE_CHARS])
        verdict = f"sent back task{'s' * (len(notes) > 1)} {', '.join(map(str, notes))}" if notes else "nothing sent back"
        self.post("agent", agent["name"], f"[review of the whole project: {verdict}] {said[:600]}".strip(), about=p["id"])
        self.project_event()

    def lead_failed(self, job, why):
        pid = job["project_id"]
        self.lead_tries[pid] = self.lead_tries.get(pid, 0) + 1
        if self.lead_tries[pid] >= TRIES:
            self.no_lead(pid, "no usable review came back")
        else:
            self.lead_again(pid)
        self.post("system", "room", f"{why} on the review of the whole project"
                  + ("." if self.lead_tries[pid] >= TRIES else "; it will be asked for once more."), about=pid)
        self.project_event()

    def lead_again(self, project_id):
        self.set_lead(project_id, lead_state="", lead_by=None)
