const select = id => document.getElementById(id);
const statusName = { queued: '排队中', running: '执行中', completed: '已完成', failed: '失败' };
const budgetName = { unknown: '待核价', within: '样本金额在预算内', mixed: '部分样本超预算', over: '样本金额超预算' };
const result = select('result');
const form = select('scene');
const refresh = select('refresh');
const access = select('access');
const submit = select('submit');
const jobs = select('jobs');
const stamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
let token = sessionStorage.getItem('giftAccessToken') ?? '';
let busy = false;
let sending = false;
let lastView = '';
let lastHistory = '';

function el(tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function showNotice(message = '') {
  const node = select('notice');
  node.hidden = !message;
  node.textContent = message;
}

async function api(path, method = 'GET', data) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { method, headers, body: data && JSON.stringify(data), signal: AbortSignal.timeout(8000) });
  const value = await response.json();
  if (response.status === 401) access.hidden = false;
  if (!response.ok) throw new Error(value.error?.message ?? '电脑服务访问失败。');
  access.hidden = true;
  return value;
}

function listDetails(title, content) {
  const view = el('details');
  view.append(el('summary', title));
  const list = el('ul');
  for (const item of content) {
    const line = el('li');
    line.append(item);
    list.append(line);
  }
  view.append(list);
  return view;
}

function coverageView(scope, detailed = true) {
  const view = el('div', '', 'report');
  view.append(el('p', `去重后 ${scope.uniqueFound} 篇 · 已读 ${scope.read}/${scope.selected} 篇正文 · ${scope.commentsRead} 条评论`, 'muted'));
  if (scope.finishedAt) view.append(el('p', `采集窗口 ${stamp.format(new Date(scope.startedAt))} 至 ${stamp.format(new Date(scope.finishedAt))}（北京时间）`, 'muted'));
  if (detailed) view.append(listDetails('搜索词及命中情况', scope.searches.map(search =>
    `${search.term} · ${search.status === 'failed' ? '搜索失败' : `${search.count} 条样本`}`)));
  if (scope.failures.length) view.append(listDetails(`采集问题（${scope.failures.length} 项）`,
    scope.failures.map(failure => `${failure.target} · ${failure.message}`)));
  return view;
}

function sourceText(item) {
  const span = el('span');
  const link = el('a', item.title);
  link.href = item.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  span.append(link);
  if (item.quote) span.append(` · ${item.where}「${item.quote}」`);
  if (item.collectedAt && !item.quote) span.append(` · 采于 ${stamp.format(new Date(item.collectedAt))}`);
  return span;
}

function collectionDetails(title, scope) {
  const details = el('details');
  details.append(el('summary', title), coverageView(scope));
  return details;
}

function candidateCard(candidate, index, isSku = false) {
  const card = el('article', '', isSku ? 'candidate sku' : 'candidate');
  const title = el('div', '', 'row');
  title.append(el('h3', `${index + 1}. ${candidate.name}`), el('span', `${candidate.score} 分`, 'status'));
  card.append(title, el('p', candidate.reason),
    el('p', `节日 ${candidate.scores.festival}/5 · 需求 ${candidate.scores.demand}/5 · 预算 ${candidate.scores.budget}/5 · 差异化 ${candidate.scores.differentiation}/5`, 'muted'),
    el('p', `${candidate.sourceCount} 篇支持笔记 · ${candidate.evidenceInsufficient ? '证据不足 · ' : ''}${budgetName[candidate.budgetStatus]}${candidate.prices.length ? `（${candidate.prices.map(price => `¥${price}`).join('、')}）` : ''}`, 'muted'));
  for (const [label, entries] of [['场景', candidate.scenarios], ['需求', candidate.needs], ['痛点', candidate.pains]]) {
    if (entries.length) card.append(el('p', `${label} · ${entries.join('、')}`));
  }
  card.append(listDetails('原文依据', candidate.evidence.map(sourceText)));
  return card;
}

function renderReport(report) {
  const view = el('div', '', 'report');
  view.append(el('h3', '选品报告'), coverageView(report.coverage));
  if (!report.candidates.length) view.append(el('p', '本轮样本没有足够的可引用线索。', 'muted'));
  for (const [index, candidate] of report.candidates.entries()) {
    const card = candidateCard(candidate, index);
    if (candidate.skus) {
      card.append(el('h3', '推荐 SKU'));
      if (candidate.skus.length < 2) {
        card.append(el('p', `第二轮核实了 ${candidate.skus.length}/2 个具体 SKU。`, 'muted'));
      }
      card.append(...candidate.skus.map((sku, rank) => candidateCard(sku, rank, true)));
      card.append(collectionDetails('第二轮采集记录', candidate.skuCoverage));
    }
    view.append(card);
  }
  view.append(listDetails('全部已读笔记', report.sources.map(sourceText)),
    el('p', report.method, 'muted'), el('p', report.limitation, 'muted'));
  return view;
}

