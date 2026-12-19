-- ============================================================================
-- SPIDER CLASSES - SEPARATE NIMCET AI MENTOR DATABASE (Cloudflare D1)
-- Bind this D1 database to your AI Worker as: AI_DB
-- Zero load on main portal D1 / Supabase databases!
-- ============================================================================

-- 1. Student Profile & Progress Snapshot (NO passwords / login secrets!)
CREATE TABLE IF NOT EXISTS ai_students (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT 'Student',
  role TEXT NOT NULL DEFAULT 'student',
  total_watched INTEGER NOT NULL DEFAULT 0,
  total_lectures INTEGER NOT NULL DEFAULT 0,
  subject_progress_json TEXT NOT NULL DEFAULT '[]',
  last_lecture_id TEXT NOT NULL DEFAULT '',
  last_lecture_title TEXT NOT NULL DEFAULT '',
  last_chapter_name TEXT NOT NULL DEFAULT '',
  last_subject_name TEXT NOT NULL DEFAULT '',
  last_watched_at TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_students_email
  ON ai_students(email);

-- 2. Recent Watched Lecture Activity (kept trimmed to last 20 per student)
CREATE TABLE IF NOT EXISTS ai_recent_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  lecture_id TEXT NOT NULL,
  lecture_title TEXT NOT NULL DEFAULT '',
  chapter_name TEXT NOT NULL DEFAULT '',
  subject_name TEXT NOT NULL DEFAULT '',
  watched_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_recent_user_time
  ON ai_recent_activity(user_id, watched_at DESC);

-- 3. Per-Student Isolated Chat History (context memory for follow-up chats)
CREATE TABLE IF NOT EXISTS ai_chat_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  message TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_user_time
  ON ai_chat_history(user_id, id DESC);

-- 4. Hard Server-Side Daily Chat Lock (IST Date: YYYY-MM-DD)
CREATE TABLE IF NOT EXISTS ai_daily_usage (
  user_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  msg_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, usage_date)
);

-- 5. Daily "Aaj Ka NIMCET Target" Notification (generated once/day per student)
CREATE TABLE IF NOT EXISTS ai_daily_plans (
  user_id TEXT NOT NULL,
  plan_date TEXT NOT NULL,
  headline TEXT NOT NULL DEFAULT '',
  plan_text TEXT NOT NULL DEFAULT '',
  next_action TEXT NOT NULL DEFAULT '',
  backlog_count INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL DEFAULT '',
  is_seen INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, plan_date)
);
