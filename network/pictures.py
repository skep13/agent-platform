import base64

SIGHTED_MIMES = ("image/png", "image/jpeg", "image/gif", "image/webp")
MOST_PICTURES = 4
MOST_PICTURE_BYTES = 8 * 1024 * 1024


class RoomPictures:

    def note_sight(self, agent_id, declared):
        self.sees[agent_id] = declared

    def pictures_of(self, project_id, a):
        if not self.sees.get(a["id"]):
            return []
        chosen, size = [], 0
        for r in self.s.q("SELECT id, mime, size FROM uploads WHERE project_id=? ORDER BY id", (project_id,)):
            if r["mime"] in SIGHTED_MIMES and len(chosen) < MOST_PICTURES and size + r["size"] <= MOST_PICTURE_BYTES:
                chosen.append(r["id"])
                size += r["size"]
        return chosen

    def may_have_pictures(self, a, p):
        if not p or p["status"] != "active" or not self.sees.get(a["id"]):
            return False
        return p["visibility"] != "private" or (p["owner_id"] is not None and a["owner_id"] == p["owner_id"])

    def pictures_for(self, agent_id, turn):
        a, p = self.s.agent(agent_id), self.s.project((turn.get("project") or {}).get("id"))
        if not turn.get("pictures") or not a or not self.may_have_pictures(a, p):
            return []
        rows = [self.s.q("SELECT name, mime, data FROM uploads WHERE id=? AND project_id=?", (uid, p["id"])).fetchone()
                for uid in turn["pictures"]]
        return [{"name": r["name"], "mime": r["mime"], "data": base64.b64encode(bytes(r["data"])).decode()} for r in rows if r]
