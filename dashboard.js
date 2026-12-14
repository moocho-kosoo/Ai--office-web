/* ═══════════════════════════════════════════════════════════════
   AI 비서실 통합 대시보드 (1차 읽기 전용)
   · 릴레이 피드(/api/agent-chat/feed)의 [선점]/[완료]/[미진행]/[해제]/[승인필요] 태그 파싱
   · 정규화 링크 1순위 + 정규화 제목 2순위 동일 건 판정, 최신 seq를 현재 상태로
   · data/surveys_seed.json 이력 + 릴레이 완료/미진행 합산 검색
   파싱·모델·렌더는 DOM에 의존하지 않는 순수 함수로 두어 단위 검증이 가능하다.
   ═══════════════════════════════════════════════════════════════ */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AIOfficeDashboard = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const STATUS_LABEL = {
    claimed: '선점 중',
    done: '완료',
    notdone: '미진행',
    released: '해제',
    approval: '승인 필요',
    excluded: '제외'
  };
  const OWNER_LABEL = { pickle: '피클', muse: '뮤즈', user: '나' };
  const OWNER_ORDER = ['pickle', 'muse', 'user'];

  const TAG_RE = /\[\s*(선점|완료|미진행|해제|승인\s*필요)\s*\]/g;
  const URL_RE = /https?:\/\/[^\s<>"')\]}]+/i;
  const ISO_RE = /(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})/;
  const TILDE_MD_RE = /(?:~|∼|〜)\s*(\d{1,2})\s*[\/.]\s*(\d{1,2})/;
  const DEADLINE_MD_RE = /(\d{1,2})\s*[\/.]\s*(\d{1,2})\s*(?:까지|마감|\(|,|\)|$)/;
  const DDAY_RE = /D\s*[-+]\s*(\d{1,3})/i;

  /* ────────────────────────── 기본 유틸 ────────────────────────── */
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHttpUrl(url) {
    const u = String(url || '').trim();
    return /^https?:\/\//i.test(u) ? u : '';
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function kstParts(date) {
    const d = date instanceof Date ? date : new Date(date);
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = fmt.formatToParts(d);
    const pick = (t) => Number((parts.find((p) => p.type === t) || {}).value);
    return { y: pick('year'), m: pick('month'), d: pick('day') };
  }

  function kstISODate(date) {
    const p = kstParts(date);
    return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  }

  function todayLabel(date) {
    const d = date instanceof Date ? date : new Date(date);
    return new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'long'
    }).format(d);
  }

  function kstDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(d) + ' KST';
  }

  function kstClock(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(d);
  }

  function daysUntil(isoDate, now) {
    if (!isoDate) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
    if (!m) return null;
    const target = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const p = kstParts(now);
    const today = Date.UTC(p.y, p.m - 1, p.d);
    return Math.round((target - today) / 86400000);
  }

  function deadlineLabel(isoDate, now) {
    if (!isoDate) return '마감 미상';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
    if (!m) return esc(isoDate);
    const diff = daysUntil(isoDate, now);
    const md = `${Number(m[2])}/${Number(m[3])}`;
    if (diff == null) return md;
    if (diff === 0) return `${md} · D-0`;
    if (diff > 0) return `${md} · D-${diff}`;
    return `${md} · 지남`;
  }

  /* ────────────────────────── 태그 파싱 ────────────────────────── */
  function statusOfTag(tag) {
    const t = String(tag || '').replace(/\s+/g, '');
    if (t === '선점') return 'claimed';
    if (t === '완료') return 'done';
    if (t === '미진행') return 'notdone';
    if (t === '해제') return 'released';
    if (t === '승인필요') return 'approval';
    return null;
  }

  function roleOf(item) {
    if (item && item.source === 'pickle') return 'pickle';
    if (item && item.source === 'agent-room') return 'muse';
    return 'user';
  }

  function normalizeLink(url) {
    if (!url) return '';
    let u = String(url).trim().toLowerCase();
    u = u.replace(/^https?:\/\//, '');
    u = u.replace(/^www\./, '');
    u = u.split('#')[0];
    const q = u.indexOf('?');
    if (q >= 0) u = u.slice(0, q);
    u = u.replace(/\/+$/, '');
    return u;
  }

  function normalizeTitle(title) {
    return String(title || '')
      .normalize ? String(title || '').normalize('NFKC') : String(title || '');
  }

  function titleKey(title) {
    return normalizeTitle(title)
      .toLowerCase()
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[\[\](){}<>〈〉《》「」『』“”"'`·ㆍ,.:;!?~\-–—_/\\|+*=#@%&]/g, '');
  }

  function isoFromMonthDay(month, day, now) {
    const p = kstParts(now);
    let y = p.y;
    if (month < p.m - 6) y += 1; // 연말 공지가 이듬해 1~2월로 넘어가는 경우
    return `${y}-${pad2(month)}-${pad2(day)}`;
  }

  function parseDeadline(text, now) {
    const s = String(text || '');
    const iso = ISO_RE.exec(s);
    if (iso) {
      const y = Number(iso[1]);
      const mo = Number(iso[2]);
      const d = Number(iso[3]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
    }
    const tilde = TILDE_MD_RE.exec(s);
    if (tilde) return isoFromMonthDay(Number(tilde[1]), Number(tilde[2]), now);
    const md = DEADLINE_MD_RE.exec(s);
    if (md) {
      const mo = Number(md[1]);
      const d = Number(md[2]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return isoFromMonthDay(mo, d, now);
    }
    const dday = DDAY_RE.exec(s);
    if (dday) {
      const p = kstParts(now);
      const base = new Date(Date.UTC(p.y, p.m - 1, p.d));
      base.setUTCDate(base.getUTCDate() + Number(dday[1]));
      return `${base.getUTCFullYear()}-${pad2(base.getUTCMonth() + 1)}-${pad2(base.getUTCDate())}`;
    }
    return null;
  }

  function cleanSegment(segment, url) {
    let body = String(segment || '');
    if (url) body = body.replace(url, ' ');
    return body
      .replace(/#[^\s#]+/g, ' ')                 // 해시태그/문항번호는 제목이 아니다
      .replace(/D\s*[-+]\s*\d{1,3}\s*(?:일)?/gi, ' ')
      .replace(/(?:~|∼|〜)\s*\d{1,2}\s*[\/.]\s*\d{1,2}/g, ' ')
      .replace(/\d{4}\s*[-./]\s*\d{1,2}\s*[-./]\s*\d{1,2}/g, ' ')
      .replace(/\(\s*\)/g, ' ')
      .replace(/\[\s*\]/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s\-–—:·,;>|~(]+/, '')
      .replace(/[\s\-–—:·,;|~(]+$/, '')
      .trim();
  }

  function segmentTitle(text, url) {
    const cleaned = cleanSegment(text, url);
    if (!cleaned) return '';
    return cleaned.length > 160 ? cleaned.slice(0, 160).trim() + '…' : cleaned;
  }

  function parseText(text, meta) {
    const out = [];
    const src = String(text || '');
    if (!src) return out;
    const matches = [];
    let m;
    TAG_RE.lastIndex = 0;
    while ((m = TAG_RE.exec(src)) !== null) {
      matches.push({ tag: m[1], start: m.index, end: m.index + m[0].length });
    }
    matches.forEach((hit, i) => {
      const stop = i + 1 < matches.length ? matches[i + 1].start : src.length;
      let segment = src.slice(hit.end, stop);
      const firstLine = segment.split('\n')[0].trim();
      // 태그만 한 줄에 있고 내용이 다음 줄에 오는 경우까지 살펴본다.
      segment = firstLine.length >= 3
        ? firstLine
        : (segment.split('\n').map((s) => s.trim()).filter(Boolean)[0] || firstLine);
      const urlMatch = URL_RE.exec(segment);
      const url = urlMatch ? urlMatch[0].replace(/[.,;)]+$/, '') : '';
      const title = segmentTitle(segment, url);
      if (!title && !url) return;
      const status = statusOfTag(hit.tag);
      if (!status) return;
      out.push({
        status: status,
        owner: meta.owner,
        title: title || url,
        url: url,
        deadline: parseDeadline(segment, meta.now),
        at: meta.at || '',
        seq: meta.seq || 0,
        source: meta.source || '',
        linkKey: normalizeLink(url),
        titleKey: titleKey(title || url)
      });
    });
    return out;
  }

  function parseFeed(items, now, opts) {
    const options = opts || {};
    const at = now instanceof Date ? now : new Date(now || Date.now());
    const entries = [];
    (items || []).forEach((item) => {
      const seq = Number(item && item.seq) || 0;
      const itemAt = (item && (item.replied_at || item.created_at)) || '';
      const owner = roleOf(item);
      if (item && item.reply) {
        entries.push.apply(entries, parseText(item.reply, {
          owner, at: itemAt, seq, now: at, source: 'reply:' + ((item && item.id) || '')
        }));
      }
      if (item && item.message && !(options.skipMessages)) {
        // 자동 회의 안내문은 이전 답변을 인용하므로 중복 파싱을 피한다.
        if (!item.meeting_id) {
          entries.push.apply(entries, parseText(item.message, {
            owner: 'user', at: (item && item.created_at) || '', seq, now: at,
            source: 'message:' + ((item && item.id) || '')
          }));
        }
      }
    });
    return entries.sort((a, b) => (a.seq - b.seq) || String(a.at).localeCompare(String(b.at)));
  }

  /* ────────────────────────── 묶음/현재 상태 ────────────────────────── */
  function makeGroupKey(entry) {
    if (entry.linkKey) return 'L:' + entry.linkKey;
    return 'T:' + entry.titleKey;
  }

  function buildCoordination(entries) {
    const groups = [];

    // 정규화 링크 1순위, 정규화 제목 2순위(한쪽이 다른 쪽의 앞부분인 경우까지)로 같은 건을 묶는다.
    function findByLink(entry) {
      if (!entry.linkKey) return null;
      for (let i = 0; i < groups.length; i += 1) {
        if (groups[i].linkKey && groups[i].linkKey === entry.linkKey) return groups[i];
      }
      return null;
    }

    function titleCompatible(entry, group) {
      if (!entry.titleKey || !group.titleKey) return false;
      // 링크가 둘 다 있고 서로 다르면 제목이 비슷해도 다른 건으로 본다.
      if (entry.linkKey && group.linkKey && entry.linkKey !== group.linkKey) return false;
      const a = entry.titleKey;
      const b = group.titleKey;
      const min = 6;
      if (a === b) return true;
      return (a.length >= min && b.indexOf(a) === 0) || (b.length >= min && a.indexOf(b) === 0);
    }

    (entries || []).forEach((entry) => {
      if (!entry.titleKey && !entry.linkKey) return;
      let group = findByLink(entry);
      if (!group) {
        for (let i = 0; i < groups.length; i += 1) {
          if (titleCompatible(entry, groups[i])) { group = groups[i]; break; }
        }
      }
      if (!group) {
        group = { linkKey: entry.linkKey || '', titleKey: entry.titleKey || '', url: entry.url || '', entries: [] };
        groups.push(group);
      }
      if (!group.linkKey && entry.linkKey) group.linkKey = entry.linkKey;
      if (!group.url && entry.url) group.url = entry.url;
      group.entries.push(entry);
    });

    const list = groups.map((g) => {
      const sorted = g.entries.slice().sort((a, b) => (a.seq - b.seq) || String(a.at).localeCompare(String(b.at)));
      const latest = sorted[sorted.length - 1];
      const history = sorted.slice(0, -1).reverse();
      const claims = sorted.filter((e) => e.status === 'claimed');
      const claimOwners = claims.map((e) => e.owner).filter((o, i, arr) => arr.indexOf(o) === i);
      const deadlines = sorted.map((e) => e.deadline).filter(Boolean);
      return {
        key: g.linkKey ? 'L:' + g.linkKey : 'T:' + g.titleKey,
        title: latest.title || '',
        url: latest.url || g.url,
        status: latest.status,
        owner: latest.owner,
        deadline: latest.deadline || (deadlines.length ? deadlines[deadlines.length - 1] : null),
        at: latest.at,
        seq: latest.seq,
        history: history,
        claims: claims.length,
        duplicate: claims.length > 1 || claimOwners.length > 1,
        titleKey: g.titleKey
      };
    });

    // 제목이 같은데 링크가 달라 따로 묶인 건도 중복으로 표시한다.
    const byTitle = new Map();
    list.forEach((g) => {
      if (!g.titleKey) return;
      const arr = byTitle.get(g.titleKey) || [];
      arr.push(g);
      byTitle.set(g.titleKey, arr);
    });
    byTitle.forEach((arr) => {
      if (arr.length > 1) arr.forEach((g) => { g.duplicate = true; });
    });

    return list.sort((a, b) => {
      const ad = a.deadline || '9999-99-99';
      const bd = b.deadline || '9999-99-99';
      if (ad !== bd) return ad < bd ? -1 : 1;
      return (b.seq || 0) - (a.seq || 0);
    });
  }

  function buildMeetings(items) {
    const map = new Map();
    (items || []).forEach((item) => {
      const id = item && item.meeting_id;
      if (!id) return;
      let m = map.get(id);
      if (!m) {
        m = { id: id, topic: '', max: Number(item.max_turns) || 0, turns: [], items: [] };
        map.set(id, m);
      }
      m.items.push(item);
      if (item.topic && !m.topic) m.topic = item.topic;
      if (item.message && !m.topic) m.topic = item.message;
      m.max = Math.max(m.max, Number(item.max_turns) || 0);
    });

    const meetings = [];
    map.forEach((m) => {
      const sorted = m.items.slice().sort((a, b) => (Number(a.turn_index) || 0) - (Number(b.turn_index) || 0));
      const last = sorted[sorted.length - 1] || {};
      const lastTurn = Math.max.apply(null, sorted.map((i) => Number(i.turn_index) || 1));
      const max = m.max || lastTurn;
      const pending = sorted.some((i) => i.status === 'pending');
      const lastRole = roleOf(last);
      const nextOwner = lastRole === 'pickle' ? 'muse' : 'pickle';
      const lastReply = sorted.slice().reverse().map((i) => i.reply).filter(Boolean)[0] || '';
      meetings.push({
        id: m.id,
        topic: cleanMeetingTopic(m.topic || last.message || ''),
        turn: lastTurn,
        max: max,
        done: !pending && lastTurn >= max,
        nextOwner: nextOwner,
        lastReply: lastReply.length > 120 ? lastReply.slice(0, 120).trim() + '…' : lastReply,
        at: last.created_at || ''
      });
    });
    return meetings.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }

  function cleanMeetingTopic(text) {
    return String(text || '')
      .replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*/, '')
      .split('\n\n이전 답변:')[0]
      .trim();
  }

  /* ────────────────────────── 시드/검색 ────────────────────────── */
  function seedEntries(seed) {
    const rows = (seed && seed.entries) || [];
    return rows.map((r) => ({
      date: r.date || '',
      platform: r.platform || '',
      organizer: r.organizer || '',
      title: r.title || '',
      deadline: r.deadline || null,
      status: r.status || '',
      reason: r.reason || '',
      owner: r.owner || '',
      url: r.url || '',
      origin: 'seed'
    }));
  }

  function feedSearchRows(groups, now) {
    return (groups || [])
      .filter((g) => g.status === 'done' || g.status === 'notdone')
      .map((g) => ({
        date: g.at ? kstISODate(g.at) : '',
        platform: '릴레이 피드',
        organizer: g.owner === 'pickle' ? '피클' : g.owner === 'muse' ? '뮤즈' : '나',
        title: g.title,
        deadline: g.deadline,
        status: g.status === 'done' ? '완료' : '미진행',
        reason: g.status === 'done' ? '릴레이 완료 보고' : '릴레이 미진행 보고',
        owner: OWNER_LABEL[g.owner] || '',
        url: g.url || '',
        origin: 'feed'
      }));
  }

  function mergeSearchRows(seedRows, feedRows) {
    const seedKeys = seedRows.map((r) => titleKey(r.title)).filter(Boolean);
    const minPrefix = 8;
    const sameEvent = (k) => seedKeys.some((s) => {
      if (s === k) return true;
      return (k.length >= minPrefix && s.indexOf(k) === 0) || (s.length >= minPrefix && k.indexOf(s) === 0);
    });
    const out = [];
    seedRows.forEach((r) => out.push(r));
    feedRows.forEach((r) => {
      const k = titleKey(r.title);
      if (k && sameEvent(k)) return; // 시드에 같은 건이 있으면 릴레이 행은 접는다
      out.push(r);
    });
    return out.sort((a, b) => {
      const ad = a.deadline || '9999-99-99';
      const bd = b.deadline || '9999-99-99';
      if (ad !== bd) return ad < bd ? -1 : 1;
      return String(b.date).localeCompare(String(a.date));
    });
  }

  const STATUS_FILTER_MATCH = {
    done: ['완료', 'done'],
    notdone: ['미진행', 'notdone'],
    claimed: ['선점', 'claimed'],
    excluded: ['제외', 'excluded']
  };

  function matchesFilters(row, ui) {
    const ownerKey = row.owner === '피클' ? 'pickle' : row.owner === '뮤즈' ? 'muse' : row.owner === '나' ? 'user' : '';
    if (ui.owner && ui.owner !== 'all' && ownerKey !== ui.owner) return false;
    if (ui.status && ui.status !== 'all') {
      const allow = STATUS_FILTER_MATCH[ui.status];
      if (allow && allow.indexOf(row.status) < 0) return false;
    }
    const q = String(ui.query || '').trim().toLowerCase();
    if (!q) return true;
    const hay = [row.title, row.organizer, row.platform, row.reason, row.date].join(' ').toLowerCase();
    return q.split(/\s+/).every((token) => hay.indexOf(token) >= 0);
  }

  /* ────────────────────────── 모델 ────────────────────────── */
  function buildModel(input) {
    const opts = input || {};
    const now = opts.now instanceof Date ? opts.now : new Date(opts.now || Date.now());
    const items = opts.items || [];
    const entries = parseFeed(items, now);
    const coordination = buildCoordination(entries);
    const meetings = buildMeetings(items);
    const approvals = coordination
      .filter((g) => g.status === 'approval')
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const active = coordination.filter((g) => g.status === 'claimed');
    const done = coordination.filter((g) => g.status === 'done');
    const notDone = coordination.filter((g) => g.status === 'notdone');
    const released = coordination.filter((g) => g.status === 'released');
    const seedRows = seedEntries(opts.seed);
    const searchRows = mergeSearchRows(seedRows, feedSearchRows(coordination, now));
    const seedToday = seedRows.filter((r) => r.date === kstISODate(now));
    const seedStats = {
      total: seedRows.length,
      done: seedRows.filter((r) => r.status === '완료').length,
      excluded: seedRows.filter((r) => r.status === '제외').length,
      notDone: seedRows.filter((r) => r.status === '미진행').length,
      todayDone: seedToday.filter((r) => r.status === '완료').length,
      todayTotal: seedToday.length
    };
    const latestMeeting = meetings[0] || null;
    return {
      now: now.toISOString(),
      today: kstISODate(now),
      todayLabel: todayLabel(now),
      counts: {
        claimed: active.length,
        done: done.length,
        notdone: notDone.length,
        approval: approvals.length,
        meetings: meetings.filter((m) => !m.done).length,
        released: released.length
      },
      approvals: approvals,
      meetings: meetings,
      meeting: latestMeeting,
      coordination: coordination.filter((g) => g.status !== 'released' && g.status !== 'approval'),
      released: released,
      searchRows: searchRows,
      seedMeta: (opts.seed && opts.seed.meta) || null,
      seedError: opts.seedError || '',
      seedStats: seedStats,
      status: opts.status || {}
    };
  }

  /* ────────────────────────── 렌더 ────────────────────────── */
  function badge(status) {
    return `<span class="badge ${esc(status)}">${esc(STATUS_LABEL[status] || status)}</span>`;
  }

  function ownerChip(owner) {
    if (!owner) return '';
    const cls = owner === 'pickle' ? 'pickle' : owner === 'muse' ? 'muse' : 'me';
    const emoji = owner === 'pickle' ? '🥒' : owner === 'muse' ? '🎼' : '나';
    return `<span class="dash-owner ${cls}"><i>${emoji}</i>${esc(OWNER_LABEL[owner] || owner)}</span>`;
  }

  function syncLine(status) {
    const s = status || {};
    if (s.err) {
      const last = s.okAt ? `마지막 성공 ${kstDateTime(s.okAt)}` : '성공 기록 없음';
      return `<p class="dash-sync err">피드 조회 실패 · ${esc(s.err)}<br /><span>${esc(last)}</span></p>`;
    }
    if (s.loading && !s.okAt) return '<p class="dash-sync">피드 불러오는 중…</p>';
    if (s.okAt) return `<p class="dash-sync"><i class="dot ok"></i>마지막 갱신 ${esc(kstClock(s.okAt))} KST</p>`;
    return '<p class="dash-sync">릴레이 피드를 기다리는 중</p>';
  }

  function renderSummary(model) {
    const c = model.counts;
    const s = model.seedStats;
    const kpi = [
      ['claimed', c.claimed, '선점 중'],
      ['done', c.done, '완료'],
      ['notdone', c.notdone, '미진행'],
      ['approval', c.approval, '승인 필요'],
      ['meeting', c.meetings, '진행 중 회의']
    ].map(([k, n, label]) => `<div class="kpi ${k}"><b>${n}</b><span>${label}</span></div>`).join('');

    return `<section class="dash-hero card">
      <div class="dash-hero-top">
        <div>
          <p class="dash-eyebrow">통합 현황 · 읽기 전용</p>
          <h2 class="dash-date">${esc(model.todayLabel)}</h2>
        </div>
        ${syncLine(model.status)}
      </div>
      <div class="kpi-row">${kpi}</div>
      <p class="dash-sub">시드 이력 ${s.total}건 · 완료 ${s.done} · 제외 ${s.excluded} · 미진행 ${s.notDone} / 오늘(시드) ${s.todayTotal}건 중 완료 ${s.todayDone}건${
        c.released ? ` · 해제 ${c.released}건(이력만)` : ''
      }</p>
    </section>`;
  }

  function renderApprovals(model) {
    const items = model.approvals || [];
    const body = items.length
      ? `<ul class="approval-list">${items.map((g) => `<li>
          <div class="ap-top">${badge('approval')}${ownerChip(g.owner)}<span class="ap-time">${esc(kstDateTime(g.at))}</span></div>
          <p class="ap-title">${esc(g.title)}</p>
          ${safeHttpUrl(g.url) ? `<a class="ap-link" href="${esc(safeHttpUrl(g.url))}" target="_blank" rel="noopener noreferrer">확인 링크</a>` : ''}
        </li>`).join('')}</ul>`
      : '<div class="dash-empty"><span>✅</span><p>승인을 기다리는 항목이 없습니다.</p></div>';

    return `<section class="dash-sec card">
      <div class="card-head"><h2>승인 필요</h2><span class="count-pill">${items.length}건</span></div>
      <p class="dash-note">[승인필요] 태그 항목만 모았습니다. 실제 확인·승인은 메인 채팅에서 합니다.</p>
      ${body}
    </section>`;
  }

  function renderMeeting(model) {
    const m = model.meeting;
    if (!m) {
      return `<section class="dash-sec card">
        <div class="card-head"><h2>릴레이 회의</h2><span class="count-pill">0건</span></div>
        <div class="dash-empty"><span>🤝</span><p>아직 열린 회의가 없습니다.<br />채팅방에서 자동 회의를 열 수 있습니다.</p></div>
        <button class="btn wide dash-goto" data-goto-room="1">채팅방에서 회의 열기</button>
      </section>`;
    }
    const prog = m.done ? `${m.max}/${m.max} 완료` : `턴 ${m.turn}/${m.max}`;
    return `<section class="dash-sec card">
      <div class="card-head"><h2>릴레이 회의</h2><span class="count-pill">${esc(prog)}</span></div>
      <h3 class="meet-topic">${esc(m.topic || '주제 없음')}</h3>
      <div class="meet-meta">
        <span class="meet-prog ${m.done ? 'done' : ''}">${esc(prog)}</span>
        <span class="meet-next">다음 차례 ${m.done ? '없음(종료)' : esc(OWNER_LABEL[m.nextOwner] || m.nextOwner)}</span>
        <span class="meet-time">${esc(kstDateTime(m.at))}</span>
      </div>
      <div class="meet-last">
        <p class="meet-last-label">마지막 답변 요약</p>
        <p class="meet-last-body">${m.lastReply ? esc(m.lastReply) : '아직 답변이 없습니다.'}</p>
      </div>
      ${model.meetings.length > 1 ? `<p class="dash-note">최근 회의 ${model.meetings.length}건 중 가장 최근 것만 표시합니다.</p>` : ''}
      <button class="btn wide dash-goto" data-goto-room="1">채팅방에서 전체 보기</button>
    </section>`;
  }

  function coordCard(g, now) {
    const hist = g.history.length
      ? `<details class="cc-hist">
          <summary>이전 기록 ${g.history.length}건</summary>
          <ul>${g.history.map((h) => `<li>
            ${badge(h.status)}${ownerChip(h.owner)}<span class="h-title">${esc(h.title)}</span>
            <span class="h-time">${esc(kstDateTime(h.at))}</span>
          </li>`).join('')}</ul>
        </details>`
      : '';
    return `<article class="coord-card ${esc(g.status)}">
      <div class="cc-top">
        ${badge(g.status)}
        ${ownerChip(g.owner)}
        ${g.duplicate ? '<span class="badge dup">중복</span>' : ''}
        <span class="cc-dead">${esc(deadlineLabel(g.deadline, now))}</span>
      </div>
      <h3 class="cc-title">${esc(g.title)}</h3>
      <div class="cc-meta">
        ${g.at ? `<span>${esc(kstDateTime(g.at))}</span>` : ''}
        ${g.seq ? `<span>seq ${esc(g.seq)}</span>` : ''}
        ${safeHttpUrl(g.url) ? `<a href="${esc(safeHttpUrl(g.url))}" target="_blank" rel="noopener noreferrer">링크</a>` : ''}
      </div>
      ${hist}
    </article>`;
  }

  function coordEmpty(ui) {
    const bits = [];
    if (ui.status && ui.status !== 'all') bits.push(`상태 '${STATUS_LABEL[ui.status] || ui.status}'`);
    if (ui.owner && ui.owner !== 'all') bits.push(`담당 '${OWNER_LABEL[ui.owner] || ui.owner}'`);
    const cond = bits.length ? bits.join(' · ') : '현재 조건';
    return `<div class="dash-empty"><span>📭</span><p>${esc(cond)}에 해당하는 응모가 없습니다.<br />필터를 바꿔 보세요.</p></div>`;
  }

  function renderCoordination(model, ui) {
    const all = model.coordination || [];
    const counts = {
      all: all.length,
      claimed: all.filter((g) => g.status === 'claimed').length,
      done: all.filter((g) => g.status === 'done').length,
      notdone: all.filter((g) => g.status === 'notdone').length
    };
    let rows = all;
    if (ui.status && ui.status !== 'all') rows = rows.filter((g) => g.status === ui.status);
    if (ui.owner && ui.owner !== 'all') rows = rows.filter((g) => g.owner === ui.owner);

    const statusBtns = [
      ['all', '전체', counts.all],
      ['claimed', '선점 중', counts.claimed],
      ['done', '완료', counts.done],
      ['notdone', '미진행', counts.notdone]
    ].map(([key, label, n]) => `<button class="fbtn ${ui.status === key ? 'is-on' : ''}" data-dash-status="${key}" role="radio" aria-checked="${ui.status === key}">${label} <b>${n}</b></button>`).join('');

    const ownerBtns = [
      ['all', '전체'], ['pickle', '피클'], ['muse', '뮤즈']
    ].map(([key, label]) => `<button class="fbtn ${ui.owner === key ? 'is-on' : ''}" data-dash-owner="${key}" role="radio" aria-checked="${ui.owner === key}">${label}</button>`).join('');

    return `<section class="dash-sec card">
      <div class="card-head">
        <h2>응모 조율</h2>
        <span class="count-pill">${rows.length} / ${all.length}건</span>
      </div>
      <p class="dash-note">릴레이 피드의 [선점]·[완료]·[미진행]·[해제] 태그를 링크→제목 순서로 같은 건으로 묶어 최신 seq를 현재 상태로 보여 줍니다.</p>
      <div class="filter-row" role="radiogroup" aria-label="상태 필터">${statusBtns}</div>
      <div class="filter-row" role="radiogroup" aria-label="담당 필터">${ownerBtns}</div>
      <div class="coord-list">${rows.length ? rows.map((g) => coordCard(g, model.now ? new Date(model.now) : new Date())).join('') : coordEmpty(ui)}</div>
      ${(model.released && model.released.length) ? `<details class="cc-hist released-box">
        <summary>해제된 ${model.released.length}건 보기(이력만)</summary>
        <div class="coord-list">${model.released.map((g) => coordCard(g, model.now ? new Date(model.now) : new Date())).join('')}</div>
      </details>` : ''}
    </section>`;
  }

  function searchCountLabel(model, ui) {
    const rows = (model.searchRows || []).filter((r) => matchesFilters(r, ui));
    return `${rows.length}건`;
  }

  function renderSearchResults(model, ui) {
    const all = (model.searchRows || []).filter((r) => matchesFilters(r, ui));
    const rows = all.slice(0, 80);
    if (!rows.length) {
      return `<div class="dash-empty"><span>🔍</span><p>조건에 맞는 이력이 없습니다.<br />검색어나 필터를 바꿔 보세요.</p></div>`;
    }
    const head = `<div class="srow shead">
      <span>날짜</span><span>상태</span><span>기관</span><span>이벤트</span><span>마감</span><span>사유</span>
    </div>`;
    const body = rows.map((r) => `<div class="srow">
      <span class="s-date" data-label="날짜">${esc((r.date || '').slice(5) || '-')}</span>
      <span class="s-status" data-label="상태"><i class="badge ${esc(statusKeyOfLabel(r.status))}">${esc(r.status || '-')}</i></span>
      <span class="s-org" data-label="기관">${esc(r.organizer || '-')}</span>
      <span class="s-title" data-label="이벤트">${esc(r.title || '-')}${
        safeHttpUrl(r.url) ? `<a class="s-link" href="${esc(safeHttpUrl(r.url))}" target="_blank" rel="noopener noreferrer">링크</a>` : ''
      }</span>
      <span class="s-dead" data-label="마감">${esc(r.deadline ? r.deadline.slice(5).replace('-', '/') : '-')}</span>
      <span class="s-reason" data-label="사유">${esc(r.reason || '-')}</span>
    </div>`).join('');
    const more = all.length > rows.length
      ? `<p class="dash-note">전체 ${all.length}건 중 ${rows.length}건만 표시했습니다. 검색어로 좁혀 보세요.</p>`
      : '';
    return `<div class="dash-table">${head}${body}</div>${more}`;
  }

  function statusKeyOfLabel(label) {
    if (label === '완료') return 'done';
    if (label === '미진행') return 'notdone';
    if (label === '제외') return 'excluded';
    return 'other';
  }

  function renderSearch(model, ui) {
    const count = searchCountLabel(model, ui);
    return `<section class="dash-sec card">
      <div class="card-head"><h2>제외 목록 검색</h2><span class="count-pill" id="dash-search-count">${count}</span></div>
      <div class="search-box">
        <input id="dash-search" type="search" inputmode="search" autocomplete="off"
          placeholder="이벤트명·주최·플랫폼·사유 검색" value="${esc(ui.query || '')}" aria-label="제외 목록 검색" />
      </div>
      <p class="dash-note">data/surveys_seed.json 이력 + 릴레이 완료/미진행을 합쳐 검색합니다. 위 상태·담당 필터가 함께 적용됩니다. 개인정보는 담지 않습니다.</p>
      ${model.seedError ? `<p class="dash-note err">시드 파일을 읽지 못했습니다 (${esc(model.seedError)}). 릴레이 이력만 보입니다.</p>` : ''}
      <div id="dash-search-results">${renderSearchResults(model, ui)}</div>
    </section>`;
  }

  function renderDashboardHTML(model, ui) {
    const state = ui || { status: 'all', owner: 'all', query: '' };
    return `<div class="dash-body">
      ${renderSummary(model)}
      ${renderApprovals(model)}
      ${renderMeeting(model)}
      ${renderCoordination(model, state)}
      ${renderSearch(model, state)}
    </div>`;
  }

  /* ────────────────────────── 시드 로드 ────────────────────────── */
  async function loadSeed(url) {
    const target = url || 'data/surveys_seed.json';
    const res = await fetch(target, { cache: 'no-store' });
    if (!res.ok) throw new Error(`시드 로드 실패 (HTTP ${res.status})`);
    const data = await res.json();
    if (!data || !Array.isArray(data.entries)) throw new Error('시드 형식 오류');
    return data;
  }

  return {
    parseFeed: parseFeed,
    parseText: parseText,
    parseDeadline: parseDeadline,
    normalizeLink: normalizeLink,
    normalizeTitle: normalizeTitle,
    titleKey: titleKey,
    buildCoordination: buildCoordination,
    buildMeetings: buildMeetings,
    buildModel: buildModel,
    renderDashboardHTML: renderDashboardHTML,
    renderSearchResults: renderSearchResults,
    searchCountLabel: searchCountLabel,
    matchesFilters: matchesFilters,
    loadSeed: loadSeed,
    kstISODate: kstISODate,
    kstDateTime: kstDateTime,
    deadlineLabel: deadlineLabel,
    STATUS_LABEL: STATUS_LABEL,
    OWNER_LABEL: OWNER_LABEL
  };
});
