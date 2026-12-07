import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { JobError } from './jobs.mjs';

const exec = promisify(execFile);
const noteId = /^[a-f\d]{24}$/i;
const base = 'https://www.xiaohongshu.com';
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function date(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'number' || /^\d{10,13}$/.test(value)) {
    const timestamp = Number(value);
    if (timestamp >= 1e9 && timestamp < 1e13) return new Date(timestamp < 1e11 ? timestamp * 1000 : timestamp).toISOString();
    return null;
  }
  if (!/^\d{4}-\d\d-\d\d/.test(value)) return null;
  const localDate = /^\d{4}-\d\d-\d\d$/.test(value) ? `${value}T00:00:00+08:00` : value;
  const timestamp = Date.parse(localDate);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function count(value) {
  const match = String(value ?? '').replaceAll(',', '').trim().match(/^(\d+(?:\.\d+)?)\s*([万千kKwW]?)\+?$/);
  if (!match) return null;
  const units = { 万: 10000, 千: 1000, w: 10000, k: 1000 };
  const result = Math.round(Number(match[1]) * (units[match[2].toLowerCase()] ?? 1));
  return Number.isSafeInteger(result) ? result : null;
}

function noteUrl(raw, id, token) {
  let url = new URL(`/explore/${id}`, base);
  if (typeof raw === 'string' && raw) {
    try {
      const link = new URL(raw, base);
      if (link.protocol === 'https:' && !link.port && !link.username && !link.password
        && ['www.xiaohongshu.com', 'xiaohongshu.com'].includes(link.hostname)
        && [`/explore/${id}`, `/search_result/${id}`, `/discovery/item/${id}`].includes(link.pathname)) {
        url = new URL(link.pathname, base);
        token = link.searchParams.get('xsec_token') || token;
        if (link.searchParams.has('xsec_source')) url.searchParams.set('xsec_source', link.searchParams.get('xsec_source'));
      }
    } catch {
      // A valid note ID still provides an original-note link.
    }
  }
  if (token) {
    url.searchParams.set('xsec_token', token);
    if (!url.searchParams.has('xsec_source')) url.searchParams.set('xsec_source', 'pc_search');
  }
  return url.href;
}

export function normalizeSearch(data) {
  const entries = data?.feeds ?? data?.data?.feeds;
  if (!Array.isArray(entries)) throw new JobError('XHS_FORMAT', '小红书工具未返回可识别的搜索列表。');
  return entries.flatMap(entry => {
    const card = entry?.noteCard ?? entry?.note_card ?? entry?.note ?? entry;
    const id = entry?.id ?? entry?.noteId ?? card?.noteId ?? card?.id;
    if (typeof id !== 'string' || !noteId.test(id)) return [];
    const metrics = card.interactInfo ?? card.interact_info ?? card;
    const link = entry.url ?? entry.noteUrl ?? card.url;
    const url = noteUrl(link, id, text(entry.xsecToken ?? entry.xsec_token ?? card.xsecToken, 512));
    return [{
      id, url, token: new URL(url).searchParams.get('xsec_token') ?? '',
      title: text(card.displayTitle ?? card.display_title ?? card.title, 200),
      publishedAt: date(card.publishTime ?? card.publish_time ?? card.time ?? card.publishedAt),
      likes: count(metrics.likedCount ?? metrics.liked_count ?? metrics.likes),
      saves: count(metrics.collectedCount ?? metrics.collected_count ?? metrics.saves),
      commentCount: count(metrics.commentCount ?? metrics.comment_count)
    }];
  });
}

export function normalizeDetail(data, source) {
  const result = data?.data ?? data;
  const note = result?.note ?? result?.noteDetail ?? result?.noteCard;
  const returnedId = note?.noteId ?? note?.id ?? result?.noteId;
  if (returnedId && returnedId !== source.id) {
    throw new JobError('XHS_NOTE_MISMATCH', '详情返回了不同的笔记 ID。');
  }
  const body = text(note?.desc ?? note?.content ?? note?.description, 6000);
  if (!body) throw new JobError('XHS_BODY_EMPTY', '该笔记没有可读取的文字正文。');
  const items = result.comments?.list ?? result.comments?.comments ?? result.comments;
  const comments = (Array.isArray(items) ? items : []).map(item => text(item?.content ?? item?.text, 500))
    .filter(Boolean).slice(0, 30);
  const metrics = note.interactInfo ?? note.interact_info ?? {};
  const commentCount = count(metrics.commentCount ?? metrics.comment_count) ?? source.commentCount;
  const url = noteUrl(result.url ?? note.url ?? source.url, source.id, source.token);
  return {
    url, title: text(note.title ?? note.displayTitle, 200) || source.title || '小红书笔记',
    body, comments, commentCount,
    commentStatus: comments.length ? 'sample' : commentCount === 0 ? 'empty' : 'unavailable',
    publishedAt: date(note.time ?? note.publishTime ?? note.publishedAt) ?? source.publishedAt,
    likes: count(metrics.likedCount ?? metrics.liked_count) ?? source.likes,
    saves: count(metrics.collectedCount ?? metrics.collected_count) ?? source.saves
  };
}

