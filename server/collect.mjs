import { setTimeout as wait } from 'node:timers/promises';
import { JobError } from './jobs.mjs';

export function searchTerms({ festival, recipient, budget }) {
  const gift = /礼物|送礼/.test(festival) ? festival : `${festival}礼物`;
  return [...new Set([
    `${gift} 送${recipient}`,
    `${gift} ${recipient} ${budget}元以内`,
    `${gift} ${recipient} 实用`,
    `${gift} 推荐清单`
  ])];
}

const normalize = text => String(text ?? '').toLowerCase().replace(/[\s·，、!?！？]/g, '');

function sampleScore(note, terms, scene, now, focus) {
  const title = normalize(note.title);
  const festival = normalize(scene.festival).replace(/礼物|送礼/g, '');
  const relevance = (festival && title.includes(festival) ? 4 : 0)
    + (title.includes(normalize(scene.recipient)) ? 4 : 0)
    + (/礼物|送礼|礼盒|伴手礼/.test(title) ? 2 : 0);
  const date = Date.parse(note.publishedAt ?? '');
  const age = (now - date) / 86_400_000;
  const recency = Number.isFinite(age) && age >= 0 ? 3 * Math.exp(-age / 400) : 0;
  const engagement = Math.min(3, Math.log10(1 + (note.likes ?? 0) + (note.saves ?? 0) * 2 + (note.commentCount ?? 0)));
  const focusMatch = focus && title.includes(focus) ? 8 : 0;
  return focusMatch + relevance + recency + engagement + Math.min(3, note.queries.length)
    + (note.queries.includes(terms[0]) ? 1 : 0) + 2 / Math.sqrt(note.searchRank + 1);
}

export async function collect(scene, provider, progress, {
  delayMs = 1000, sampleLimit = 8, attemptLimit = sampleLimit, terms = searchTerms(scene), focus = '',
  excludeIds = new Set(), closeProvider = true
} = {}) {
  const sample = {
    startedAt: new Date().toISOString(), finishedAt: null, terms,
    searches: [], uniqueFound: 0, selected: 0, read: 0, commentsRead: 0,
    failures: [], notes: []
  };
  const update = (stage, message) => progress(stage, message, sample);
  const failures = (stage, target, error) => {
    if (!(error instanceof JobError)) throw error;
    sample.failures.push({ stage, target, code: error.code, message: error.message });
    if (['XHS_LOGIN', 'XHS_BRIDGE', 'XHS_VERIFY'].includes(error.code)) throw error;
  };

  update('search', '正在确认 Chrome 和小红书登录状态');
  try {
    await provider.check();
    const byId = new Map();
    for (const [index, term] of terms.entries()) {
      if (index) await wait(delayMs);
      update('search', `正在搜索 ${index + 1}/${terms.length} · ${term}`);
      try {
        const hits = (await provider.search(term)).slice(0, 25).filter(hit => !excludeIds.has(hit.id));
        sample.searches.push({ term, count: hits.length, status: 'read' });
        for (const [searchRank, hit] of hits.entries()) {
          const previous = byId.get(hit.id);
          if (!previous) {
            byId.set(hit.id, { ...hit, queries: [term], searchRank });
            continue;
          }
          const preferred = previous.token || !hit.token ? previous : hit;
          byId.set(hit.id, {
            ...preferred, title: preferred.title || previous.title || hit.title,
            publishedAt: previous.publishedAt ?? hit.publishedAt,
            queries: [...new Set([...previous.queries, term])],
            searchRank: Math.min(previous.searchRank, searchRank)
          });
        }
        sample.uniqueFound = byId.size;
      } catch (error) {
        sample.searches.push({ term, count: 0, status: 'failed' });
        failures('search', term, error);
      }
      update('search', `搜索 ${index + 1}/${terms.length} · 去重后 ${sample.uniqueFound} 篇`);
    }
    if (!byId.size) throw new JobError('XHS_NO_RESULTS', '这轮没有取得可阅读的搜索结果，请调整场景或检查小红书页面。');

    const now = Date.now();
    const focusKey = normalize(focus);
    const ranked = [...byId.values()].map(note => ({ note, score: sampleScore(note, terms, scene, now, focusKey) }))
      .sort((a, b) => b.score - a.score);
    const selected = ranked.slice(0, attemptLimit);
    sample.selected = selected.length;
    for (const [index, { note }] of selected.entries()) {
      await wait(delayMs);
      update('details', `正在读取笔记 ${index + 1}/${selected.length} · 已读 ${sample.read} 篇`);
      try {
        const detail = await provider.detail(note);
        const { token: _token, searchRank: _rank, ...source } = note;
        sample.notes.push({ ...source, ...detail, collectedAt: new Date().toISOString() });
        sample.read++;
        sample.commentsRead += detail.comments.length;
        if (detail.commentStatus === 'unavailable') {
          sample.failures.push({
            stage: 'comments', target: note.id, code: 'XHS_COMMENTS_UNAVAILABLE',
            message: '已读取正文，评论区没有返回可确认的加载结果。'
          });
        }
      } catch (error) {
        failures('details', note.id, error);
      }
      if (sample.read >= sampleLimit) {
        sample.selected = index + 1;
        break;
      }
      update('details', `已处理 ${index + 1}/${selected.length} 篇 · 读到 ${sample.read} 篇正文和 ${sample.commentsRead} 条评论`);
    }
    if (!sample.read) throw new JobError('XHS_NO_DETAILS', '搜索有结果，但这轮没有读到笔记正文。可从采集记录检查原因后重试。');
    return sample;
  } catch (error) {
    if (error instanceof JobError && !sample.failures.some(failure => failure.code === error.code)) {
      sample.failures.push({ stage: sample.selected ? 'details' : 'search', target: '当前任务', code: error.code, message: error.message });
    }
    throw error;
  } finally {
    try {
      if (closeProvider) await provider.close();
    } catch (error) {
      sample.failures.push({
        stage: 'cleanup', target: 'Chrome', code: 'XHS_CLEANUP',
        message: error instanceof JobError ? error.message : '采集标签页收尾失败。'
      });
    }
    sample.finishedAt = new Date().toISOString();
    update(sample.selected ? 'details' : 'search', `采集结束 · 已读 ${sample.read}/${sample.selected} 篇`);
  }
}
