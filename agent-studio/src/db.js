import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, field TEXT NOT NULL, address TEXT NOT NULL, hours TEXT NOT NULL,
  services TEXT NOT NULL, faq TEXT NOT NULL, rules TEXT NOT NULL,
  bot_name TEXT NOT NULL, tone TEXT NOT NULL, greeting TEXT NOT NULL, color TEXT NOT NULL,
  owner_phone TEXT NOT NULL, model TEXT NOT NULL,
  monthly_fee_ils REAL NOT NULL, monthly_cap_usd REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS corrections (
  id INTEGER PRIMARY KEY, agent_id INTEGER NOT NULL REFERENCES agents(id),
  question TEXT NOT NULL, answer TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, agent_id INTEGER NOT NULL REFERENCES agents(id),
  is_test INTEGER NOT NULL, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, month TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_agent ON conversations(agent_id, updated_at);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
  role TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id),
  agent_id INTEGER NOT NULL REFERENCES agents(id),
  name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', request TEXT NOT NULL DEFAULT '',
  human_reason TEXT NOT NULL DEFAULT '', handled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, month TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY, agent_id INTEGER NOT NULL REFERENCES agents(id),
  model TEXT NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL, created_at TEXT NOT NULL, month TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_agent ON usage(agent_id, month);
`;

export const monthOf = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d).slice(0, 7);

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  const setDefault = db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)');
  setDefault.run('session_secret', randomBytes(32).toString('hex'));
  setDefault.run('usd_ils', '3.5');
  return db;
}
