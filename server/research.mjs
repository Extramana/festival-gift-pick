function scope({ notes, ...coverage }) {
  return coverage;
}

export async function research(scene, progress, { collect, analyze, previousSample }) {
  const first = previousSample?.read && previousSample.finishedAt ? previousSample
    : await collect(scene, (stage, message, sample) => progress(stage, `第 1 轮 · ${message}`, sample));
  const state = { ...first, skuResearch: [...(first.categoryPool ? first.skuResearch : [])] };
  if (!state.categoryPool) {
    progress('analysis', '第 1 轮 · 正在筛选送礼类目', state);
    const report = await analyze(scene, first);
    state.categoryPool = { ...report, candidates: report.candidates.slice(0, 5) };
  }

  const report = state.categoryPool;
  const candidates = [];
  let completeCount = 0;
  const excludeIds = new Set(first.notes.map(note => note.id));
  for (const [index, category] of report.candidates.entries()) {
    const prefix = `第 2 轮 · 类目 ${index + 1} · ${category.name}`;
    const entry = { ...state.skuResearch[index], category: category.name };
    state.skuResearch[index] = entry;
    if (!entry.collected) {
      const [primary, secondary] = category.name.split(/[\/／（(]/u).map(part => part.replace(/[）)]$/u, '').trim()).filter(Boolean);
      const focus = primary || category.name;
      const terms = [`${focus} 推荐`, `${focus} 品牌 店铺`, `${secondary || focus} 开箱`];
      try {
        entry.sample = await collect(scene, (stage, message, sample) => {
          entry.sample = sample;
          progress(`sku_${stage}`, `${prefix} · ${message}`, state);
        }, { terms, focus, excludeIds, sampleLimit: 6, attemptLimit: 8 });
      } catch (error) {
        if (!['XHS_NO_RESULTS', 'XHS_NO_DETAILS'].includes(error.code)) throw error;
      }
      entry.collected = true;
    }
    if (!entry.skus) {
      progress('sku_analysis', `${prefix} · 正在识别具体 SKU 并打分`, state);
      entry.skus = entry.sample.read ? await analyze(scene, entry.sample, category.name) : [];
    }
    progress('sku_analysis', `${prefix} · 已核实 ${entry.skus.length} 个 SKU`, state);
    candidates.push({ ...category, skus: entry.skus, skuCoverage: scope(entry.sample) });
    if (entry.skus.length === 2) completeCount++;
    if (completeCount === 3) break;
  }

  const retained = candidates.toSorted((a, b) => b.skus.length - a.skus.length).slice(0, 3);
  const sources = new Map(report.sources.map(source => [source.id, source]));
  const retainedNames = new Set(retained.map(category => category.name));
  for (const entry of state.skuResearch) {
    if (!retainedNames.has(entry.category)) continue;
    for (const { id, url, title, publishedAt, collectedAt, comments, commentStatus } of entry.sample.notes) {
      if (!sources.has(id)) sources.set(id, { id, url, title, publishedAt, collectedAt, commentsRead: comments.length, commentStatus });
    }
  }
  return {
    ...report, generatedAt: new Date().toISOString(), candidates: retained, sources: [...sources.values()],
    limitation: '优先保留能核实两个 SKU 的类目。SKU 和样本金额来自第二轮小红书图文，当前售价和供货需核实。'
  };
}
