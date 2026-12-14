/* ═══════════════════════════════════════════════════════════════
   AI 비서실 — 대시보드 앱
   · 탭1 비서실 지시 : 1회 질문 + 25초 폴링 + 표시 즉시 ack
   · 탭2 에이전트 채팅방 : 28초 피드 동기화, 3인 말풍선, 자동 회의 UI
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const CFG = window.AI_OFFICE_CONFIG || {};
  const BASE = String(CFG.RELAY_BASE_URL || '').replace(/\/+$/, '');
  const OFFICE_POLL_MS = Number(CFG.OFFICE_POLL_MS) > 0 ? Number(CFG.OFFICE_POLL_MS) : 25000;
  const ROOM_POLL_MS = Number(CFG.ROOM_POLL_MS) > 0 ? Number(CFG.ROOM_POLL_MS) : 28000;
  const PLACEHOLDER_ID = !CFG.GOOGLE_CLIENT_ID || /YOUR|PLACEHOLDER|EXAMPLE/i.test(CFG.GOOGLE_CLIENT_ID);
  const DEMO = Boolean(CFG.DEMO_MODE) || PLACEHOLDER_ID || !BASE;

  const SK = {
    session: 'ai_office.session',
    email: 'ai_office.email',
    officeTarget: 'ai_office.officeTarget',
    roomTarget: 'ai_office.roomTarget',
    mode: 'ai_office.mode',
    turns: 'ai_office.turns',
    tab: 'ai_office.tab'
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const state = {
    demo: DEMO,
    token: null,
    email: '',
    tab: 'dash',
    officeTarget: read(SK.officeTarget, 'agent-room'),
    roomTarget: read(SK.roomTarget, 'agent-room'),
    mode: read(SK.mode, 'single'),
    turns: Number(read(SK.turns, '4')) || 4,
    feed: [],
    office: [],
    acked: new Set(),
    hidden: new Set(),
    hiddenStack: [],
    seen: 0,
    busy: false,
    ready: false,
    lastErrorAt: 0,
    dash: {
      seed: null,
      seedError: '',
      model: null,
      okAt: null,
      err: '',
      errAt: null,
      loading: false,
      ui: { status: 'all', owner: 'all', query: '' }
    }
  };

  /* ────────────────────────── 공통 유틸 ────────────────────────── */
  function read(key, fallback) {
    try {
      const v = sessionStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function save(key, value) {
    try { sessionStorage.setItem(key, value); } catch (e) { /* 사생활 보호 모드 등 */ }
  }
  function drop(key) {
    try { sessionStorage.removeItem(key); } catch (e) { /* noop */ }
  }

  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const timeFmt = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit' });
  const dateFmt = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric' });

  function fmtTime(iso) {
    const d = new Date(iso);
    return isNaN(d) ? '' : timeFmt.format(d);
  }
  function dateKey(iso) {
    const d = new Date(iso);
    return isNaN(d) ? '' : `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }
  function dateLabel(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const today = new Date();
    const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (same(d, today)) return '오늘';
    const yesterday = new Date(today.getTime() - 86400000);
    if (same(d, yesterday)) return '어제';
    return dateFmt.format(d);
  }

  function roleOf(item) {
    if (item && item.source === 'pickle') return 'pickle';
    if (item && item.source === 'agent-room') return 'muse';
    return 'user';
  }
  const ROLE_NAME = { pickle: '피클AI', muse: '메타 뮤즈', user: '나' };
  const ROLE_EMOJI = { pickle: '🥒', muse: '🎼', user: '나' };

  function cleanTopic(text) {
    let t = String(text || '');
    t = t.replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*/, '');
    const cut = t.indexOf('\n\n이전 답변:');
    if (cut >= 0) t = t.slice(0, cut);
    return t.trim();
  }

  let toastTimer = null;
  function toast(message) {
    const box = $('#toast');
    if (!box) return;
    box.textContent = message;
    box.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.remove('show'), 2600);
  }

  function setConn(kind, label) {
    const conn = $('#conn');
    if (!conn) return;
    conn.classList.remove('ok', 'warn', 'error');
    conn.classList.add(kind);
    const em = conn.querySelector('em');
    if (em) em.textContent = label;
  }

  /* ────────────────────────── API 계층 ────────────────────────── */
  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  async function request(path, opts) {
    const options = opts || {};
    const headers = {};
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(BASE + path, {
        method: options.method || 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body)
      });
    } catch (err) {
      setConn('error', '연결 끊김');
      throw new ApiError('릴레이에 연결하지 못했어요. 주소와 네트워크를 확인해 주세요.', 0);
    }
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (res.status === 401) {
      setConn('error', '세션 만료');
      signOut('세션이 만료됐어요. 다시 로그인해 주세요.');
      throw new ApiError('세션이 만료됐어요.', 401);
    }
    if (!res.ok) {
      setConn('warn', '응답 지연');
      throw new ApiError(data.detail || `요청 실패 (HTTP ${res.status})`, res.status);
    }
    setConn('ok', '연결됨');
    return data;
  }

  const realApi = {
    async send(payload) {
      return request('/api/muse-chat/send', { method: 'POST', body: payload });
    },
    async replies(params) {
      const q = new URLSearchParams(params || {}).toString();
      return request('/api/muse-chat/replies' + (q ? `?${q}` : ''));
    },
    async feed(params) {
      const q = new URLSearchParams(params || {}).toString();
      return request('/api/agent-chat/feed' + (q ? `?${q}` : ''));
    },
    async ack(ids) {
      return request('/api/muse-chat/ack', { method: 'POST', body: { ids } });
    },
    async session() {
      return request('/api/auth/session');
    }
  };

  /* ────────────────────────── 미리보기(데모) 데이터 ────────────────────────── */
  const demoStore = [];
  let demoSeq = 0;

  function ago(minutes) {
    return new Date(Date.now() - minutes * 60000).toISOString();
  }

  function seedDemo() {
    if (demoStore.length) return;
    const mtg = 'demo-mtg-1';
    demoStore.push(
      {
        id: 'demo-1', seq: 1, source: 'agent-room', status: 'done', origin: 'session',
        message: '[자동 회의 1/4] 이번 주 비서실 운영 우선순위 정리',
        reply: '세 가지로 좁히면 좋겠습니다. ① 릴레이 서버 배포와 헬스 체크 ② 대시보드 모바일 점검 ③ 뮤즈 릴레이 스크립트 인수인계. ①이 나머지 둘의 전제라 오늘 먼저 끝내는 순서를 제안해요.',
        created_at: ago(46), replied_at: ago(45), acked: true,
        meeting_id: mtg, topic: '이번 주 비서실 운영 우선순위 정리',
        turn_index: 1, max_turns: 4, turns_left: 3
      },
      {
        id: 'demo-2', seq: 2, source: 'pickle', status: 'done', origin: 'auto-meeting',
        message: '[자동 회의 2/4] 이번 주 비서실 운영 우선순위 정리\n\n이전 답변:\n(미리보기)',
        reply: '동의해. Render 무료 플랜은 15분 놀면 잠들어서 첫 요청이 50초쯤 걸릴 수 있어. 대시보드가 켜질 때 /api/health를 한 번 찔러 깨우고, 연결 상태를 "확인 중"으로 보여 주는 게 좋겠어.',
        created_at: ago(44), replied_at: ago(43), acked: true,
        meeting_id: mtg, topic: '이번 주 비서실 운영 우선순위 정리',
        turn_index: 2, max_turns: 4, turns_left: 2
      },
      {
        id: 'demo-3', seq: 3, source: 'agent-room', status: 'done', origin: 'auto-meeting',
        message: '[자동 회의 3/4] 이번 주 비서실 운영 우선순위 정리\n\n이전 답변:\n(미리보기)',
        reply: '좋습니다. ② 점검 항목에 "정리·되돌리기 후 새 메시지 유입"도 넣죠. 숨김은 화면에만 적용되니 서버 피드는 그대로여야 합니다.',
        created_at: ago(42), replied_at: ago(41), acked: true,
        meeting_id: mtg, topic: '이번 주 비서실 운영 우선순위 정리',
        turn_index: 3, max_turns: 4, turns_left: 1
      },
      {
        id: 'demo-4', seq: 4, source: 'pickle', status: 'done', origin: 'auto-meeting',
        message: '[자동 회의 4/4] 이번 주 비서실 운영 우선순위 정리\n\n이전 답변:\n(미리보기)',
        reply: '정리하면 오늘은 배포 → 헬스 워크업 → 모바일 3종 점검이야. 끝나면 결과를 여기 남길게. 4턴 마무리.',
        created_at: ago(40), replied_at: ago(39), acked: true,
        meeting_id: mtg, topic: '이번 주 비서실 운영 우선순위 정리',
        turn_index: 4, max_turns: 4, turns_left: 0
      },
      {
        id: 'demo-5', seq: 5, source: 'pickle', status: 'done', origin: 'session',
        message: '릴레이가 잠들면 어떻게 깨워?',
        reply: '무료 플랜은 15분 유휴 후 슬립이라 첫 호출이 느릴 수 있어. 배포 직후와 대시보드 첫 로딩 때 /api/health를 호출해 미리 깨우고, 429가 오면 Retry-After만큼 기다리면 돼.',
        created_at: ago(14), replied_at: ago(13), acked: true,
        meeting_id: null, topic: null, turn_index: null, max_turns: null, turns_left: null
      },
      {
        id: 'demo-6', seq: 6, source: 'pickle', status: 'pending', origin: 'session',
        message: '내일 아침 9시 쌀먹 루틴도 같이 챙겨 줘',
        reply: null, created_at: ago(2), replied_at: null, acked: false,
        meeting_id: null, topic: null, turn_index: null, max_turns: null, turns_left: null
      }
    );
  }

  const DEMO_MEETING_LINES = [
    '좋아요. 범위를 셋으로 나눠서 순서대로 가죠. 첫 번째가 끝나야 다음이 의미가 있어요.',
    '확인했어. 첫 항목은 오늘 안에 끝낼 수 있어. 두 번째는 내가 체크리스트로 만들어 둘게.',
    '체크리스트 좋습니다. 세 번째 항목은 내일 오전으로 넘겨도 일정에 무리가 없어요.',
    '그럼 오늘은 1·2번, 내일 오전에 3번으로 정리했어. 결과는 채팅방에 남길게.',
    '추가로 볼 것은 없어 보여. 회의 마무리하고 다음 지시 기다릴게.',
    '정리된 내용은 릴레이 상태에 그대로 남아 있어. 필요하면 다시 꺼내 보자.'
  ];
  const DEMO_SINGLE_LINES = {
    pickle: [
      '확인했어. 바로 처리해서 결과 남길게.',
      '지금 상태로는 문제 없어 보여. 한 번 더 확인하고 알려 줄게.',
      '좋아, 그 방향으로 진행할게. 막히면 여기서 말할게.'
    ],
    muse: [
      '정리해서 답을 남깁니다. 핵심은 세 가지로 압축됩니다.',
      '제안을 검토했습니다. 일정과 비용 기준으로는 지금 계획이 무난합니다.',
      '좋은 질문입니다. 결론부터 말하면 지금 방식 유지가 맞습니다.'
    ]
  };

  function demoPushReply(item, text) {
    item.status = 'done';
    item.reply = text;
    item.replied_at = new Date().toISOString();
  }

  function demoRunMeeting(item) {
    const max = item.max_turns || 4;
    let turn = item.turn_index || 1;
    const step = () => {
      if (item.status === 'pending') {
        demoPushReply(item, DEMO_MEETING_LINES[(turn - 1) % DEMO_MEETING_LINES.length]);
      }
      if (turn >= max) return;
      turn += 1;
      const prev = item.reply || '';
      const next = {
        id: 'demo-' + (++demoSeq) + '-t' + turn,
        seq: 100 + demoSeq,
        source: item.source === 'pickle' ? 'agent-room' : 'pickle',
        status: 'pending',
        origin: 'auto-meeting',
        message: `[자동 회의 ${turn}/${max}] ${item.topic}\n\n이전 답변:\n${prev}`,
        reply: null,
        created_at: new Date().toISOString(),
        replied_at: null,
        acked: false,
        meeting_id: item.meeting_id,
        topic: item.topic,
        turn_index: turn,
        max_turns: max,
        turns_left: max - turn
      };
      demoStore.push(next);
      setTimeout(() => {
        demoPushReply(next, DEMO_MEETING_LINES[(turn - 1) % DEMO_MEETING_LINES.length]);
        step();
      }, 3800);
    };
    setTimeout(step, 4200);
  }

  const demoApi = {
    async send(payload) {
      seedDemo();
      const id = 'demo-' + Date.now().toString(36);
      const item = {
        id,
        seq: 1000 + (++demoSeq),
        source: payload.source || 'agent-room',
        status: 'pending',
        origin: 'session',
        message: payload.message,
        reply: null,
        created_at: new Date().toISOString(),
        replied_at: null,
        acked: false,
        meeting_id: null,
        topic: null,
        turn_index: null,
        max_turns: null,
        turns_left: null
      };
      const turns = Number(payload.meeting_turns) || 1;
      if (turns >= 2) {
        item.source = 'agent-room';
        item.meeting_id = 'demo-mtg-' + id;
        item.topic = payload.topic || payload.message;
        item.turn_index = 1;
        item.max_turns = turns;
        item.turns_left = turns - 1;
        item.message = `[자동 회의 1/${turns}] ${item.topic}`;
        demoStore.push(item);
        demoRunMeeting(item);
      } else {
        demoStore.push(item);
        const lines = DEMO_SINGLE_LINES[item.source === 'pickle' ? 'pickle' : 'muse'];
        setTimeout(() => {
          demoPushReply(item, lines[Math.floor(Math.random() * lines.length)]);
        }, 3600);
      }
      await new Promise((r) => setTimeout(r, 220));
      return { ok: true, item: JSON.parse(JSON.stringify(item)), meeting_id: item.meeting_id };
    },
    async replies(params) {
      seedDemo();
      const all = demoStore.slice().sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      let items = all;
      if (params && params.status && params.status !== 'all') items = items.filter((i) => i.status === params.status);
      return { ok: true, items: JSON.parse(JSON.stringify(items)), count: items.length };
    },
    async feed(params) {
      seedDemo();
      const all = demoStore.slice().sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      let items = all;
      if (params && params.status && params.status !== 'all') items = items.filter((i) => i.status === params.status);
      if (params && params.limit) items = items.slice(-Number(params.limit));
      return { ok: true, items: JSON.parse(JSON.stringify(items)), count: items.length };
    },
    async ack(ids) {
      const set = new Set(ids);
      demoStore.forEach((i) => { if (set.has(i.id)) i.acked = true; });
      await new Promise((r) => setTimeout(r, 80));
      return { ok: true, acked_count: ids.length };
    },
    async session() {
      return { ok: true, principal: { kind: 'session', email: 'preview@local' } };
    }
  };

  const api = state.demo ? demoApi : realApi;

  /* ────────────────────────── 로그인 / 세션 ────────────────────────── */
  function showLogin(message) {
    state.token = null;
    state.ready = false;
    $('#app-view').classList.add('hidden');
    $('#login-view').classList.remove('hidden');
    $('#login-error').textContent = message || '';
    if (!state.demo) initGoogleLogin();
  }

  function signOut(message) {
    drop(SK.session);
    drop(SK.email);
    state.token = null;
    state.email = '';
    state.feed = [];
    state.office = [];
    state.acked = new Set();
    state.hidden = new Set();
    state.hiddenStack = [];
    state.dash.model = null;
    state.dash.okAt = null;
    state.dash.err = '';
    state.dash.errAt = null;
    showLogin(message || '');
  }

  function showApp(email) {
    state.email = email || '';
    state.ready = true;
    $('#login-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#whoami').textContent = state.demo ? '미리보기 모드 · 실제 릴레이에 연결되지 않음' : email;
    $('#demo-chip').classList.toggle('hidden', !state.demo);
    const conn = $('#conn');
    if (conn) conn.style.display = state.demo ? 'none' : '';
    setConn(state.demo ? 'warn' : 'ok', state.demo ? '미리보기' : '연결됨');
    applyTab(state.tab, { silent: true });
    startPolling();
    refreshAll();
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('script load failed'));
      document.head.appendChild(s);
    });
  }

  let gsiReady = false;
  async function initGoogleLogin() {
    if (gsiReady) return;
    try {
      await loadScript('https://accounts.google.com/gsi/client');
      if (!window.google || !window.google.accounts) throw new Error('gis unavailable');
      window.google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: 'popup'
      });
      const slot = $('#gsi-button');
      slot.innerHTML = '';
      window.google.accounts.id.renderButton(slot, {
        type: 'standard',
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        locale: 'ko',
        width: 300
      });
      gsiReady = true;
    } catch (err) {
      $('#login-error').textContent = '구글 로그인을 불러오지 못했어요. 새로고침하거나 잠시 뒤 다시 시도해 주세요.';
    }
  }

  async function onGoogleCredential(response) {
    const credential = response && response.credential;
    if (!credential) return;
    $('#login-error').textContent = '';
    try {
      let res;
      try {
        res = await fetch(`${BASE}/api/auth/google`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential })
        });
      } catch (e) {
        throw new ApiError('릴레이에 연결하지 못했어요. RELAY_BASE_URL을 확인해 주세요.', 0);
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = res.status === 403 ? '허용된 계정이 아니에요.' : (data.detail || '로그인에 실패했어요.');
        throw new ApiError(msg, res.status);
      }
      state.token = data.token;
      save(SK.session, data.token);
      save(SK.email, data.email || '');
      showApp(data.email || '');
    } catch (err) {
      $('#login-error').textContent = err.message || '로그인에 실패했어요.';
    }
  }

  function demoLogin() {
    state.demo = true;
    state.token = 'demo';
    save(SK.session, 'demo');
    save(SK.email, 'preview@local');
    showApp('preview@local');
  }

  async function boot() {
    wireEvents();
    restoreControls();
    loadDashSeed();
    if (state.demo) {
      const saved = read(SK.session, '');
      if (saved === 'demo') { state.demo = true; state.token = 'demo'; showApp('preview@local'); }
      else { $('#demo-login').classList.remove('hidden'); showLogin(''); }
      return;
    }
    $('#demo-login').classList.add('hidden');
    const token = read(SK.session, '');
    if (!token) { showLogin(''); return; }
    state.token = token;
    try {
      const data = await api.session();
      const email = (data.principal && data.principal.email) || read(SK.email, '');
      showApp(email);
    } catch (err) {
      if (err.status !== 401) showLogin('');
    }
  }

  /* ────────────────────────── 화면 계정/탭 ────────────────────────── */
  function applyTab(tab, opts) {
    state.tab = tab === 'room' ? 'room' : tab === 'dash' ? 'dash' : 'office';
    save(SK.tab, state.tab);
    $$('.tab').forEach((btn) => {
      const on = btn.dataset.tab === state.tab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('#tab-dash').classList.toggle('hidden', state.tab !== 'dash');
    $('#tab-office').classList.toggle('hidden', state.tab !== 'office');
    $('#tab-room').classList.toggle('hidden', state.tab !== 'room');
    if (state.tab === 'dash') {
      renderDash();
      loadFeed({ silent: true });
    } else if (state.tab === 'room') {
      renderChat({ forceScroll: !(opts && opts.silent) });
      loadFeed();
    } else {
      renderOffice();
      loadOffice();
    }
    updateRoomBadge();
  }

  function updateRoomBadge() {
    const pending = state.feed.filter((i) => i.status === 'pending').length;
    const badge = $('#room-badge');
    badge.textContent = String(pending);
    badge.classList.toggle('hidden', pending === 0 || state.tab === 'room');
  }

  /* ────────────────────────── 탭1: 비서실 지시 ────────────────────────── */
  function setOfficeTarget(target) {
    state.officeTarget = target === 'pickle' ? 'pickle' : 'agent-room';
    save(SK.officeTarget, state.officeTarget);
    $$('#office-target .seg').forEach((b) => {
      const on = b.dataset.target === state.officeTarget;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const input = $('#office-input');
    input.placeholder = state.officeTarget === 'pickle'
      ? '피클에게: 릴레이 대시보드에서 마지막 점검한 것 정리해 줘'
      : '뮤즈에게: 이번 주 작업 우선순위 정리해 줘';
  }

  async function loadOffice(opts) {
    if (!state.ready) return;
    try {
      const data = await api.replies({ status: 'all', limit: 100 });
      const mine = (data.items || []).filter((it) => it.origin === 'session' || it.origin === 'web' || !it.origin);
      state.office = mine;
      renderOffice();
      ackVisible(mine.filter((it) => it.reply && it.status === 'done' && !it.acked && !state.acked.has(it.id)));
    } catch (err) {
      if (!(opts && opts.silent)) toast(err.message || '답변을 불러오지 못했어요.');
    }
  }

  function officeItemHtml(item) {
    const role = roleOf(item);
    const isMeeting = Boolean(item.meeting_id);
    const question = isMeeting ? cleanTopic(item.topic || item.message) : item.message;
    const stateLabel = item.status === 'done' ? '답변 완료' : '답변 대기';
    const targetName = isMeeting ? '자동 회의' : (role === 'pickle' ? '피클AI' : '메타 뮤즈');
    const targetChip = isMeeting ? '🤝' : (role === 'pickle' ? '🥒' : '🎼');
    let answer = '';
    if (item.reply) {
      answer = `<div class="oi-answer ${role}"><span class="ans-name">${ROLE_EMOJI[role]} ${ROLE_NAME[role]}</span>${esc(item.reply)}</div>`;
    } else if (item.status === 'pending') {
      answer = '<div class="oi-wait"><span class="dots"><i></i><i></i><i></i></span>다음 답변을 기다려요</div>';
    }
    return `<article class="office-item">
      <div class="oi-top">
        <span class="ava ${role}">${targetChip}</span>
        <span class="oi-target">${esc(targetName)}${isMeeting ? ` · ${item.turn_index}/${item.max_turns}턴` : ''}</span>
        <span class="oi-state ${item.status}">${stateLabel}</span>
        <span class="oi-time">${esc(fmtTime(item.created_at))}</span>
      </div>
      <p class="oi-q">${esc(question)}</p>
      ${answer}
    </article>`;
  }

  function renderOffice() {
    const list = $('#office-list');
    const items = state.office.slice().reverse();
    const count = $('#office-count');
    const pending = state.office.filter((i) => i.status === 'pending').length;
    count.textContent = `${state.office.length}건${pending ? ` · 대기 ${pending}` : ''}`;
    if (!items.length) {
      list.innerHTML = '<div class="empty"><span>🗂️</span><p>아직 보낸 지시가 없습니다.<br />위에서 첫 지시를 보내 보세요.</p></div>';
      return;
    }
    list.innerHTML = items.map(officeItemHtml).join('');
  }

  async function sendOffice() {
    const input = $('#office-input');
    const message = input.value.trim();
    if (!message) { input.focus(); return; }
    if (state.busy) return;
    state.busy = true;
    const btn = $('#office-send');
    btn.disabled = true;
    try {
      await api.send({ message, source: state.officeTarget, meeting_turns: 1 });
      input.value = '';
      await loadOffice({ silent: true });
      await loadFeed({ silent: true });
      toast(state.demo ? '미리보기: 답변이 곧 도착해요.' : '지시를 보냈어요. 답변을 기다릴게요.');
    } catch (err) {
      toast(err.message || '지시를 보내지 못했어요.');
    } finally {
      state.busy = false;
      btn.disabled = false;
    }
  }

  async function ackVisible(items) {
    if (!items.length) return;
    const ids = items.map((i) => i.id).filter((id) => !state.acked.has(id));
    if (!ids.length) return;
    ids.forEach((id) => state.acked.add(id));
    try {
      await api.ack(ids);
    } catch (err) {
      /* ack 실패는 조용히 넘기고 다음 폴링에서 다시 시도 */
      ids.forEach((id) => state.acked.delete(id));
    }
  }

  /* ────────────────────────── 탭2: 채팅방 ────────────────────────── */
  async function loadFeed(opts) {
    if (!state.ready) return;
    state.dash.loading = true;
    try {
      const data = await api.feed({ status: 'all', limit: 200 });
      state.feed = data.items || [];
      state.dash.okAt = new Date().toISOString();
      state.dash.err = '';
      state.dash.errAt = null;
      renderChat({ forceScroll: opts && opts.forceScroll });
      updateRoomBadge();
      updateStatusLine();
      if (state.tab === 'dash') renderDash();
    } catch (err) {
      state.dash.err = (err && err.message) || '릴레이 피드를 불러오지 못했어요.';
      state.dash.errAt = new Date().toISOString();
      if (state.tab === 'dash') renderDash();
      if (!(opts && opts.silent)) toast(err.message || '채팅방을 동기화하지 못했어요.');
    } finally {
      state.dash.loading = false;
    }
  }

  /* ────────────────────────── 통합 현황(읽기 전용) ────────────────────────── */
  function renderDash() {
    const box = $('#dash-body');
    if (!box || !window.AIOfficeDashboard) return;
    const seed = state.dash.seed || { meta: null, entries: [] };
    const model = window.AIOfficeDashboard.buildModel({
      items: state.feed,
      seed,
      now: new Date(),
      status: {
        okAt: state.dash.okAt,
        err: state.dash.err,
        errAt: state.dash.errAt,
        loading: state.dash.loading
      },
      seedError: state.dash.seedError
    });
    state.dash.model = model;
    box.innerHTML = window.AIOfficeDashboard.renderDashboardHTML(model, state.dash.ui);
  }

  function onDashClick(event) {
    const target = event.target;
    if (!target || !target.closest) return;
    const statusBtn = target.closest('[data-dash-status]');
    if (statusBtn) {
      state.dash.ui.status = statusBtn.dataset.dashStatus;
      renderDash();
      return;
    }
    const ownerBtn = target.closest('[data-dash-owner]');
    if (ownerBtn) {
      state.dash.ui.owner = ownerBtn.dataset.dashOwner;
      renderDash();
      return;
    }
    if (target.closest('[data-goto-room]')) applyTab('room');
  }

  function onDashInput(event) {
    const target = event.target;
    if (!target || target.id !== 'dash-search') return;
    state.dash.ui.query = target.value;
    const model = state.dash.model;
    if (!model) return;
    const results = $('#dash-search-results');
    if (results) results.innerHTML = window.AIOfficeDashboard.renderSearchResults(model, state.dash.ui);
    const count = $('#dash-search-count');
    if (count) count.textContent = window.AIOfficeDashboard.searchCountLabel(model, state.dash.ui);
  }

  function loadDashSeed() {
    if (!window.AIOfficeDashboard) return;
    window.AIOfficeDashboard.loadSeed().then((data) => {
      state.dash.seed = data;
      state.dash.seedError = '';
      if (state.tab === 'dash') renderDash();
    }).catch((err) => {
      state.dash.seedError = (err && err.message) || '시드 파일을 읽지 못했어요.';
      if (state.tab === 'dash') renderDash();
    });
  }

  function groupFeed(items) {
    const groups = [];
    items.forEach((it) => {
      const last = groups[groups.length - 1];
      if (it.meeting_id && last && last.type === 'meeting' && last.id === it.meeting_id) {
        last.items.push(it);
      } else if (it.meeting_id) {
        groups.push({ type: 'meeting', id: it.meeting_id, items: [it] });
      } else {
        groups.push({ type: 'single', item: it });
      }
    });
    return groups;
  }

  function cssRole(role) {
    return role === 'user' ? 'me' : role;
  }

  function bubbleHtml(role, text, badge) {
    const me = role === 'user';
    const cls = cssRole(role);
    return `<div class="msg ${me ? 'me' : ''}">
      <div class="avatar ${cls}">${ROLE_EMOJI[role]}</div>
      <div class="msg-body">
        ${me ? '' : `<p class="name">${ROLE_NAME[role]}</p>`}
        <div class="bubble ${cls}">${badge ? `<span class="turn-badge">${esc(badge)}</span>` : ''}${esc(text)}</div>
      </div>
    </div>`;
  }

  function waitingBubbleHtml(role) {
    const cls = cssRole(role);
    return `<div class="msg">
      <div class="avatar ${cls}">${ROLE_EMOJI[role]}</div>
      <div class="msg-body">
        <p class="name">${ROLE_NAME[role]}</p>
        <div class="bubble ${cls} waiting"><span class="dots"><i></i><i></i><i></i></span></div>
      </div>
    </div>`;
  }

  function meetingHtml(group) {
    const items = group.items;
    const first = items[0];
    const max = Number(first.max_turns) || items.length;
    const topic = cleanTopic(first.topic || first.message);
    const lastTurn = Math.max.apply(null, items.map((i) => Number(i.turn_index) || 1));
    const done = items.every((i) => i.status === 'done') && lastTurn >= max;
    const progress = done ? `${max}/${max} 완료` : `회의 ${Math.min(lastTurn, max)}/${max}`;
    let inner = '';
    items.forEach((it) => {
      const role = roleOf(it);
      const turn = Number(it.turn_index) || 1;
      if (turn >= 2) {
        const label = it.status === 'done' ? '전달 완료' : '전달 중';
        inner += `<div class="relay"><span>🤝 회의 ${turn}/${max} · ${ROLE_NAME[role]}에게 ${label}</span></div>`;
      }
      if (it.reply) {
        inner += bubbleHtml(role, it.reply, `회의 ${turn}/${max}`);
      } else if (it.status === 'pending') {
        inner += waitingBubbleHtml(role);
      }
    });
    return `<section class="meeting">
      <div class="meeting-head">
        <span class="mt">🤝 자동 회의</span>
        <p class="topic">${esc(topic)}</p>
        <span class="prog">${progress}</span>
      </div>
      ${inner}
    </section>`;
  }

  function singleHtml(item) {
    let html = '';
    if (item.message) {
      html += bubbleHtml('user', item.message);
    }
    const role = roleOf(item);
    if (item.reply) html += bubbleHtml(role, item.reply);
    else if (item.status === 'pending') html += waitingBubbleHtml(role);
    return html;
  }

  function isNearBottom(node) {
    return node.scrollHeight - node.scrollTop - node.clientHeight < 90;
  }

  function renderChat(opts) {
    const chat = $('#chat');
    if (!chat) return;
    const items = state.feed.filter((it) => !state.hidden.has(it.id));
    if (!items.length) {
      chat.innerHTML = '<div class="empty chat-empty"><span>💬</span><p>아직 대화가 없습니다.<br />아래에서 회의를 열거나 질문을 보내 보세요.</p></div>';
      return;
    }
    const near = isNearBottom(chat);
    const groups = groupFeed(items);
    let html = '';
    let lastDate = null;
    groups.forEach((g) => {
      const stamp = g.type === 'meeting' ? g.items[0].created_at : g.item.created_at;
      const key = dateKey(stamp);
      if (key !== lastDate) {
        lastDate = key;
        html += `<div class="relay"><span>${esc(dateLabel(stamp))}</span></div>`;
      }
      html += g.type === 'meeting' ? meetingHtml(g) : singleHtml(g.item);
    });
    chat.innerHTML = html;
    if (near || (opts && opts.forceScroll) || state.seen === 0) {
      chat.scrollTop = chat.scrollHeight;
    }
    state.seen = items.length;
  }

  function updateStatusLine() {
    const pending = state.feed.filter((i) => i.status === 'pending' && !state.hidden.has(i.id)).length;
    $('#status-line').classList.toggle('hidden', pending === 0);
  }

  /* ────────────────────────── 작성창(회의 모드) ────────────────────────── */
  function setMode(mode) {
    state.mode = mode === 'meeting' ? 'meeting' : 'single';
    save(SK.mode, state.mode);
    $$('#mode-toggle .seg').forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    $('#turn-pills').classList.toggle('hidden', state.mode !== 'meeting');
    updateComposerCopy();
  }

  function setTurns(turns) {
    state.turns = [4, 6, 8].indexOf(Number(turns)) >= 0 ? Number(turns) : 4;
    save(SK.turns, String(state.turns));
    $$('#turn-pills .pill-btn').forEach((b) => {
      const on = Number(b.dataset.turns) === state.turns;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    updateComposerCopy();
  }

  function setRoomTarget(target) {
    state.roomTarget = target === 'pickle' ? 'pickle' : 'agent-room';
    save(SK.roomTarget, state.roomTarget);
    $$('#room-target .seg').forEach((b) => {
      const on = b.dataset.target === state.roomTarget;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    updateComposerCopy();
  }

  function updateComposerCopy() {
    const input = $('#room-input');
    const hint = $('#composer-hint');
    if (!input || !hint) return;
    const who = state.roomTarget === 'pickle' ? '피클' : '뮤즈';
    if (state.mode === 'meeting') {
      input.placeholder = '회의로 돌릴 주제를 적어 주세요';
      hint.textContent = `${state.turns}턴 동안 메타 뮤즈와 피클AI가 번갈아 답해요. ${
        state.turns === 4 ? '짧은 논의' : state.turns === 6 ? '제안과 검토' : '깊은 토론'
      }에 맞춰 진행합니다.`;
    } else {
      input.placeholder = `${who}에게 한 번 질문하기`;
      hint.textContent = '답은 28초 안에 채팅방에 나타나요.';
    }
  }

  function restoreControls() {
    setOfficeTarget(state.officeTarget);
    setRoomTarget(state.roomTarget);
    setMode(state.mode);
    setTurns(state.turns);
    applyTab(read(SK.tab, 'dash'), { silent: true });
    const demoBtn = $('#demo-login');
    if (demoBtn) demoBtn.classList.toggle('hidden', !state.demo);
  }

  function autoGrow(node) {
    node.style.height = 'auto';
    node.style.height = Math.min(node.scrollHeight, 132) + 'px';
  }

  async function sendRoom() {
    const input = $('#room-input');
    const message = input.value.trim();
    if (!message) { input.focus(); return; }
    if (state.busy) return;
    state.busy = true;
    $('#room-send').disabled = true;
    const payload = {
      message,
      source: state.roomTarget,
      meeting_turns: state.mode === 'meeting' ? state.turns : 1
    };
    try {
      await api.send(payload);
      input.value = '';
      autoGrow(input);
      await loadFeed({ silent: true, forceScroll: true });
      toast(state.mode === 'meeting'
        ? `${state.turns}턴 자동 회의를 시작했어요.`
        : '질문을 보냈어요. 다음 답변을 기다려요.');
    } catch (err) {
      toast(err.message || '보내지 못했어요.');
    } finally {
      state.busy = false;
      $('#room-send').disabled = false;
    }
  }

  /* ────────────────────────── 정리/되돌리기 ────────────────────────── */
  function tidyChat() {
    const items = state.feed.filter((it) => !state.hidden.has(it.id));
    if (!items.length) { toast('정리할 대화가 없어요.'); return; }
    state.hiddenStack.push(new Set(state.hidden));
    items.forEach((it) => state.hidden.add(it.id));
    renderChat();
    updateStatusLine();
    updateTools();
    toast('화면에서만 접었어요. 서버 기록은 그대로예요.');
  }

  function undoChat() {
    if (!state.hiddenStack.length) return;
    state.hidden = state.hiddenStack.pop();
    renderChat({ forceScroll: true });
    updateStatusLine();
    updateTools();
    toast('정리한 대화를 되돌렸어요.');
  }

  function updateTools() {
    $('#undo').disabled = state.hiddenStack.length === 0;
    $('#tidy').disabled = state.feed.length === 0;
  }

  /* ────────────────────────── 폴링 ────────────────────────── */
  let pollTimers = [];
  function startPolling() {
    stopPolling();
    pollTimers.push(setInterval(() => {
      if (document.hidden || state.tab !== 'office') return;
      loadOffice({ silent: true });
    }, OFFICE_POLL_MS));
    pollTimers.push(setInterval(() => {
      if (document.hidden) return;
      if (state.tab === 'room' || state.tab === 'dash') loadFeed({ silent: true });
    }, ROOM_POLL_MS));
    document.addEventListener('visibilitychange', onVisible);
  }
  function stopPolling() {
    pollTimers.forEach(clearInterval);
    pollTimers = [];
    document.removeEventListener('visibilitychange', onVisible);
  }
  function onVisible() {
    if (document.hidden || !state.ready) return;
    if (state.tab === 'office') loadOffice({ silent: true });
    else loadFeed({ silent: true });
  }
  function refreshAll() {
    loadOffice({ silent: true });
    loadFeed({ silent: true });
  }

  /* ────────────────────────── 이벤트 연결 ────────────────────────── */
  function wireEvents() {
    $$('.tab').forEach((btn) => btn.addEventListener('click', () => applyTab(btn.dataset.tab)));

    const dash = $('#dash-body');
    if (dash) {
      dash.addEventListener('click', onDashClick);
      dash.addEventListener('input', onDashInput);
    }
    $('#logout').addEventListener('click', () => {
      stopPolling();
      signOut('');
      toast('로그아웃했어요.');
    });

    $('#demo-login').addEventListener('click', demoLogin);

    $$('#office-target .seg').forEach((btn) =>
      btn.addEventListener('click', () => setOfficeTarget(btn.dataset.target)));
    $('#office-send').addEventListener('click', sendOffice);
    $('#office-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendOffice(); }
    });

    $$('#room-target .seg').forEach((btn) =>
      btn.addEventListener('click', () => setRoomTarget(btn.dataset.target)));
    $$('#mode-toggle .seg').forEach((btn) =>
      btn.addEventListener('click', () => setMode(btn.dataset.mode)));
    $$('#turn-pills .pill-btn').forEach((btn) =>
      btn.addEventListener('click', () => setTurns(btn.dataset.turns)));

    $('#room-send').addEventListener('click', sendRoom);
    const roomInput = $('#room-input');
    roomInput.addEventListener('input', () => autoGrow(roomInput));
    roomInput.addEventListener('keydown', (e) => {
      const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) {
        e.preventDefault();
        sendRoom();
      }
    });

    $('#tidy').addEventListener('click', tidyChat);
    $('#undo').addEventListener('click', undoChat);
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
