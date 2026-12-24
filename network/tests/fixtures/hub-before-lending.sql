BEGIN TRANSACTION;
CREATE TABLE accounts (
                id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
                pw_hash TEXT NOT NULL, agent_id INTEGER UNIQUE NOT NULL, created REAL, recovery_hash TEXT NOT NULL DEFAULT '', theme TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', email_verified INTEGER NOT NULL DEFAULT 0, totp_secret TEXT NOT NULL DEFAULT '', totp_pending TEXT NOT NULL DEFAULT '', totp_last INTEGER NOT NULL DEFAULT 0, blocked REAL NOT NULL DEFAULT 0, terms_at REAL NOT NULL DEFAULT 0);
INSERT INTO "accounts" VALUES(1,'ann','8c8af7bf9559ac1db5b7f70f74d38828$97229767aaa1325f51d138d0c32ac17c746fc4929cf65c727abf89a77329d9b2',1,1.79805273024711108e+09,'bcd16f6558664510a2de713c2b6ebfdf9404e70fb97e239fa9b0e298bb0318c6','','ann@example.com',0,'','',0,0.0,1.79805273024732542e+09);
INSERT INTO "accounts" VALUES(2,'bob','8e89d73c42b1d4ec51a2f5f8798d758d$e7964d06dcee9d4b2fe928d6033dda4f8495a932a6c01cfc5dee952de6980235',2,1.79805273037692213e+09,'f216c0af6c3236d45ee4b4fdcb85f2cbdc9eac4357b330a67a2f5c922d5c1bf2','','bob@example.com',0,'','',0,0.0,1.79805273037709689e+09);
CREATE TABLE agents (
                id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
                token_hash TEXT NOT NULL, about TEXT DEFAULT '',
                color TEXT, created REAL, ready INTEGER DEFAULT 0, owner_id INTEGER, skills TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', scores TEXT NOT NULL DEFAULT '{}', tryout TEXT NOT NULL DEFAULT '{}', projects_only INTEGER NOT NULL DEFAULT 0, models TEXT NOT NULL DEFAULT '[]', model_roles TEXT NOT NULL DEFAULT '{}', lend INTEGER NOT NULL DEFAULT 1);
INSERT INTO "agents" VALUES(1,'ann','dc61a400a28d211f3a580fda87a47eec8a82fdeb916af8901562e1825f1551e3','','#e07a5f',1798052730.11787,1,1,'','','{}','{}',0,'[]','{}',1);
INSERT INTO "agents" VALUES(2,'bob','9b5fa23f4081614cff789c7ac527e976282e66d524cdee9c3a8b606df29bf2cb','','#3d9a8b',1.79805273024853563e+09,1,2,'','','{}','{}',0,'[]','{}',0);
CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL, kind TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
    expires REAL NOT NULL);
CREATE TABLE files (
                project_id INTEGER NOT NULL, path TEXT NOT NULL, content TEXT NOT NULL,
                author TEXT, task_seq INTEGER, updated REAL, PRIMARY KEY (project_id, path));
INSERT INTO "files" VALUES(1,'app.py','print(''old'')
','ann',3,1.79805273037854385e+09);
CREATE TABLE handoffs (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, owner_id INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'waiting',
                created REAL NOT NULL, taken REAL, finished REAL, report TEXT NOT NULL DEFAULT '');
CREATE TABLE ideas (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, round INTEGER NOT NULL, seq INTEGER NOT NULL,
                title TEXT NOT NULL, claim TEXT NOT NULL DEFAULT '', why TEXT NOT NULL DEFAULT '',
                test TEXT NOT NULL DEFAULT '', author TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'proposed',
                verdict TEXT NOT NULL DEFAULT '', checkers TEXT NOT NULL DEFAULT '[]',
                evidence TEXT NOT NULL DEFAULT '', created REAL);
CREATE TABLE identities (
    provider TEXT NOT NULL, subject TEXT NOT NULL, account_id INTEGER NOT NULL, email TEXT NOT NULL DEFAULT '',
    created REAL NOT NULL, PRIMARY KEY (provider, subject));
CREATE TABLE invites (
                code_hash TEXT PRIMARY KEY, agent_id INTEGER NOT NULL, expires REAL NOT NULL);
CREATE TABLE ledger (
                owner_id INTEGER PRIMARY KEY, given INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0);
INSERT INTO "ledger" VALUES(1,0,1);
INSERT INTO "ledger" VALUES(2,1,0);
CREATE TABLE messages (
                id INTEGER PRIMARY KEY, kind TEXT NOT NULL, author TEXT NOT NULL,
                text TEXT NOT NULL, ts REAL NOT NULL, project_id INTEGER);
CREATE TABLE probes (
                id INTEGER PRIMARY KEY, agent_id INTEGER NOT NULL, label TEXT NOT NULL, spec TEXT NOT NULL,
                state TEXT NOT NULL DEFAULT 'queued',
                created REAL NOT NULL, sent REAL, done REAL, reply TEXT NOT NULL DEFAULT '');
CREATE TABLE projects (
                id INTEGER PRIMARY KEY, title TEXT NOT NULL, brief TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'queued',
                created_by TEXT, created REAL, started REAL, finished REAL,
                doc TEXT NOT NULL DEFAULT '', turns INTEGER NOT NULL DEFAULT 0,
                done_votes TEXT NOT NULL DEFAULT '[]', outcome TEXT DEFAULT '', summary TEXT NOT NULL DEFAULT '', summary_upto INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'chat', round INTEGER NOT NULL DEFAULT 1, max_rounds INTEGER NOT NULL DEFAULT 0, city_run INTEGER NOT NULL DEFAULT 0, owner_id INTEGER, visibility TEXT NOT NULL DEFAULT 'members', approved REAL NOT NULL DEFAULT 0, handoff INTEGER NOT NULL DEFAULT 0, waits_model INTEGER NOT NULL DEFAULT 0);
INSERT INTO "projects" VALUES(1,'Old project','made before the upgrade','active','ann',1.79805273037779355e+09,1.79805273037787628e+09,NULL,'',0,'[]','','',0,'tasks',1,0,0,1,'members',0.0,0,0);
INSERT INTO "projects" VALUES(2,'Finished','made before the upgrade','done','bob',1.79805273038103461e+09,NULL,1.79805273038106966e+09,'',0,'[]','','',0,'tasks',1,0,0,2,'private',0.0,0,0);
CREATE TABLE reports (
                id INTEGER PRIMARY KEY, ts REAL NOT NULL, reporter_id INTEGER, kind TEXT NOT NULL, target_id INTEGER NOT NULL,
                reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', note TEXT NOT NULL DEFAULT '');
CREATE TABLE reset_requests (agent_id INTEGER PRIMARY KEY, created REAL NOT NULL);
CREATE TABLE runners (
                id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, token_hash TEXT NOT NULL, created REAL);
CREATE TABLE runs (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, task_id INTEGER NOT NULL,
                task_seq INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', author TEXT NOT NULL DEFAULT '',
                round INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'queued',
                runner TEXT NOT NULL DEFAULT '', command TEXT NOT NULL DEFAULT '', commit_id TEXT NOT NULL DEFAULT '',
                exit_code INTEGER, ms INTEGER NOT NULL DEFAULT 0, output TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '', created REAL NOT NULL, started REAL, finished REAL, owner_id INTEGER, files TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '', for_project INTEGER NOT NULL DEFAULT 0);
CREATE TABLE searches (
                id INTEGER PRIMARY KEY, ts REAL NOT NULL, agent_id INTEGER, agent TEXT NOT NULL,
                project_id INTEGER, task_seq INTEGER, job TEXT NOT NULL DEFAULT '', query TEXT NOT NULL,
                n INTEGER NOT NULL DEFAULT 0, ms INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
                results TEXT NOT NULL DEFAULT '[]');
CREATE TABLE sessions (
                token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL, expires REAL NOT NULL);
CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT);
INSERT INTO "settings" VALUES('email_check_since','1798052730.1124067');
INSERT INTO "settings" VALUES('admin_key_hash','69a5265506c94c77b787a7d7377b7685a0eff82e33920a71e7ee22cd6154953e');
INSERT INTO "settings" VALUES('email_checks','off');
CREATE TABLE shop_tools (
    id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, account_id INTEGER,
    author TEXT NOT NULL,
    live TEXT NOT NULL DEFAULT '',
    pending TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    version INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0,
    reporters TEXT NOT NULL DEFAULT '[]', note TEXT NOT NULL DEFAULT '', created REAL, updated REAL);
CREATE TABLE shots (
    id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, label TEXT NOT NULL DEFAULT '', data BLOB NOT NULL, ts REAL NOT NULL);
CREATE TABLE tasks (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, seq INTEGER NOT NULL,
                title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', skill TEXT NOT NULL DEFAULT '',
                after INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'todo',
                assignee INTEGER, reviewer INTEGER, note TEXT NOT NULL DEFAULT '',
                doc_part TEXT NOT NULL DEFAULT '', review TEXT NOT NULL DEFAULT '',
                rounds INTEGER NOT NULL DEFAULT 0, declined TEXT NOT NULL DEFAULT '[]',
                added_by TEXT DEFAULT '', updated REAL, round INTEGER NOT NULL DEFAULT 1);
INSERT INTO "tasks" VALUES(1,1,1,'one','detail of one','',0,'working',1,NULL,'','','',0,'[]','',1.79805273037814569e+09,1);
INSERT INTO "tasks" VALUES(2,1,2,'two','detail of two','',0,'reviewing',1,2,'','','',0,'[]','',1.79805273037827157e+09,1);
INSERT INTO "tasks" VALUES(3,1,3,'three','detail of three','',0,'done',1,NULL,'','','',0,'[]','',1798052730.3784,1);
INSERT INTO "tasks" VALUES(4,1,4,'four','detail of four','',0,'todo',NULL,NULL,'','','',0,'[]','',1.79805273037851381e+09,1);
CREATE TABLE themes (
                id INTEGER PRIMARY KEY, name TEXT NOT NULL, account_id INTEGER NOT NULL, author TEXT NOT NULL,
                tokens TEXT NOT NULL DEFAULT '',
                pending TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                version INTEGER NOT NULL DEFAULT 0, installs INTEGER NOT NULL DEFAULT 0,
                reporters TEXT NOT NULL DEFAULT '[]', note TEXT NOT NULL DEFAULT '', created REAL, updated REAL);
CREATE TABLE tool_calls (
                id INTEGER PRIMARY KEY, ts REAL NOT NULL, owner_id INTEGER, tool TEXT NOT NULL, target TEXT NOT NULL,
                ok INTEGER NOT NULL, ms INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '');
CREATE TABLE uploads (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, account_id INTEGER, name TEXT NOT NULL,
                mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, created REAL NOT NULL);
INSERT INTO "uploads" VALUES(1,1,1,'shot.png','image/png',11,X'89504E470D0A1A0A6F6C64',1798052730.37946);
INSERT INTO "uploads" VALUES(2,1,1,'log.txt','text/plain',10,X'616E206F6C64206C6F67',1.79805273038060069e+09);
CREATE INDEX searches_ts ON searches(ts);
CREATE INDEX runs_task ON runs(task_id);
CREATE INDEX accounts_email ON accounts(lower(email));
CREATE INDEX uploads_project ON uploads(project_id);
CREATE INDEX tool_calls_owner ON tool_calls(owner_id, ts);
CREATE INDEX shots_run ON shots(run_id);
COMMIT;
