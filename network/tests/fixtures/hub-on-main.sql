BEGIN TRANSACTION;
CREATE TABLE accounts (
                id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
                pw_hash TEXT NOT NULL, agent_id INTEGER UNIQUE NOT NULL, created REAL, recovery_hash TEXT NOT NULL DEFAULT '', theme TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', email_verified INTEGER NOT NULL DEFAULT 0, totp_secret TEXT NOT NULL DEFAULT '', totp_pending TEXT NOT NULL DEFAULT '', totp_last INTEGER NOT NULL DEFAULT 0);
INSERT INTO "accounts" VALUES(1,'ann','x:y',1,1001.0,'','','ann@example.com',1,'','',0);
INSERT INTO "accounts" VALUES(2,'bob','x:y',2,2001.0,'','','bob@example.com',1,'','',0);
CREATE TABLE agents (
                id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
                token_hash TEXT NOT NULL, about TEXT DEFAULT '',
                color TEXT, created REAL, ready INTEGER DEFAULT 0, owner_id INTEGER, skills TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', scores TEXT NOT NULL DEFAULT '{}', tryout TEXT NOT NULL DEFAULT '{}', projects_only INTEGER NOT NULL DEFAULT 0, models TEXT NOT NULL DEFAULT '[]', model_roles TEXT NOT NULL DEFAULT '{}');
INSERT INTO "agents" VALUES(1,'ann','dc61a400a28d211f3a580fda87a47eec8a82fdeb916af8901562e1825f1551e3','','#e07a5f',1000.0,1,1,'','','{}','{}',0,'[]','{}');
INSERT INTO "agents" VALUES(2,'bob','9b5fa23f4081614cff789c7ac527e976282e66d524cdee9c3a8b606df29bf2cb','','#e07a5f',2000.0,1,2,'','','{}','{}',0,'[]','{}');
CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL, kind TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
    expires REAL NOT NULL);
CREATE TABLE files (
                project_id INTEGER NOT NULL, path TEXT NOT NULL, content TEXT NOT NULL,
                author TEXT, task_seq INTEGER, updated REAL, PRIMARY KEY (project_id, path));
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
CREATE TABLE messages (
                id INTEGER PRIMARY KEY, kind TEXT NOT NULL, author TEXT NOT NULL,
                text TEXT NOT NULL, ts REAL NOT NULL);
CREATE TABLE probes (
                id INTEGER PRIMARY KEY, agent_id INTEGER NOT NULL, label TEXT NOT NULL, spec TEXT NOT NULL,
                state TEXT NOT NULL DEFAULT 'queued',
                created REAL NOT NULL, sent REAL, done REAL, reply TEXT NOT NULL DEFAULT '');
CREATE TABLE projects (
                id INTEGER PRIMARY KEY, title TEXT NOT NULL, brief TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'queued',
                created_by TEXT, created REAL, started REAL, finished REAL,
                doc TEXT NOT NULL DEFAULT '', turns INTEGER NOT NULL DEFAULT 0,
                done_votes TEXT NOT NULL DEFAULT '[]', outcome TEXT DEFAULT '', summary TEXT NOT NULL DEFAULT '', summary_upto INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'chat', round INTEGER NOT NULL DEFAULT 1, max_rounds INTEGER NOT NULL DEFAULT 0, city_run INTEGER NOT NULL DEFAULT 0);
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
                note TEXT NOT NULL DEFAULT '', created REAL NOT NULL, started REAL, finished REAL);
CREATE TABLE searches (
                id INTEGER PRIMARY KEY, ts REAL NOT NULL, agent_id INTEGER, agent TEXT NOT NULL,
                project_id INTEGER, task_seq INTEGER, job TEXT NOT NULL DEFAULT '', query TEXT NOT NULL,
                n INTEGER NOT NULL DEFAULT 0, ms INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
                results TEXT NOT NULL DEFAULT '[]');
CREATE TABLE sessions (
                token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL, expires REAL NOT NULL);
CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE tasks (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, seq INTEGER NOT NULL,
                title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', skill TEXT NOT NULL DEFAULT '',
                after INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'todo',
                assignee INTEGER, reviewer INTEGER, note TEXT NOT NULL DEFAULT '',
                doc_part TEXT NOT NULL DEFAULT '', review TEXT NOT NULL DEFAULT '',
                rounds INTEGER NOT NULL DEFAULT 0, declined TEXT NOT NULL DEFAULT '[]',
                added_by TEXT DEFAULT '', updated REAL, round INTEGER NOT NULL DEFAULT 1);
CREATE TABLE themes (
                id INTEGER PRIMARY KEY, name TEXT NOT NULL, account_id INTEGER NOT NULL, author TEXT NOT NULL,
                tokens TEXT NOT NULL DEFAULT '',
                pending TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                version INTEGER NOT NULL DEFAULT 0, installs INTEGER NOT NULL DEFAULT 0,
                reporters TEXT NOT NULL DEFAULT '[]', note TEXT NOT NULL DEFAULT '', created REAL, updated REAL);
CREATE INDEX searches_ts ON searches(ts);
CREATE INDEX runs_task ON runs(task_id);
CREATE INDEX accounts_email ON accounts(lower(email));
COMMIT;
