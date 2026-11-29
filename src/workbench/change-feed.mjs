import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createChangeFeed(root = process.cwd()) {
  const file = path.join(root, 'data/workbench-changes.sqlite');
  const listeners = new Set();
  let db;
  const database = () => {
    if (db) return db;
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL');
    db.exec('CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, project_id TEXT, at TEXT NOT NULL)');
    return db;
  };
  const current = () => Number(database().prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM changes').get().seq);
  return {
    current,
    publish(kind, projectId = null) {
      if (!['project', 'message', 'catalog'].includes(kind)) throw Error('变更类型无效');
      const result = database().prepare('INSERT INTO changes(kind, project_id, at) VALUES (?, ?, ?)').run(kind, projectId, new Date().toISOString());
      const cursor = Number(result.lastInsertRowid);
      if (cursor % 500 === 0) database().prepare('DELETE FROM changes WHERE seq < ?').run(cursor - 10000);
      for (const fn of listeners) fn({ cursor, kind, projectId });
      return cursor;
    },
    changes(after = 0, limit = 500) {
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw Error('游标无效');
      const cursor = current();
      const oldest = database().prepare('SELECT MIN(seq) AS seq FROM changes').get().seq;
      const reset = oldest != null && after > 0 && after < Number(oldest) - 1;
      if (reset) return { cursor, reset, events: [] };
      const events = database().prepare('SELECT seq, kind, project_id AS projectId, at FROM changes WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit + 1);
      if (events.length > limit) return { cursor, reset: true, events: [] };
      return { cursor, reset: false, events };
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    close() { listeners.clear(); db?.close(); db = null; },
  };
}
