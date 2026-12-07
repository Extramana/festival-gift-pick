import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createZhipu } from '../server/analyze.mjs';
import { collect } from '../server/collect.mjs';
import { appServer } from '../server/http.mjs';
import { JobError, openJobs, runQueue } from '../server/jobs.mjs';
import { research } from '../server/research.mjs';
import { createXhs } from '../server/xhs.mjs';

const cases = [
  { festival: '圣诞节', recipient: '朋友', budget: 200, name: '暖光小夜灯', alias: '氛围夜灯' },
  { festival: '春节', recipient: '父母', budget: 300, name: '坚果礼盒', alias: '混合坚果盒' },
  { festival: '教师节', recipient: '老师', budget: 100, name: '手写感谢卡', alias: '致谢卡片' }
];
const ids = ['6a0000000000000000000001', '6a0000000000000000000002', '6a0000000000000000000003'];

test('三个节日场景经过采集适配器和智谱请求进入报告', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'gift-xhs-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'scripts'));
  writeFileSync(join(directory, 'scripts', 'cli.py'), '');

  for (const scenario of cases) {
    const { festival, recipient, budget, name, alias } = scenario;
    const scene = { festival, recipient, budget };
    await t.test(festival, async () => {
      const calls = [];
      const firstQuote = `我送的${name}是79元，包装有节日感。`;
      const comment = `想给${recipient}准备${name}，希望附上贺卡。`;
      const makeNote = (id, index) => ({
        id, xsecToken: 'test_token=', noteCard: {
          displayTitle: index === 2 ? '拆快递合集' : `${festival}送${recipient}的${name}`,
          time: Date.now() - 86400000 * (index + 1), interactInfo: { likedCount: '1.2万', commentCount: '21' }
        }
      });
      const allHits = ids.map(makeNote);
      const xhs = createXhs({ XHS_SKILL_DIR: directory }, async (binary, args, options) => {
        const [, , , command, parameter] = args;
        calls.push(command);
        assert.equal(binary, 'uv');
        assert.equal(options.env.ZHIPU_API_KEY, undefined);
        assert.equal(options.env.GIFT_ACCESS_TOKEN, undefined);
        if (command === 'get-feed-detail' && parameter === '--help') {
          return { stdout: '--max-comment-items --load-all-comments' };
        }
        let payload;
        if (command === 'check-login') payload = { logged_in: true };
        if (command === 'search-feeds') {
          assert.ok(parameter.startsWith(`--keyword=${festival}`));
          payload = { feeds: allHits };
        }
        if (command === 'get-feed-detail') {
          const id = args[5];
          assert.ok(args.includes('--load-all-comments'));
          if (id === ids[2]) throw Object.assign(new Error(), { code: 2, stdout: '{"error":"该笔记不可用"}' });
          payload = {
            note: { noteId: id, desc: id === ids[0] ? firstQuote : `${name}带回家很方便。` },
            comments: { list: [{ content: comment }] }
          };
        }
        if (command === 'cleanup') payload = { success: true };
        return { stdout: JSON.stringify(payload) };
      });
      const sample = await collect(scene, xhs, () => {}, { delayMs: 0 });
      assert.equal(calls.filter(command => command === 'search-feeds').length, 4);
      assert.equal(calls.at(-1), 'cleanup');
      assert.equal(sample.uniqueFound, 3);
      assert.equal(sample.selected, 3);
      assert.equal(sample.read, 2);
      assert.equal(sample.commentsRead, 2);
      assert.equal(sample.notes[0].likes, 12000);
      assert.equal(sample.failures[0].target, ids[2]);
      assert.match(sample.notes[0].url, /xsec_token=test_token%3D/);

      const analyze = createZhipu({
        apiKey: 'test-key',
        fetcher: async (url, request) => {
          assert.match(url, /^https:\/\/open\.bigmodel\.cn\//);
          assert.equal(request.headers.Authorization, 'Bearer test-key');
          const requestBody = JSON.parse(request.body);
          assert.equal(requestBody.model, 'glm-5.3-flash');
          assert.equal(requestBody.reasoning_effort, 'low');
          const { notes } = JSON.parse(requestBody.messages[1].content);
          assert.equal(notes[0].body, firstQuote);
          assert.equal(notes[0].url, undefined);
          const candidate = { festivalFit: 5, differentiation: 3, needs: ['节日仪式感'], reason: '便于送礼。' };
          const output = { candidates: [
            { name, aliases: [alias], ...candidate, evidence: [{ sourceId: 'N1', quote: firstQuote, priceQuote: '79元' }] },
            { name: alias, ...candidate, evidence: [{ sourceId: 'N2', quote: comment, priceQuote: '49元' }] },
            { name: '贺卡', ...candidate, evidence: [{ sourceId: 'N1', quote: firstQuote, priceQuote: '9元' }] },
            { name: '虚构商品', ...candidate, evidence: [{ sourceId: 'N1', quote: '文中从未出现的伪造证据' }] }
          ] };
          return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
        }
      });
      const report = await analyze(scene, sample);
      assert.deepEqual(report.scene, scene);
      assert.deepEqual(report.candidates.map(item => item.name), [name, '贺卡']);
      assert.equal(report.candidates[0].sourceCount, 2);
      assert.equal(report.candidates[0].evidence[1].where, '评论');
      assert.equal(report.candidates[0].budgetStatus, 'within');
      assert.deepEqual(report.candidates[0].prices, [79]);
      assert.equal(report.candidates[1].evidenceInsufficient, true);
      assert.equal(report.candidates[1].budgetStatus, 'unknown');
      assert.match(report.method, /销量/);
    });
  }
});

