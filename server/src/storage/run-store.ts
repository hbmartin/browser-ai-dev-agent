import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import type { Database } from 'sql.js';
import type { RunRecord, RunStatus } from '../types.js';

export interface RunUpdateEvent {
  run: RunRecord;
}

export interface RunStoreOptions {
  dbPath?: string;
}

type RunListener = (payload: RunUpdateEvent) => void;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sqlWasmDir = path.resolve(__dirname, '../../node_modules/sql.js/dist');

const SQL = await initSqlJs({
  locateFile: (file: string) => path.join(sqlWasmDir, file)
});

export declare interface RunStore {
  on(event: 'created', listener: RunListener): this;
  on(event: 'updated', listener: RunListener): this;
  off(event: 'created', listener: RunListener): this;
  off(event: 'updated', listener: RunListener): this;
}

export class RunStore extends EventEmitter {
  private readonly db: Database;
  private readonly dbPath: string;
  private readonly cache = new Map<string, RunRecord>();

  constructor(options: RunStoreOptions = {}) {
    super();
    const defaultPath = path.resolve(process.cwd(), 'data', 'update-this.sqlite');
    this.dbPath = options.dbPath ? path.resolve(options.dbPath) : defaultPath;
    this.ensureDirectory();
    const database = this.loadDatabase();
    this.db = database;
    this.initializeSchema();
    this.refreshCache();
  }

  create(initial: Omit<RunRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): RunRecord {
    const id = initial.id ?? randomUUID();
    const timestamp = Date.now();
    const run: RunRecord = {
      ...initial,
      id,
      status: initial.status,
      createdAt: timestamp,
      updatedAt: timestamp
    };
    this.persistRun(run);
    this.cache.set(run.id, run);
    this.emit('created', { run });
    this.emit('updated', { run });
    return run;
  }

  update(id: string, patch: Partial<RunRecord>): RunRecord {
    const current = this.cache.get(id);
    if (!current) {
      throw new Error(`Run not found: ${id}`);
    }
    const next: RunRecord = {
      ...current,
      ...patch,
      status: (patch.status ?? current.status) as RunStatus,
      updatedAt: Date.now()
    };
    this.persistRun(next);
    this.cache.set(id, next);
    this.emit('updated', { run: next });
    return next;
  }

  get(id: string): RunRecord | undefined {
    return this.cache.get(id);
  }

  list(): RunRecord[] {
    return Array.from(this.cache.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  private ensureDirectory(): void {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private loadDatabase(): Database {
    if (fs.existsSync(this.dbPath)) {
      const fileBuffer = fs.readFileSync(this.dbPath);
      const uint = new Uint8Array(fileBuffer);
      return new SQL.Database(uint);
    }
    return new SQL.Database();
  }

  private initializeSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        status TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  private refreshCache(): void {
    const stmt = this.db.prepare('SELECT data FROM runs');
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject() as { data: string };
        const run = JSON.parse(row.data) as RunRecord;
        this.cache.set(run.id, run);
      }
    } finally {
      stmt.free();
    }
  }

  private persistRun(run: RunRecord): void {
    this.db.run(
      `INSERT OR REPLACE INTO runs (id, project_id, status, data, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?);`,
      [
        run.id,
        run.projectId,
        run.status,
        JSON.stringify(run),
        run.createdAt,
        run.updatedAt
      ]
    );
    this.flush();
  }

  private flush(): void {
    const data = this.db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(this.dbPath, buffer);
  }
}
