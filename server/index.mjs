import { resolve } from 'node:path';
import { createZhipu } from './analyze.mjs';
import { collect } from './collect.mjs';
import { appServer } from './http.mjs';
import { openJobs, runQueue } from './jobs.mjs';
import { research } from './research.mjs';
import { createXhs } from './xhs.mjs';

const host = process.env.GIFT_HOST || '127.0.0.1';
const port = Number(process.env.GIFT_PORT || 3210);
const store = openJobs(resolve(process.env.GIFT_DB || '.data/research.sqlite'));
const analyze = createZhipu({ apiKey: process.env.ZHIPU_API_KEY, model: process.env.ZHIPU_MODEL || undefined });
const queue = runQueue(store, async (scene, progress, job) => {
  const previous = job.retryOf && store.get(job.retryOf);
  const errorCode = previous?.error?.code;
  const previousSample = errorCode?.startsWith('MODEL_') || ['INTERRUPTED', 'XHS_BRIDGE', 'XHS_LOGIN', 'XHS_VERIFY'].includes(errorCode)
    ? store.sample(previous.id) : null;
  const xhs = createXhs(process.env, undefined, { expandComments: false });
  try {
    return await research(scene, progress, {
      analyze, previousSample,
      collect: (scene, update, options) => collect(scene, xhs, update, { ...options, closeProvider: false })
    });
  } finally {
    await xhs.close().catch(error => console.warn('小红书采集标签页收尾失败', error.code ?? error.name));
  }
});
const server = appServer({ store, queue, host, token: process.env.GIFT_ACCESS_TOKEN });

server.on('error', error => {
  console.error('任务服务无法启动', error.code ?? error.name);
  store.close();
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`节礼任务服务 · http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${server.address().port}`);
  queue.kick();
});

const poll = setInterval(() => queue.kick(), 2500);
poll.unref();

function stop() {
  clearInterval(poll);
  const finishing = queue.stop();
  server.close(async () => {
    await finishing;
    store.close();
  });
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
