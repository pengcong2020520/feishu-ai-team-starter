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
    put(item, requestId, requestValue) {
      const connection = open();
      connection.exec('BEGIN IMMEDIATE');
      try {
        connection.prepare('INSERT INTO projects(id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(item.id, JSON.stringify(item));
        if (requestId) connection.prepare('INSERT INTO requests(id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(requestId, JSON.stringify(requestValue));
        connection.exec('COMMIT');
      } catch (error) { connection.exec('ROLLBACK'); throw error; }
    },
    close() { db?.close(); db = null; },
  };
}
