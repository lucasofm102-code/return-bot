-- Initial schema for the Return Agency bot.
-- Rule: change the database only by adding new numbered files in this folder.

-- Key/value settings such as channel IDs and the task board message IDs.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Team members the bot has seen (anyone with the team role who used the bot).
CREATE TABLE members (
  user_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

-- The change log. Every change to tasks, expenses and decisions writes one row here,
-- in the same database transaction as the change itself.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,                -- when (ISO 8601, UTC)
  actor TEXT NOT NULL,             -- who: a Discord user ID, or "system"
  source TEXT NOT NULL,            -- command, checkin, vote, notes, import, proposal, undo
  entity TEXT NOT NULL,            -- task, expense, decision
  entity_id INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  before_json TEXT,                -- the row before the change (NULL for create)
  after_json TEXT,                 -- the row after the change (NULL for delete)
  batch_id TEXT NOT NULL,          -- groups the events of one user action
  undo_of INTEGER REFERENCES events(id),
  undone_by INTEGER REFERENCES events(id)
);
CREATE INDEX events_entity ON events (entity, entity_id);
CREATE INDEX events_batch ON events (batch_id);
CREATE INDEX events_at ON events (at);

-- Which scheduled jobs already ran, so a job runs once per day or week.
CREATE TABLE job_runs (
  job TEXT NOT NULL,
  run_key TEXT NOT NULL,
  ran_at TEXT NOT NULL,
  PRIMARY KEY (job, run_key)
);

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  assignee_id TEXT,
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'blocked', 'done')),
  due_date TEXT,                   -- YYYY-MM-DD in the bot's time zone
  blocked_by TEXT,
  group_label TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX tasks_status ON tasks (status);

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL,
  category TEXT NOT NULL,
  paid_by TEXT NOT NULL,
  note TEXT,
  spent_on TEXT NOT NULL,          -- YYYY-MM-DD
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX expenses_spent_on ON expenses (spent_on);

CREATE TABLE decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  task_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_reason TEXT,
  revoked_by TEXT,
  revoked_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

-- Daily check-ins and /task update messages, stored before Claude reads them.
CREATE TABLE checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'checkin' CHECK (kind IN ('checkin', 'task_update')),
  task_id INTEGER,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'refused', 'failed')),
  result_json TEXT,
  created_at TEXT NOT NULL,
  processed_at TEXT
);

-- Decisions, expenses and tasks suggested by Claude, waiting for a person to confirm.
CREATE TABLE proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('decision', 'expense', 'task')),
  source TEXT NOT NULL CHECK (source IN ('checkin', 'notes')),
  source_id INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'dismissed')),
  entity_id INTEGER,
  created_at TEXT NOT NULL,
  resolved_by TEXT,
  resolved_at TEXT
);
CREATE INDEX proposals_source ON proposals (source, source_id);

-- Weekly priority votes.
CREATE TABLE polls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_key TEXT NOT NULL,
  channel_id TEXT,
  message_id TEXT,
  task_ids_json TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closes_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at TEXT,
  result_json TEXT
);

-- Everyone who touched a poll's menus counts as a voter, even with an empty selection.
CREATE TABLE poll_voters (
  poll_id INTEGER NOT NULL REFERENCES polls(id),
  voter_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (poll_id, voter_id)
);

CREATE TABLE votes (
  poll_id INTEGER NOT NULL REFERENCES polls(id),
  voter_id TEXT NOT NULL,
  choice TEXT NOT NULL CHECK (choice IN ('high', 'low')),
  task_id INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (poll_id, voter_id, choice, task_id)
);

CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'refused', 'failed')),
  content_json TEXT,
  created_at TEXT NOT NULL,
  posted_at TEXT
);

-- Call transcripts and Claude's notes about them.
CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  format TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  transcript TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'refused', 'failed')),
  summary_json TEXT,
  created_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE INDEX notes_created_at ON notes (created_at);