test('两轮选品优先保留有两个可核验 SKU 的三类，分析失败后复用样本', async () => {
  const scene = cases[0];
  const names = ['小夜灯', '胶片相机', '香薰', '围巾'];
  const markets = names.map((name, index) => ({ id: `category-${index}`, title: name, url: `https://example.test/category-${index}` }));
  const items = ['LX-101', 'LX-102', 'LX-103', 'LX-104'].map((product, index) => ({
    id: `sku-${index}`, title: `乐星 ${product} ${index === 3 ? 299 : 88}元`, url: `https://example.test/sku-${index}`
  }));
  const collection = [];
  const makeProvider = options => ({
    async check() {}, async close() {},
    async search(term) {
      collection.push(term);
      return options.focus ? [markets[0], ...items] : markets;
    },
    async detail(note) {
      const body = note.id === 'sku-1' ? '包装仔细，适合节日送礼。' : `送礼推荐：${note.title}`;
      return { title: note.title, url: note.url, body, comments: [] };
    }
  });
  let failedOnce = false;
  const categoryCalls = [];
  const analyze = createZhipu({ apiKey: 'test', fetcher: async (_, request) => {
    const { category, notes } = JSON.parse(JSON.parse(request.body).messages[1].content);
    const quote = (note, priceQuote = '') => ({ sourceId: note.sourceId, quote: note.body, priceQuote });
    let candidates;
    if (!category) {
      candidates = names.map((name, index) => ({ name, festivalFit: 5 - index, evidence: [quote(notes.find(note => note.title === name))] }));
    } else {
      categoryCalls.push(category);
      assert.equal(notes.length, 4);
      assert.ok(notes.every(note => note.title.includes('LX-')));
      if (category === names[1] && !failedOnce) {
        failedOnce = true;
        return Response.json({}, { status: 503 });
      }
      const sku = (product, note, festivalFit, priceQuote) => ({
        brand: '乐星', product, festivalFit, evidence: [{ ...quote(note, priceQuote), quote: note.title }]
      });
      const noteFor = product => notes.find(note => note.title.includes(product));
      candidates = category === names[2] ? [sku('LX-104', noteFor('LX-104'), 5, '299元')] : [
        sku('LX-101', noteFor('LX-101'), 5, '88元'),
        sku('LX-102', noteFor('LX-102'), 4, '88元'),
        sku('LX-103', noteFor('LX-103'), 3, '88元'),
        sku('LX-104', noteFor('LX-104'), 5, '299元'),
        sku('虚构款', noteFor('LX-101'), 5, '88元'),
        sku(category, noteFor('LX-101'), 5, '88元')
      ];
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify({ candidates }) } }] });
  } });
  let saved;
  const progress = (_, __, sample) => { saved = structuredClone(sample); };
  const collectSamples = (scenario, update, options = {}) => collect(scenario, makeProvider(options), update, { ...options, delayMs: 0 });
  await assert.rejects(research(scene, progress, { collect: collectSamples, analyze }), { code: 'MODEL_HTTP' });
  const report = await research(scene, progress, { collect: collectSamples, analyze, previousSample: saved });
  assert.deepEqual(report.candidates.map(category => category.name), [names[0], names[1], names[3]]);
  assert.deepEqual(report.candidates.map(category => category.skus.length), [2, 2, 2]);
  assert.deepEqual(report.candidates[0].skus.map(sku => sku.name), ['乐星 LX-101', '乐星 LX-102']);
  assert.ok(report.candidates[0].skus.every(sku => sku.budgetStatus === 'within' && sku.prices[0] === 88));
  assert.equal(report.candidates[0].skus[1].evidence[0].where, '标题');
  assert.equal(report.candidates[0].skuCoverage.read, 4);
  assert.equal(report.sources.length, 8);
  assert.deepEqual(categoryCalls, ['小夜灯', '胶片相机', '胶片相机', '香薰', '围巾']);
  assert.equal(collection.length, 16);
  assert.equal(collection.filter(term => term === '胶片相机 推荐').length, 1);
});

