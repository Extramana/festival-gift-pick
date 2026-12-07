import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { JobError, validateScene } from './jobs.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
]);
const loopback = new Set(['127.0.0.1', 'localhost', '::1']);
const sha256 = value => createHash('sha256').update(value).digest();

async function readScene(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new JobError('INVALID_CONTENT_TYPE', '任务参数需要使用 JSON。', 415);
  }
  const parts = [];
  let length = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    length += part.length;
    if (length > 4096) {
      req.resume();
      throw new JobError('BODY_TOO_LARGE', '任务参数过长。', 413);
    }
    parts.push(part);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(parts)); } catch {
    throw new JobError('INVALID_JSON', '任务参数 JSON 格式错误。', 400);
  }
  return validateScene(value);
}

export function appServer({ store, queue, token = '', host = '127.0.0.1' }) {
  const local = loopback.has(host);
  if (!local && !/^[\w-]{24,}$/.test(token)) {
    throw new Error('局域网模式需要至少 24 位字母、数字、下划线或连字符组成的 GIFT_ACCESS_TOKEN。');
  }
  const required = token ? sha256(`Bearer ${token}`) : null;
  return createServer({ requestTimeout: 30_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    try {
      let origin;
      try { origin = new URL(`http://${req.headers.host ?? ''}`); } catch {
        throw new JobError('INVALID_HOST', '请求地址无效。', 400);
      }
      if (local && !loopback.has(origin.hostname.replace(/^\[|\]$/g, ''))) {
        throw new JobError('INVALID_HOST', '服务仅接受本机地址。', 403);
      }
      if (req.headers.origin && req.headers.origin !== origin.origin) {
        throw new JobError('INVALID_ORIGIN', '服务只接受来自本服务页面的浏览器访问。', 403);
      }
      const path = new URL(req.url, 'http://gift.local').pathname;
      if (req.method === 'GET' && assets.has(path)) {
        const [file, mime] = assets.get(path);
        const body = await readFile(new URL(`../web/${file}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8` });
        res.end(body);
        return;
      }
      if (required && !timingSafeEqual(required, sha256(req.headers.authorization ?? ''))) {
        throw new JobError('UNAUTHORIZED', '请填写电脑服务访问令牌。', 401);
      }
      if (path === '/api/health' && req.method === 'GET') return json(200, { service: 'festival-gift-pick', version: 1 });
      if (path === '/api/jobs') {
        if (req.method === 'GET') return json(200, { jobs: store.list() });
        if (req.method === 'POST') {
          const job = store.create(await readScene(req));
          queue.kick();
          return json(202, job);
        }
      }
      const route = path.match(/^\/api\/jobs\/([a-f0-9-]{36})(?:\/(report|sample|retry))?$/);
      if (route) {
        const [, id, action] = route;
        const job = store.get(id);
        if (!job) throw new JobError('JOB_NOT_FOUND', '任务不存在。', 404);
        if (req.method === 'GET' && !action) return json(200, job);
        if (req.method === 'GET' && (action === 'report' || action === 'sample')) {
          const value = action === 'report' ? store.report(id) : store.sample(id);
          if (!value) throw new JobError('RESULT_NOT_READY', action === 'report' ? '报告尚未生成。' : '暂无采集记录。', 409);
          return json(200, value);
        }
        if (req.method === 'POST' && action === 'retry') {
          if (job.status !== 'failed') throw new JobError('JOB_NOT_FAILED', '只有失败的任务可以重新运行。', 409);
          const retry = store.create(job.scene, id);
          queue.kick();
          return json(202, retry);
        }
      }
      throw new JobError('NOT_FOUND', '没有找到这个服务入口。', 404);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof JobError) return json(error.status, { error: { code: error.code, message: error.message } });
      console.error('请求处理失败', error?.code ?? error?.name);
      json(500, { error: { code: 'SERVER_ERROR', message: '电脑服务处理请求失败。' } });
    }
  });
}
