import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class JobError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function validateScene(value) {
  const festival = typeof value?.festival === 'string' ? value.festival.trim() : '';
  const recipient = typeof value?.recipient === 'string' ? value.recipient.trim() : '';
  const budget = value?.budget;
  if (!festival || festival.length > 40 || !recipient || recipient.length > 40) {
    throw new JobError('INVALID_SCENE', '请填写节日和送礼对象，每项最多 40 字。', 400);
  }
  if (!Number.isInteger(budget) || budget < 1 || budget > 100000) {
    throw new JobError('INVALID_BUDGET', '预算上限须为 1 到 100000 元的整数。', 400);
  }
  return { festival, recipient, budget };
}

export function openJobs(filename, isAlive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS research_jobs (
      id TEXT PRIMARY KEY, scene TEXT NOT NULL, status TEXT NOT NULL, stage TEXT NOT NULL,
      message TEXT NOT NULL, sample TEXT, report TEXT, error TEXT, owner_pid INTEGER,
      retry_of TEXT UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  const clock = () => new Date().toISOString();
  const summarize = row => row && ({
    id: row.id, scene: JSON.parse(row.scene), status: row.status, stage: row.stage,
    message: row.message, error: JSON.parse(row.error ?? 'null'), retryOf: row.retry_of,
    createdAt: row.created_at, updatedAt: row.updated_at
  });
  const get = db.prepare('SELECT * FROM research_jobs WHERE id = ?');
  const interrupt = db.prepare(`UPDATE research_jobs SET status='failed', stage='failed', message=?,
    error=?, owner_pid=NULL, updated_at=? WHERE id=? AND status='running' AND owner_pid=?`);
  return {
    create(scene, retryOf = null) {
      const id = randomUUID();
      const now = clock();
      const row = db.prepare(`INSERT INTO research_jobs
        (id,scene,status,stage,message,retry_of,created_at,updated_at)
        VALUES (?,?,'queued','queued','等待电脑执行',?,?,?)
        ON CONFLICT(retry_of) DO NOTHING RETURNING *`).get(id, JSON.stringify(scene), retryOf, now, now);
      return summarize(row ?? db.prepare('SELECT * FROM research_jobs WHERE retry_of=?').get(retryOf));
    },
    list() {
      return db.prepare('SELECT * FROM research_jobs ORDER BY rowid DESC LIMIT 50').all().map(summarize);
    },
    get(id) { return summarize(get.get(id)); },
    report(id) { return JSON.parse(get.get(id)?.report ?? 'null'); },
    sample(id) { return JSON.parse(get.get(id)?.sample ?? 'null'); },
    recover() {
      for (const { id, owner_pid } of db.prepare("SELECT id,owner_pid FROM research_jobs WHERE status='running'").all()) {
        if (owner_pid && isAlive(owner_pid)) continue;
        const message = '电脑任务服务在执行时退出，可以重新运行。';
        interrupt.run(message, JSON.stringify({ code: 'INTERRUPTED', message }), clock(), id, owner_pid);
      }
    },
    claim() {
      return summarize(db.prepare(`UPDATE research_jobs SET status='running', stage='search',
        message='正在准备搜索', owner_pid=?, updated_at=? WHERE id=(
          SELECT id FROM research_jobs WHERE status='queued'
            AND NOT EXISTS (SELECT 1 FROM research_jobs WHERE status='running')
          ORDER BY rowid LIMIT 1
        ) RETURNING *`).get(process.pid, clock()));
    },
    progress(id, stage, message, sample) {
      db.prepare(`UPDATE research_jobs SET stage=?, message=?, sample=COALESCE(?,sample), updated_at=?
        WHERE id=? AND status='running' AND owner_pid=?`).run(stage, message,
        sample ? JSON.stringify(sample) : null, clock(), id, process.pid);
    },
    complete(id, report) {
      db.prepare(`UPDATE research_jobs SET status='completed',stage='completed',message='报告已生成',
        report=?,owner_pid=NULL,updated_at=? WHERE id=? AND status='running' AND owner_pid=?`)
        .run(JSON.stringify(report), clock(), id, process.pid);
    },
    fail(id, error) {
      interrupt.run(error.message, JSON.stringify(error), clock(), id, process.pid);
    },
    close() { db.close(); }
  };
}

export function runQueue(store, run) {
  let active;
  let stopped = false;
  function kick() {
    if (active || stopped) return active;
    active = Promise.resolve().then(async () => {
      store.recover();
      let job;
      while (!stopped && (job = store.claim())) {
        try {
          const report = await run(job.scene, (stage, message, sample) => store.progress(job.id, stage, message, sample), job);
          store.complete(job.id, report);
        } catch (error) {
          const safe = error instanceof JobError
            ? { code: error.code, message: error.message }
            : { code: 'TASK_FAILED', message: '任务执行失败，请检查电脑服务日志后重试。' };
          if (!(error instanceof JobError)) console.error('任务执行失败', error?.name);
          store.fail(job.id, safe);
        }
      }
    }).catch(error => console.error('任务队列写入失败', error?.code ?? error?.name))
      .finally(() => { active = undefined; });
    return active;
  }
  return { kick, stop() { stopped = true; return active; } };
}
