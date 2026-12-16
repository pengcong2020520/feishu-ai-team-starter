import { chmodSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// One-time import of the old JSON state. The JSON file remains as a rollback copy;
// all subsequent project changes are committed per project in SQLite.
export function createProjectState(root) {
  const directory = path.join(root, 'data');
  const file = path.join(directory, 'package-projects.sqlite');
  let db;
  const open = () => {
    if (db) return db;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL');
    db.exec('CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.exec(`CREATE TABLE IF NOT EXISTS project_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      event_key TEXT NOT NULL,
      type TEXT NOT NULL,
      at TEXT NOT NULL,
      actor TEXT,
      authority TEXT,
      source TEXT,
      ref TEXT,
      data TEXT NOT NULL,
      UNIQUE(project_id, event_key)
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS project_events_project_seq ON project_events(project_id, seq)');
    // Completed rows keep only their deduplication key. Pending payloads never
    // enter project snapshots, model context or the workbench API.
    db.exec(`CREATE TABLE IF NOT EXISTS group_inbox (
      seq INTEGER PRIMARY KEY,
      project_id TEXT NOT NULL,
      intake_id TEXT NOT NULL,
      payload TEXT,
      UNIQUE(project_id, intake_id)
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS group_pending ON group_inbox(project_id, seq) WHERE payload IS NOT NULL');
    return db;
  };
  return {
    async load() {
      const connection = open();
      if (!connection.prepare("SELECT value FROM metadata WHERE key='legacy-imported'").get()) {
        let legacy = { projects: [], requests: {} };
        try { legacy = JSON.parse(await readFile(path.join(directory, 'package-projects.json'), 'utf8')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (!Array.isArray(legacy.projects) || !legacy.requests || typeof legacy.requests !== 'object') throw Error('旧团队包项目状态无效');
        connection.exec('BEGIN IMMEDIATE');
        try {
          const project = connection.prepare('INSERT OR IGNORE INTO projects(id,payload) VALUES (?,?)');
          const request = connection.prepare('INSERT OR IGNORE INTO requests(id,payload) VALUES (?,?)');
          for (const item of legacy.projects) project.run(item.id, JSON.stringify(item));
          for (const [id, value] of Object.entries(legacy.requests)) request.run(id, JSON.stringify(value));
          connection.prepare("INSERT INTO metadata(key,value) VALUES ('legacy-imported','1')").run();
          connection.exec('COMMIT');
        } catch (error) { connection.exec('ROLLBACK'); throw error; }
      }
      return {
        projects: connection.prepare('SELECT payload FROM projects ORDER BY rowid').all().map(row => JSON.parse(row.payload)),
        requests: Object.fromEntries(connection.prepare('SELECT id,payload FROM requests').all().map(row => [row.id, JSON.parse(row.payload)])),
      };
    },
    put(item, requestId, requestValue, events = []) {
      const connection = open();
      connection.exec('BEGIN IMMEDIATE');
      try {
        connection.prepare('INSERT INTO projects(id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(item.id, JSON.stringify(item));
        if (requestId) connection.prepare('INSERT INTO requests(id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(requestId, JSON.stringify(requestValue));
        for (const event of events) insertEvent(connection, item.id, event);
        connection.exec('COMMIT');
      } catch (error) { connection.exec('ROLLBACK'); throw error; }
    },
    enqueueGroup(projectId, intakeId, payload) {
      return open().prepare(`INSERT INTO group_inbox(project_id,intake_id,payload) VALUES (?,?,?)
        ON CONFLICT(project_id,intake_id) DO NOTHING`)
        .run(projectId, intakeId, JSON.stringify(payload)).changes === 1;
    },
    pendingGroups() {
      return open().prepare('SELECT DISTINCT project_id FROM group_inbox WHERE payload IS NOT NULL')
        .all().map(row => row.project_id);
    },
    nextGroup(projectId, after = 0) {
      const row = open().prepare(`SELECT seq, payload FROM group_inbox
        WHERE project_id=? AND payload IS NOT NULL AND seq>? ORDER BY seq LIMIT 1`).get(projectId, after);
      return row && { seq: row.seq, item: JSON.parse(row.payload) };
    },
    updateGroup(projectId, seq, item) {
      const result = open().prepare(`UPDATE group_inbox SET payload=?
        WHERE project_id=? AND seq=? AND payload IS NOT NULL`)
        .run(item == null ? null : JSON.stringify(item), projectId, seq);
      if (result.changes !== 1) throw Error('群消息状态已变化');
    },
    appendEvent(projectId, event) { return insertEvent(open(), projectId, event); },
    events(projectId, { after = 0, limit = 100 } = {}) {
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500)
        throw Error('事件游标无效');
      return open().prepare(`SELECT seq, project_id AS projectId, type, at, actor, authority,
        source, ref, data FROM project_events WHERE project_id = ? AND seq > ? ORDER BY seq LIMIT ?`)
        .all(projectId, after, limit).map(row => ({ ...row, data: JSON.parse(row.data) }));
    },
    recentEvents(projectId, limit = 200) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw Error('事件数量无效');
      return open().prepare(`SELECT seq, project_id AS projectId, type, at, actor, authority,
        source, ref, data FROM project_events WHERE project_id = ? ORDER BY seq DESC LIMIT ?`)
        .all(projectId, limit).reverse().map(row => ({ ...row, data: JSON.parse(row.data) }));
    },
    close() { db?.close(); db = null; },
  };
}

function insertEvent(connection, projectId, event) {
  if (!projectId || !event?.type || !event?.key) throw Error('项目事件缺少标识');
  const result = connection.prepare(`INSERT OR IGNORE INTO project_events
    (project_id,event_key,type,at,actor,authority,source,ref,data)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(
    projectId, event.key, event.type, event.at || new Date().toISOString(),
    event.actor || null, event.authority || null, event.source || null,
    event.ref || null, JSON.stringify(event.data || {}),
  );
  return result.changes > 0;
}