test('HTTP 创建任务、串行排队、查询报告、保留失败记录并重试', async t => {
  const store = openJobs(':memory:');
  const calls = [];
  const queue = runQueue(store, async (scene, update) => {
    calls.push(scene.festival);
    update('details', '已完成搜索', { read: 0 });
    await wait(20);
    if (scene.festival === '春节') throw new JobError('XHS_BRIDGE', 'Chrome 已断开');
    return { scene, candidates: [] };
  });
  const handler = appServer({ store, queue, token: 'test-access' }).listeners('request')[0];
  t.after(async () => {
    await queue.stop();
    store.close();
  });
  async function request(path, method = 'GET', data, authorization = 'Bearer test-access') {
    const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
    Object.assign(req, { url: path, method, headers: {
      host: '127.0.0.1:3210', authorization, 'content-type': 'application/json'
    } });
    const reply = {};
    await handler(req, {
      setHeader() {},
      writeHead(status, headers) { Object.assign(reply, { status, headers }); },
      end(body) { reply.body = String(body); }
    });
    return [reply.status, reply.headers['Content-Type'].startsWith('application/json') ? JSON.parse(reply.body) : reply.body];
  }
  assert.equal((await request('/api/jobs', 'GET', undefined, ''))[0], 401);
  assert.equal((await request('/'))[0], 200);
  assert.equal((await request('/api/jobs', 'POST', { budget: true }))[0], 400);
  const [created, first] = await request('/api/jobs', 'POST', cases[0]);
  const [, second] = await request('/api/jobs', 'POST', cases[1]);
  assert.equal(created, 202);
  assert.equal(first.status, 'queued');
  assert.equal(second.status, 'queued');
  await queue.kick();
  assert.deepEqual(calls, ['圣诞节', '春节']);
  assert.equal((await request(`/api/jobs/${first.id}/report`))[0], 200);
  assert.equal((await request(`/api/jobs/${second.id}`))[1].error.code, 'XHS_BRIDGE');
  assert.equal((await request(`/api/jobs/${second.id}/sample`))[1].read, 0);
  const [, retry] = await request(`/api/jobs/${second.id}/retry`, 'POST');
  assert.equal(retry.retryOf, second.id);
  assert.notEqual(retry.id, second.id);
  assert.equal((await request(`/api/jobs/${second.id}/retry`, 'POST'))[1].id, retry.id);
});

test('电脑重启后保留未执行任务和已采集样本', t => {
  const directory = mkdtempSync(join(tmpdir(), 'gift-restart-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'research.db');
  let store = openJobs(path);
  const interrupted = store.create(cases[0]);
  const queued = store.create(cases[1]);
  assert.equal(store.claim().id, interrupted.id);
  store.progress(interrupted.id, 'details', '读到一篇', { read: 1 });
  store.close();
  store = openJobs(path, () => false);
  store.recover();
  assert.equal(store.get(interrupted.id).error.code, 'INTERRUPTED');
  assert.equal(store.sample(interrupted.id).read, 1);
  assert.equal(store.claim().id, queued.id);
  store.close();
});