function mapFailure(error, payload, operation) {
  const detail = [payload?.error, payload?.message, error?.stderr].filter(Boolean).join(' ');
  if (error?.killed || error?.code === 'ETIMEDOUT') {
    return new JobError('XHS_TIMEOUT', '读取小红书超时，请检查 Chrome 和网络连接。');
  }
  if (error?.code === 'ENOENT') return new JobError('XHS_SETUP', '电脑找不到 uv 或小红书工具目录，请检查配置。');
  if (/验证码|人机|访问频繁|风控|captcha|verify (?:that )?you|risk control/i.test(detail)) {
    return new JobError('XHS_VERIFY', '小红书要求验证，请在 Chrome 中完成验证后重试。');
  }
  if (error?.code === 1 || payload?.logged_in === false || /未登录|not logged in/i.test(detail)) {
    return new JobError('XHS_LOGIN', '请在电脑 Chrome 登录小红书后重试。');
  }
  if (/cannot access contents of the page|extension manifest must request permission/i.test(detail)) {
    return new JobError('XHS_BRIDGE', 'XHS Bridge 无法读取小红书页面。请在启用了扩展的 Chrome 中打开小红书首页，再重试。');
  }
  if (/bridge|websocket|chrome|浏览器|connect/i.test(detail)) {
    return new JobError('XHS_BRIDGE', '无法连接小红书 Chrome 扩展，请检查 Chrome 和 XHS Bridge 后重试。');
  }
  return new JobError('XHS_COMMAND', `小红书工具未能完成${operation}，请检查工具安装和页面可用性。`);
}

export function createXhs(env = process.env, run = exec, { expandComments = true } = {}) {
  const defaultPaths = [
    join(homedir(), '.agents', 'skills', 'xiaohongshu-skills'),
    join(homedir(), '.codex', 'skills', 'xiaohongshu-skills'),
    resolve('.agents', 'skills', 'xiaohongshu-skills')
  ];
  const directory = env.XHS_SKILL_DIR ? resolve(env.XHS_SKILL_DIR)
    : defaultPaths.find(path => existsSync(join(path, 'scripts', 'cli.py')));
  let invoked = false;
  let commentArgs = [];

  async function command(operation, args, timeout = 90_000, json = true) {
    if (!directory || !existsSync(join(directory, 'scripts', 'cli.py'))) {
      throw new JobError('XHS_SETUP', '电脑尚未配置小红书工具。请安装后设置 XHS_SKILL_DIR。');
    }
    invoked = true;
    let stdout;
    let failure;
    try {
      const result = await run(env.XHS_UV || 'uv', ['run', 'python', 'scripts/cli.py', ...args], {
        cwd: directory, timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
        env: Object.fromEntries(Object.entries({
          ...process.env, PYTHONIOENCODING: 'utf-8', ZHIPU_API_KEY: undefined, GIFT_ACCESS_TOKEN: undefined
        }).filter(([, value]) => value !== undefined))
      });
      stdout = result.stdout;
    } catch (error) {
      failure = error;
      stdout = error.stdout;
    }
    if (!failure && !json) return stdout;
    let payload;
    try { payload = JSON.parse(stdout); } catch {}
    if (failure || payload?.success === false || payload?.error || payload?.logged_in === false) {
      throw mapFailure(failure, payload, operation);
    }
    if (!payload || typeof payload !== 'object') throw new JobError('XHS_FORMAT', '小红书工具未返回有效 JSON。');
    return payload;
  }

  return {
    async check() {
      const result = await command('登录检查', ['check-login'], 35_000);
      if (result.logged_in !== true && result.loggedIn !== true) {
        if (result.loggedIn === false) throw new JobError('XHS_LOGIN', '请在电脑 Chrome 登录小红书后重试。');
        throw new JobError('XHS_FORMAT', '工具没有返回明确的小红书登录状态。');
      }
      if (!expandComments) return;
      const help = await command('帮助读取', ['get-feed-detail', '--help'], 20_000, false);
      if (help.includes('--max-comment-items') && help.includes('--load-all-comments')) {
        commentArgs = ['--load-all-comments', '--max-comment-items', '30'];
      }
    },
    async search(keyword) {
      return normalizeSearch(await command('笔记搜索', ['search-feeds', `--keyword=${keyword}`, '--note-type', '图文']));
    },
    async detail(source) {
      if (!source.token) throw new JobError('XHS_DETAIL_LINK', '搜索结果缺少打开原笔记所需的链接参数。');
      const result = await command('笔记详情读取', [
        'get-feed-detail', '--feed-id', source.id, `--xsec-token=${source.token}`, ...commentArgs
      ]);
      return normalizeDetail(result, source);
    },
    async close() {
      if (invoked) await command('标签页收尾', ['cleanup'], 20_000);
    }
  };
}