async function renderJob(job) {
  const viewKey = `${job.id}:${job.updatedAt}`;
  if (viewKey === lastView) return;
  const header = el('div', '', 'row');
  header.append(el('h2', `${job.scene.festival} · ${job.scene.recipient}`), el('span', statusName[job.status], `status ${job.status}`));
  const base = [header, el('p', `预算 ¥${job.scene.budget} · ${job.message}`, 'muted')];
  if (job.status === 'completed') base.push(renderReport(await api(`/api/jobs/${job.id}/report`)));
  if (job.status === 'failed') {
    const retry = el('button', '重新运行');
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      try {
        const next = await api(`/api/jobs/${job.id}/retry`, 'POST');
        location.hash = next.id;
        await load();
      } catch (error) {
        showNotice(error.message);
      } finally {
        retry.disabled = false;
      }
    });
    base.push(retry);
    try {
      const sample = await api(`/api/jobs/${job.id}/sample`);
      base.push(coverageView(sample));
      if (sample.notes.length) base.push(listDetails('已读笔记', sample.notes.map(sourceText)));
      for (const [index, entry] of (sample.skuResearch ?? []).entries()) {
        if (entry.sample) {
          const name = entry.category ?? sample.categoryReport?.candidates[index]?.name ?? `类目 ${index + 1}`;
          base.push(collectionDetails(`第二轮 · ${name}`, entry.sample));
        }
      }
    } catch {
      // A task may fail before any collection takes place.
    }
  }
  if (location.hash.slice(1) !== job.id) return;
  result.replaceChildren(...base);
  lastView = viewKey;
}

async function load() {
  if (busy) return;
  busy = true;
  try {
    const { jobs: history } = await api('/api/jobs');
    if (select('connection').textContent === '电脑服务连接失败') showNotice();
    select('connection').textContent = '电脑服务已连接';
    submit.disabled = sending;
    const selected = location.hash.slice(1);
    const historyKey = JSON.stringify([selected, history.map(job => [job.id, job.status])]);
    if (lastHistory !== historyKey) {
      const previous = jobs.querySelector(':focus')?.dataset.jobId;
      jobs.replaceChildren(...history.map(job => {
      const button = el('button', `${job.scene.festival} · ${job.scene.recipient}`, 'quiet task');
      button.type = 'button';
      button.dataset.jobId = job.id;
      button.setAttribute('aria-pressed', String(job.id === selected));
      button.append(el('span', `${statusName[job.status]} · ${stamp.format(new Date(job.createdAt))}`));
      button.addEventListener('click', () => { location.hash = job.id; });
      return button;
      }));
      if (!history.length) jobs.append(el('p', '暂无任务', 'muted'));
      if (previous) jobs.querySelector(`[data-job-id="${previous}"]`)?.focus({ preventScroll: true });
      lastHistory = historyKey;
    }
    if (/^[a-f0-9-]{36}$/.test(selected)) await renderJob(history.find(job => job.id === selected) ?? await api(`/api/jobs/${selected}`));
  } catch (error) {
    select('connection').textContent = access.hidden ? '电脑服务连接失败' : '等待访问令牌';
    if (access.hidden) showNotice(error.message);
    submit.disabled = true;
  } finally {
    busy = false;
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const input = new FormData(form);
  sending = true;
  submit.disabled = true;
  showNotice();
  try {
    const job = await api('/api/jobs', 'POST', {
      festival: input.get('festival'), recipient: input.get('recipient'), budget: Number(input.get('budget'))
    });
    location.hash = job.id;
    await load();
  } catch (error) {
    showNotice(error.message);
  } finally {
    sending = false;
    submit.disabled = false;
  }
});

access.addEventListener('submit', async event => {
  event.preventDefault();
  token = String(new FormData(access).get('token')).trim();
  sessionStorage.setItem('giftAccessToken', token);
  access.reset();
  showNotice();
  await load();
});
refresh.addEventListener('click', () => { showNotice(); load(); });
window.addEventListener('hashchange', load);
await load();
setInterval(load, 3000);
