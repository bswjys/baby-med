/* ═════════════════════════════════════════════════════════════
   우리 아기 약·병원 · 복약·병원 기록 노트
   - 이 기기(localStorage)에 먼저 저장 → 설정에서 부부 실시간 공유
   ═════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  /* ───────── 기본값 ───────── */
  const VERSION = '3';
  const STORE_KEY = 'babymed.v1';
  const WHO_KEY = 'babymed.who.v1';
  const SHARE_KEY = 'babymed.share.v1';
  const DIRTY_KEY = 'babymed.dirty.v1';

  const DEFAULT_FIREBASE_URL = 'https://baby-feeding-9f820-default-rtdb.asia-southeast1.firebasedatabase.app';
  const ROOM_ROOT = 'baby_med_rooms';
  const APP_URL = 'https://bswjys.github.io/baby-med/';
  const REQ_TIMEOUT = 8000;
  const POLL_MS = 5000;

  const FORMS = [
    { id: 'syrup', label: '시럽', emoji: '🧴' },
    { id: 'powder', label: '가루약', emoji: '🥄' },
    { id: 'pill', label: '알약', emoji: '💊' },
    { id: 'suppository', label: '좌약', emoji: '💠' },
    { id: 'ointment', label: '연고', emoji: '🫙' },
    { id: 'other', label: '기타', emoji: '➕' },
  ];
  const FORM_MAP = Object.fromEntries(FORMS.map((f) => [f.id, f]));

  const SYMPTOMS = ['열', '기침', '콧물', '가래', '설사', '구토', '발진', '인후통', '복통', '식욕부진'];

  const MED_QUICK = ['타이레놀 시럽', '부루펜 시럽', '해열제', '항생제', '유산균', '코푸 시럽', '기침·가래약', '알레르기약'];

  /* 용량 — 단위 3개(ml · 정 · 포) + 0.5 단위 휠 다이얼 */
  const DOSE_STEP = 0.5;
  const DOSE_UNITS = [
    { id: 'ml', label: 'ml', suffix: 'ml', min: 0.5, max: 30, def: 5 },
    { id: 'tab', label: '정', suffix: '정', min: 0.5, max: 10, def: 1 },
    { id: 'pack', label: '포', suffix: '포', min: 0.5, max: 10, def: 1 },
  ];
  const DOSE_UNIT_MAP = Object.fromEntries(DOSE_UNITS.map((u) => [u.id, u]));
  const FORM_UNIT = { syrup: 'ml', powder: 'pack', pill: 'tab' };

  const WHO = { mom: '엄마', dad: '아빠' };
  const MAX_PHOTOS = { med: 2, visit: 3 };

  /* ───────── 작은 도구 ───────── */
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad2 = (n) => String(n).padStart(2, '0');
  const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

  const ts = (v) => {
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : 0;
  };
  const numOrNull = (v) => {
    if (v === '' || v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const money = (n) => (Number(n) || 0).toLocaleString('ko-KR');

  function localKey(d) {
    const x = d instanceof Date ? d : new Date(d || Date.now());
    if (isNaN(x)) return '';
    return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}`;
  }
  function monthKey(d) {
    return localKey(d).slice(0, 7);
  }
  function timeLabel(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const h = d.getHours();
    const ampm = h < 12 ? '오전' : '오후';
    const hh = h % 12 === 0 ? 12 : h % 12;
    const t = `${ampm} ${hh}:${pad2(d.getMinutes())}`;
    const today = localKey(d) === localKey();
    return today ? `오늘 ${t}` : `${d.getMonth() + 1}월 ${d.getDate()}일 ${t}`;
  }
  function clockLabel(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const h = d.getHours();
    const ampm = h < 12 ? '오전' : '오후';
    const hh = h % 12 === 0 ? 12 : h % 12;
    return `${ampm} ${hh}:${pad2(d.getMinutes())}`;
  }
  function dayLabel(dateKey) {
    const today = localKey();
    const y = new Date(Date.now() - 86400000);
    if (dateKey === today) return '오늘';
    if (dateKey === localKey(y)) return '어제';
    const [yy, mm, dd] = dateKey.split('-').map(Number);
    const d = new Date(yy, (mm || 1) - 1, dd || 1);
    return `${mm}월 ${dd}일 ${WEEK[d.getDay()]}요일`;
  }
  function shortDate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  }
  function elapsedText(ms) {
    const gap = Math.max(0, Number(ms) || 0);
    if (gap < 60000) return '방금';
    const m = Math.floor(gap / 60000);
    if (m < 60) return `${m}분 지남`;
    const h = Math.floor(m / 60);
    const mm = m % 60;
    if (h < 24) return mm ? `${h}시간 ${mm}분 지남` : `${h}시간 지남`;
    const d = Math.floor(h / 24);
    const hh = h % 24;
    return hh ? `${d}일 ${hh}시간 지남` : `${d}일 지남`;
  }
  function toLocalInput(d) {
    const x = d instanceof Date ? d : new Date(d || Date.now());
    if (isNaN(x)) return toLocalInput(new Date());
    return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}T${pad2(x.getHours())}:${pad2(x.getMinutes())}`;
  }
  function fromLocalInput(v) {
    if (!v) return null;
    const d = new Date(v);
    return isNaN(d) ? null : d;
  }
  function uid() {
    return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  }
  function josa(word, withFinal, withoutFinal) {
    const str = String(word || '');
    if (!str) return withoutFinal;
    const code = str.charCodeAt(str.length - 1);
    if (code < 0xAC00 || code > 0xD7A3) return withoutFinal;
    return (code - 0xAC00) % 28 === 0 ? withoutFinal : withFinal;
  }

  /* ───────── 상태 ───────── */
  const state = { records: [] };
  let who = 'mom';
  let currentKind = 'med';
  let draft = null;
  let deleteArmed = false;
  let deleteTimer = null;
  let toastTimer = null;
  let pendingPhotoKind = 'receipt';
  let lockY = 0;
  let confirmResolver = null;
  let restoreBusy = false;

  /* 용량 다이얼 상태 */
  let dialUnit = null;
  let dialItems = [];
  let dialIndex = -1;
  let dialAuto = false;
  let dialTimer = null;
  let dialWriteTimer = null;

  const share = { url: DEFAULT_FIREBASE_URL, room: '', linked: false };
  const net = { mode: 'local', es: null, pollTimer: null, fails: 0, synced: false, dirty: new Set(), flushing: false };

  /* ───────── 저장 / 불러오기 ───────── */
  function normalizePhotos(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const p of list) {
      if (!p) continue;
      if (typeof p === 'string') {
        if (p.startsWith('data:image')) out.push({ src: p, kind: 'receipt' });
        continue;
      }
      if (typeof p.src === 'string' && p.src.startsWith('data:image')) {
        out.push({ src: p.src, kind: p.kind === 'rx' ? 'rx' : 'receipt' });
      }
    }
    return out.slice(0, 4);
  }

  function normalizeRecord(r) {
    if (!r || typeof r !== 'object') return null;
    const kind = r.kind === 'visit' ? 'visit' : 'med';
    const at = typeof r.at === 'string' && ts(r.at) ? r.at : new Date().toISOString();
    const base = {
      id: typeof r.id === 'string' && r.id ? r.id : uid(),
      kind,
      who: r.who === 'dad' ? 'dad' : 'mom',
      at,
      updatedAt: Number(r.updatedAt) || ts(at) || Date.now(),
      createdAt: Number(r.createdAt) || Number(r.updatedAt) || ts(at) || Date.now(),
      deleted: !!r.deleted,
      photos: normalizePhotos(r.photos),
    };
    if (kind === 'med') {
      base.name = String(r.name || '').slice(0, 30);
      base.form = FORM_MAP[r.form] ? r.form : 'other';
      base.dose = String(r.dose || '').slice(0, 12);
      base.temp = numOrNull(r.temp);
      base.symptoms = Array.isArray(r.symptoms) ? r.symptoms.filter((s) => typeof s === 'string' && s).map((s) => s.slice(0, 12)).slice(0, 10) : [];
      base.cost = numOrNull(r.cost);
      if (!base.name) return null;
    } else {
      base.hospital = String(r.hospital || '').slice(0, 30);
      base.doctor = String(r.doctor || '').slice(0, 20);
      base.note = String(r.note || '').slice(0, 300);
      base.cost = numOrNull(r.cost);
      base.next = /^\d{4}-\d{2}-\d{2}$/.test(String(r.next || '')) ? r.next : '';
      if (!base.hospital) return null;
    }
    return base;
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        const list = Array.isArray(data) ? data : (data && data.records);
        if (Array.isArray(list)) {
          state.records = list.map(normalizeRecord).filter(Boolean);
        }
      }
    } catch (e) { /* 무시 */ }

    try {
      const w = localStorage.getItem(WHO_KEY);
      if (WHO[w]) who = w;
    } catch (e) { /* 무시 */ }

    try {
      const raw = localStorage.getItem(SHARE_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        if (typeof d.url === 'string') share.url = normDb(d.url);
        if (typeof d.room === 'string') share.room = normRoom(d.room);
      }
    } catch (e) { /* 무시 */ }
    if (!share.url) share.url = DEFAULT_FIREBASE_URL;

    try {
      const arr = JSON.parse(localStorage.getItem(DIRTY_KEY) || '[]');
      if (Array.isArray(arr)) arr.forEach((id) => { if (typeof id === 'string') net.dirty.add(id); });
    } catch (e) { /* 무시 */ }

    try {
      const linked = normRoom(new URLSearchParams(location.search).get('room') || '');
      if (roomValid(linked)) {
        share.room = linked;
        share.linked = true;
        persistShare();
      }
    } catch (e) { /* 무시 */ }
  }

  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ records: state.records, savedAt: Date.now() })); } catch (e) { /* 무시 */ }
  }
  function persistWho() { try { localStorage.setItem(WHO_KEY, who); } catch (e) { /* 무시 */ } }
  function persistShare() { try { localStorage.setItem(SHARE_KEY, JSON.stringify({ url: share.url, room: share.room })); } catch (e) { /* 무시 */ } }
  function persistDirty() { try { localStorage.setItem(DIRTY_KEY, JSON.stringify(Array.from(net.dirty))); } catch (e) { /* 무시 */ } }

  /* ───────── 조회 ───────── */
  function live(kind) {
    return state.records
      .filter((r) => !r.deleted && r.kind === kind)
      .sort((a, b) => ts(b.at) - ts(a.at));
  }

  function medStats() {
    const meds = live('med');
    const now = Date.now();
    const past = meds.filter((r) => ts(r.at) <= now + 60000);
    const last = past[0] || null;
    const today = meds.filter((r) => localKey(r.at) === localKey()).length;
    const mk = monthKey();
    const cost = meds.filter((r) => monthKey(r.at) === mk).reduce((s, r) => s + (Number(r.cost) || 0), 0);
    return { meds, last, today, cost, elapsed: last ? Math.max(0, now - ts(last.at)) : null };
  }

  function visitStats() {
    const visits = live('visit');
    const recent = visits[0] || null;
    const mk = monthKey();
    const thisMonth = visits.filter((r) => monthKey(r.at) === mk);
    const cost = thisMonth.reduce((s, r) => s + (Number(r.cost) || 0), 0);
    return { visits, recent, monthCount: thisMonth.length, cost };
  }

  /* ───────── 요약 + 목록 그리기 ───────── */
  function renderSummaries() {
    const m = medStats();
    if (m.last) {
      $('medLast').textContent = `${m.last.name} · ${elapsedText(m.elapsed)}`;
      const bits = [];
      if (m.last.dose) bits.push(m.last.dose);
      bits.push(timeLabel(m.last.at));
      if (m.last.temp != null) bits.push(`${formatTemp(m.last.temp)}°C`);
      $('medLastWhen').textContent = bits.join(' · ');
    } else {
      $('medLast').textContent = '아직 기록이 없어요';
      $('medLastWhen').textContent = '약을 먹이면 여기에 시간이 쌓여요';
    }
    $('medToday').textContent = String(m.today);
    $('medMonthCost').textContent = money(m.cost);
    $('medCountLabel').textContent = `${m.meds.length}건`;

    const v = visitStats();
    if (v.recent) {
      $('visitRecent').textContent = v.recent.hospital;
      $('visitRecentWhen').textContent = `${timeLabel(v.recent.at)}${v.recent.doctor ? ` · ${v.recent.doctor}` : ''}`;
    } else {
      $('visitRecent').textContent = '아직 방문 기록이 없어요';
      $('visitRecentWhen').textContent = '병원에 다녀오면 여기에 남겨요';
    }
    $('visitMonthCount').textContent = String(v.monthCount);
    $('visitMonthCost').textContent = money(v.cost);
    $('visitCountLabel').textContent = `${v.visits.length}건`;
  }

  function formatTemp(t) {
    const n = Number(t);
    if (!Number.isFinite(n)) return '';
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
  }

  function groupByDay(recs) {
    const groups = [];
    const index = new Map();
    recs.forEach((r) => {
      const key = localKey(r.at);
      if (!index.has(key)) {
        index.set(key, { key, items: [] });
        groups.push(index.get(key));
      }
      index.get(key).items.push(r);
    });
    return groups;
  }

  function medItemHTML(r) {
    const shape = FORM_MAP[r.form] || FORM_MAP.other;
    const meta = [];
    if (r.dose) meta.push(esc(r.dose));
    meta.push(esc(clockLabel(r.at)));
    if (r.temp != null) meta.push(`${esc(formatTemp(r.temp))}°C`);
    const syms = (r.symptoms || []).map((s) => `<span class="sym">${esc(s)}</span>`).join('');
    const foot = [];
    if (r.cost != null) foot.push(`약국 ${money(r.cost)}원`);
    const thumbs = r.photos.length
      ? `<div class="item-thumbs">${r.photos.slice(0, 2).map((p) => `<img src="${p.src}" alt="영수증 사진">`).join('')}</div>`
      : '';
    return `
      <button type="button" class="card-item" data-id="${esc(r.id)}" data-kind="med">
        <div class="item-top">
          <span class="badge form">${shape.emoji} ${esc(shape.label)}</span>
          <span class="item-name">${esc(r.name)}</span>
          <span class="item-spacer"></span>
          <span class="badge" data-who="${r.who}">${WHO[r.who]}</span>
        </div>
        <div class="item-meta">${meta.map((x) => `<span>${x}</span>`).join('<i class="dot">·</i>')}</div>
        ${syms ? `<div class="item-syms">${syms}</div>` : ''}
        ${(foot.length || thumbs) ? `<div class="item-foot">${foot.map((x) => `<span>${esc(x)}</span>`).join('')}${thumbs}</div>` : ''}
      </button>`;
  }

  function nextLabel(next) {
    if (!next) return '';
    const [y, m, d] = next.split('-').map(Number);
    if (!y || !m || !d) return '';
    const target = new Date(y, m - 1, d);
    const today = new Date();
    const days = Math.round((new Date(target.getFullYear(), target.getMonth(), target.getDate())
      - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
    const base = `다음 ${m}월 ${d}일`;
    if (days === 0) return `${base} · 오늘`;
    if (days > 0) return `${base} · D-${days}`;
    return base;
  }

  function visitItemHTML(r) {
    const meta = [];
    if (r.doctor) meta.push(esc(r.doctor));
    meta.push(esc(timeLabel(r.at)));
    const foot = [];
    if (r.cost != null) foot.push(`병원비 ${money(r.cost)}원`);
    const next = nextLabel(r.next);
    const thumbs = r.photos.length
      ? `<div class="item-thumbs">${r.photos.slice(0, 3).map((p) => `<img src="${p.src}" alt="진료 사진">`).join('')}</div>`
      : '';
    return `
      <button type="button" class="card-item" data-id="${esc(r.id)}" data-kind="visit">
        <div class="item-top">
          <span class="badge mint">🏥</span>
          <span class="item-name">${esc(r.hospital)}</span>
          <span class="item-spacer"></span>
          <span class="badge" data-who="${r.who}">${WHO[r.who]}</span>
        </div>
        <div class="item-meta">${meta.map((x) => `<span>${x}</span>`).join('<i class="dot">·</i>')}</div>
        ${r.note ? `<p class="item-note">${esc(r.note)}</p>` : ''}
        ${(foot.length || next || thumbs) ? `<div class="item-foot">${foot.map((x) => `<span>${esc(x)}</span>`).join('')}${next ? `<span class="badge warn">${esc(next)}</span>` : ''}${thumbs}</div>` : ''}
      </button>`;
  }

  function renderList(kind) {
    const recs = live(kind);
    const listEl = kind === 'med' ? $('medList') : $('visitList');
    const emptyEl = kind === 'med' ? $('medEmpty') : $('visitEmpty');
    const groups = groupByDay(recs);
    listEl.innerHTML = groups.map((g) => `
      <div class="day">
        <div class="day-head"><span>${esc(dayLabel(g.key))}</span></div>
        ${g.items.map((r) => (kind === 'med' ? medItemHTML(r) : visitItemHTML(r))).join('')}
      </div>`).join('');
    emptyEl.hidden = recs.length > 0;
  }

  function render() {
    renderSummaries();
    renderList('med');
    renderList('visit');
  }

  /* ───────── 탭 ───────── */
  function setKind(kind, opts) {
    currentKind = kind === 'visit' ? 'visit' : 'med';
    document.querySelectorAll('.seg-btn').forEach((b) => {
      const on = b.dataset.kind === currentKind;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('viewMed').hidden = currentKind !== 'med';
    $('viewVisit').hidden = currentKind !== 'visit';
    if (!(opts && opts.silent)) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ───────── 시트 열기/닫기 + 스크롤 고정 ───────── */
  function anyModalOpen() {
    return !$('medWrap').hidden || !$('visitWrap').hidden || !$('setWrap').hidden
      || !$('confirmWrap').hidden || !$('photoViewer').hidden || !$('cropWrap').hidden;
  }
  function syncLock() {
    const locked = document.body.classList.contains('modal-open');
    if (anyModalOpen() && !locked) {
      lockY = window.scrollY || 0;
      document.body.style.top = `-${lockY}px`;
      document.body.classList.add('modal-open');
    } else if (!anyModalOpen() && locked) {
      document.body.classList.remove('modal-open');
      document.body.style.top = '';
      window.scrollTo(0, lockY);
    }
  }
  function show(id) {
    $(id).hidden = false;
    syncLock();
  }
  function hide(id) {
    $(id).hidden = true;
    syncLock();
  }

  function openSheet(id) {
    hide('medWrap');
    hide('visitWrap');
    hide('setWrap');
    $(id).hidden = false;
    syncLock();
  }

  /* ───────── 토스트 ───────── */
  function showToast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    requestAnimationFrame(() => t.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.classList.remove('show');
      setTimeout(() => { t.hidden = true; }, 220);
    }, 2200);
  }

  /* ───────── 사진 ───────── */
/* ── 사진 자르기(크롭) ─────────────────────────
   사진을 고르면 바로 붙이지 않고, 이 화면에서 자를 곳을 정한 뒤 붙인다.
   · 네 모서리 핸들 + 박스 안쪽 드래그로 자유롭게 조절 (Pointer Events, touch-action: none)
   · 비율 자유 / 1:1 / 3:4 / 4:3 · ↺ 90° 회전
   · `원본 그대로` 또는 `자르기 적용` → JPEG 로 압축해 넘긴다 */
function createCropper(options) {
  const LIMIT = Math.max(120, Number(options.maxSide) || 900);
  const QUALITY = Number(options.quality) || 0.8;
  const WORK_MAX = 1600;      // 자를 때 쓰는 작업 해상도(긴 변)
  const MIN_BOX = 44;         // 박스 최소 크기(화면 px)
  const RATIOS = { '1:1': 1, '3:4': 3 / 4, '4:3': 4 / 3 };
  const onLock = options.onLock || function () {};
  const notify = options.notify || function () {};

  const byId = (id) => document.getElementById(id);

  let queue = [];
  let pos = 0;
  let accept = null;
  let onFail = null;
  let busy = false;
  let wired = false;

  let img = null;             // 지금 사진
  let base = null;            // 회전 전 작업 캔버스
  let rot = 0;                // 0 / 90 / 180 / 270
  let ratio = 'free';
  let box = { x: 0, y: 0, w: 0, h: 0 };   // 화면 px, 프레임 기준
  let k = 1;                  // 작업 px / 화면 px
  let drag = null;

  /* ── 열기 / 닫기 ── */
  function open(files, hooks) {
    const list = Array.from(files || []).filter((f) => f && String(f.type || '').indexOf('image/') === 0);
    if (!list.length) {
      if (hooks && hooks.onError) hooks.onError(null);
      return false;
    }
    queue = list;
    pos = 0;
    busy = false;
    drag = null;
    accept = (hooks && hooks.accept) || function () { return true; };
    onFail = (hooks && hooks.onError) || null;
    wire();
    byId('cropWrap').hidden = false;
    onLock();
    load();
    return true;
  }

  function close() {
    byId('cropWrap').hidden = true;
    queue = [];
    pos = 0;
    drag = null;
    busy = false;
    img = null;
    base = null;
    const cv = byId('cropCanvas');
    if (cv) { cv.width = 0; cv.height = 0; }
    byId('cropInfo').textContent = '';
    byId('cropCount').textContent = '';
    onLock();
  }

  function shown() {
    return !byId('cropWrap').hidden;
  }

  /* ── 사진 읽기 ── */
  function load() {
    if (pos >= queue.length) { close(); return; }
    const file = queue[pos];
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      URL.revokeObjectURL(url);
      img = im;
      rot = 0;
      ratio = 'free';
      paintRatios();
      byId('cropCount').textContent = queue.length > 1 ? `${pos + 1} / ${queue.length}` : '';
      base = makeBase(im);
      layout(true);
      autoFit(false);
    };
    im.onerror = () => {
      URL.revokeObjectURL(url);
      if (onFail) onFail(file);
      pos += 1;
      setTimeout(load, 0);
    };
    im.src = url;
  }

  function makeBase(image) {
    const w = image.naturalWidth || image.width || 1;
    const h = image.naturalHeight || image.height || 1;
    const s = Math.min(1, WORK_MAX / Math.max(w, h));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w * s));
    cv.height = Math.max(1, Math.round(h * s));
    const c = cv.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, cv.width, cv.height);
    c.drawImage(image, 0, 0, cv.width, cv.height);
    return cv;
  }

  function rotSize() {
    return rot % 180
      ? { w: base.height, h: base.width }
      : { w: base.width, h: base.height };
  }

  /* ── 그리기 ── */
  function layout(reset) {
    if (!img || !base) return;
    const stage = byId('cropStage');
    const frameEl = byId('cropFrame');
    const canvasEl = byId('cropCanvas');
    const cs = window.getComputedStyle(stage);
    const aw = Math.max(80, stage.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
    const ah = Math.max(80, stage.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
    const rs = rotSize();
    const fit = Math.min(aw / rs.w, ah / rs.h);
    const dw = Math.max(1, Math.floor(rs.w * fit));
    const dh = Math.max(1, Math.floor(rs.h * fit));
    k = rs.w / dw;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvasEl.width = Math.max(1, Math.round(dw * dpr));
    canvasEl.height = Math.max(1, Math.round(dh * dpr));
    canvasEl.style.width = dw + 'px';
    canvasEl.style.height = dh + 'px';
    frameEl.style.width = dw + 'px';
    frameEl.style.height = dh + 'px';

    drawCanvas();
    if (reset) resetBox();
  }

  function drawCanvas() {
    const canvasEl = byId('cropCanvas');
    const c = canvasEl.getContext('2d');
    const rs = rotSize();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, canvasEl.width, canvasEl.height);
    const s = canvasEl.width / rs.w;
    c.translate(canvasEl.width / 2, canvasEl.height / 2);
    c.rotate((rot * Math.PI) / 180);
    c.scale(s, s);
    c.drawImage(base, -base.width / 2, -base.height / 2);
  }

  function frameW() { return parseFloat(byId('cropFrame').style.width) || byId('cropFrame').clientWidth || 1; }
  function frameH() { return parseFloat(byId('cropFrame').style.height) || byId('cropFrame').clientHeight || 1; }

  function paintBox() {
    const b = byId('cropBox');
    b.style.left = box.x + 'px';
    b.style.top = box.y + 'px';
    b.style.width = box.w + 'px';
    b.style.height = box.h + 'px';
    const holds = byId('cropHandles');
    const corners = [['nw', box.x, box.y], ['ne', box.x + box.w, box.y],
      ['sw', box.x, box.y + box.h], ['se', box.x + box.w, box.y + box.h]];
    corners.forEach(([name, x, y]) => {
      const el = holds.querySelector('[data-h="' + name + '"]');
      if (!el) return;
      el.style.left = (x - 22) + 'px';
      el.style.top = (y - 22) + 'px';
    });
    const info = byId('cropInfo');
    if (info) info.textContent = `${Math.round(box.w * k)} × ${Math.round(box.h * k)} px`;
  }

  function setBox(x, y, w, h) {
    const W = frameW();
    const H = frameH();
    w = Math.max(MIN_BOX, Math.min(W, w));
    h = Math.max(MIN_BOX, Math.min(H, h));
    box = {
      x: Math.max(0, Math.min(W - w, x)),
      y: Math.max(0, Math.min(H - h, y)),
      w: w,
      h: h,
    };
    paintBox();
  }

  /* ── 비율 ── */
  function paintRatios() {
    Array.prototype.forEach.call(document.querySelectorAll('#cropRatios button'), (b) => {
      const on = b.dataset.ratio === ratio;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function applyRatio() {
    const W = frameW();
    const H = frameH();
    const R = RATIOS[ratio];
    if (!R) { paintBox(); return; }
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    let w = Math.min(W, box.w);
    let h = Math.min(H, box.h);
    if (w / h > R) w = h * R; else h = w / R;
    w = Math.max(MIN_BOX, w);
    h = Math.max(MIN_BOX, h);
    setBox(cx - w / 2, cy - h / 2, w, h);
  }

  function pickRatio(name) {
    ratio = name;
    paintRatios();
    applyRatio();
  }

  /* 처음엔 사진 전체를 살짝 남긴 채 잡아, 자를 곳이 눈에 보이게 한다. */
  function resetBox() {
    const W = frameW();
    const H = frameH();
    const pad = Math.max(6, Math.min(16, Math.round(Math.min(W, H) * 0.035)));
    setBox(pad, pad, W - pad * 2, H - pad * 2);
    if (ratio !== 'free') applyRatio();
    else paintBox();
  }

  /* ── 자동 영역 감지 ──
     사진을 작게 줄여 밝기만 보고, 가장자리(배경)와 다른 종이 영역의 네모를 찾는다.
     너무 작거나 사진 전체와 비슷하면 null → 기본 사각형을 그대로 쓴다. */
  function detectPaper() {
    const rs = rotSize();
    const fit = Math.min(1, 160 / Math.max(rs.w, rs.h));
    const w = Math.max(8, Math.round(rs.w * fit));
    const h = Math.max(8, Math.round(rs.h * fit));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const c = cv.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, w, h);
    const s = w / rs.w;
    c.translate(w / 2, h / 2);
    c.rotate((rot * Math.PI) / 180);
    c.scale(s, s);
    c.drawImage(base, -base.width / 2, -base.height / 2);
    let px = null;
    try { px = c.getImageData(0, 0, w, h).data; } catch (err) { return null; }
    const lum = new Float32Array(w * h);
    for (let i = 0; i < w * h; i += 1) {
      lum[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    }
    const bg = borderMedian(lum, w, h);
    const bright = bg < 215 ? boxOf(lum, w, h, (v) => v > bg + 22) : null;
    const dark = bg > 40 ? boxOf(lum, w, h, (v) => v < bg - 22) : null;
    if (bright && dark) return (bright.w * bright.h >= dark.w * dark.h) ? bright : dark;
    return bright || dark;
  }

  /* 가장자리 띠의 밝기 중앙값 = 배경 밝기 */
  function borderMedian(lum, w, h) {
    const ring = Math.max(1, Math.round(Math.min(w, h) * 0.05));
    const vals = [];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (x < ring || y < ring || x >= w - ring || y >= h - ring) vals.push(lum[y * w + x]);
      }
    }
    vals.sort((a, b) => a - b);
    return vals.length ? vals[Math.floor(vals.length / 2)] : 128;
  }

  function boxOf(lum, w, h, test) {
    const colHits = new Int32Array(w);
    const rowHits = new Int32Array(h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (test(lum[y * w + x])) { colHits[x] += 1; rowHits[y] += 1; }
      }
    }
    const colMin = Math.max(2, Math.floor(h * 0.18));
    const rowMin = Math.max(2, Math.floor(w * 0.18));
    let x1 = -1;
    let x2 = -1;
    let y1 = -1;
    let y2 = -1;
    for (let x = 0; x < w; x += 1) if (colHits[x] >= colMin) { if (x1 < 0) x1 = x; x2 = x; }
    for (let y = 0; y < h; y += 1) if (rowHits[y] >= rowMin) { if (y1 < 0) y1 = y; y2 = y; }
    if (x1 < 0 || y1 < 0 || x2 <= x1 || y2 <= y1) return null;
    x1 = Math.max(0, x1 - 1);
    y1 = Math.max(0, y1 - 1);
    x2 = Math.min(w - 1, x2 + 1);
    y2 = Math.min(h - 1, y2 + 1);
    const bw = x2 - x1 + 1;
    const bh = y2 - y1 + 1;
    const share = (bw * bh) / (w * h);
    if (share < 0.12 || share > 0.95) return null;
    if (bw < w * 0.10 || bh < h * 0.10) return null;
    /* 글자 줄처럼 성긴 무늬가 아니라, 속이 꽉 찬 덩어리여야 종이로 본다. */
    let hits = 0;
    for (let y = y1; y <= y2; y += 1) {
      for (let x = x1; x <= x2; x += 1) if (test(lum[y * w + x])) hits += 1;
    }
    if (hits / (bw * bh) < 0.55) return null;
    return { x: x1 / w, y: y1 / h, w: bw / w, h: bh / h };
  }

  /* ✨ 자동 맞춤 — 찾으면 그 영역으로, 못 찾으면 기본 사각형으로 */
  function autoFit(loud) {
    if (!img || !base) return false;
    const r = detectPaper();
    const W = frameW();
    const H = frameH();
    if (!r) {
      resetBox();
      if (loud) notify('종이 영역을 찾지 못했어요. 손가락으로 맞춰 주세요.');
      return false;
    }
    setBox(r.x * W, r.y * H, r.w * W, r.h * H);
    if (ratio !== 'free') applyRatio();
    if (loud) notify('자를 곳을 자동으로 맞췄어요.');
    return true;
  }

  function rotate() {
    if (!img) return;
    rot = (rot + 90) % 360;
    layout(true);
  }

  /* ── 손가락 · 마우스 ── */
  function pointOf(e) {
    const r = byId('cropFrame').getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onDown(e) {
    if (!img) return;
    const t = e.target;
    const handle = t && t.closest ? t.closest('[data-h]') : null;
    const inBox = t && t.closest ? t.closest('#cropBox') : null;
    if (!handle && !inBox) return;
    e.preventDefault();
    const p = pointOf(e);
    drag = {
      id: e.pointerId,
      mode: handle ? handle.dataset.h : 'move',
      x: p.x,
      y: p.y,
      start: { x: box.x, y: box.y, w: box.w, h: box.h },
    };
    try { byId('cropFrame').setPointerCapture(e.pointerId); } catch (err) { /* 사파리 구버전 */ }
  }

  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    const p = pointOf(e);
    const dx = p.x - drag.x;
    const dy = p.y - drag.y;
    const b = drag.start;
    if (drag.mode === 'move') {
      setBox(b.x + dx, b.y + dy, b.w, b.h);
      return;
    }
    resizeCorner(drag.mode, b, dx, dy);
  }

  function resizeCorner(mode, b, dx, dy) {
    const W = frameW();
    const H = frameH();
    const west = mode.indexOf('w') >= 0;
    const east = mode.indexOf('e') >= 0;
    const north = mode.indexOf('n') >= 0;
    const south = mode.indexOf('s') >= 0;

    let x1 = b.x;
    let y1 = b.y;
    let x2 = b.x + b.w;
    let y2 = b.y + b.h;
    if (west) x1 = Math.min(b.x + dx, x2 - MIN_BOX);
    if (east) x2 = Math.max(b.x + b.w + dx, x1 + MIN_BOX);
    if (north) y1 = Math.min(b.y + dy, y2 - MIN_BOX);
    if (south) y2 = Math.max(b.y + b.h + dy, y1 + MIN_BOX);
    x1 = Math.max(0, x1);
    y1 = Math.max(0, y1);
    x2 = Math.min(W, x2);
    y2 = Math.min(H, y2);

    const R = RATIOS[ratio];
    if (R) {
      /* 움직이지 않는 반대 모서리를 기준으로 비율을 맞춘다 */
      const ax = west ? x2 : x1;
      const ay = north ? y2 : y1;
      let w = Math.abs(x2 - x1);
      let h = Math.abs(y2 - y1);
      if (w / h > R) h = w / R; else w = h * R;
      const maxW = west ? ax : W - ax;
      const maxH = north ? ay : H - ay;
      if (w > maxW) { w = maxW; h = w / R; }
      if (h > maxH) { h = maxH; w = h * R; }
      w = Math.max(MIN_BOX, w);
      h = Math.max(MIN_BOX, h);
      setBox(west ? ax - w : ax, north ? ay - h : ay, w, h);
      return;
    }
    setBox(x1, y1, Math.max(MIN_BOX, x2 - x1), Math.max(MIN_BOX, y2 - y1));
  }

  function onUp(e) {
    if (!drag) return;
    if (e && e.pointerId !== undefined && e.pointerId !== drag.id) return;
    drag = null;
  }

  /* ── 잘라서 내보내기 ── */
  function rotatedCanvas() {
    const rs = rotSize();
    const cv = document.createElement('canvas');
    cv.width = rs.w;
    cv.height = rs.h;
    const c = cv.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, rs.w, rs.h);
    c.translate(rs.w / 2, rs.h / 2);
    c.rotate((rot * Math.PI) / 180);
    c.drawImage(base, -base.width / 2, -base.height / 2);
    return cv;
  }

  function encode(src, sx, sy, sw, sh) {
    const scale = Math.min(1, LIMIT / Math.max(sw, sh));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(sw * scale));
    cv.height = Math.max(1, Math.round(sh * scale));
    const c = cv.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, cv.width, cv.height);
    c.drawImage(src, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', QUALITY);
  }

  function cropDataUrl() {
    const src = rotatedCanvas();
    const sx = Math.max(0, Math.min(src.width - 1, Math.round(box.x * k)));
    const sy = Math.max(0, Math.min(src.height - 1, Math.round(box.y * k)));
    const sw = Math.max(1, Math.min(src.width - sx, Math.round(box.w * k)));
    const sh = Math.max(1, Math.min(src.height - sy, Math.round(box.h * k)));
    return encode(src, sx, sy, sw, sh);
  }

  function originalDataUrl() {
    const src = rotatedCanvas();
    return encode(src, 0, 0, src.width, src.height);
  }

  async function emit(mode) {
    if (!img || !base || busy) return;
    busy = true;
    let dataUrl = '';
    try {
      dataUrl = mode === 'crop' ? cropDataUrl() : originalDataUrl();
    } catch (err) {
      dataUrl = '';
    }
    let keep = false;
    if (dataUrl) {
      try { keep = await accept(dataUrl); } catch (err) { keep = false; }
    }
    busy = false;
    if (!keep) { close(); return; }
    pos += 1;
    if (pos >= queue.length) close();
    else load();
  }

  /* ── 연결 ── */
  function wire() {
    if (wired) return;
    wired = true;
    byId('cropCancel').addEventListener('click', close);
    byId('cropApply').addEventListener('click', () => emit('crop'));
    byId('cropOriginal').addEventListener('click', () => emit('original'));
    byId('cropRotate').addEventListener('click', rotate);
    byId('cropAuto').addEventListener('click', () => autoFit(true));
    byId('cropRatios').addEventListener('click', (e) => {
      const b = e.target.closest ? e.target.closest('button[data-ratio]') : null;
      if (b) pickRatio(b.dataset.ratio);
    });
    const frameEl = byId('cropFrame');
    frameEl.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && shown()) close();
    });
    window.addEventListener('resize', () => {
      if (shown() && img) layout(true);
    });
  }

  return {
    open: open,
    close: close,
    isOpen: shown,
    rotate: rotate,
    ratio: pickRatio,
    auto: autoFit,
    /* 검증용 */
    state: () => ({
      open: shown(),
      index: pos + 1,
      total: queue.length,
      ratio: ratio,
      rot: rot,
      box: { x: box.x, y: box.y, w: box.w, h: box.h },
      frame: { w: frameW(), h: frameH() },
      source: base ? { w: base.width, h: base.height } : null,
    }),
  };
}

  const cropper = createCropper({ maxSide: 860, quality: 0.72, onLock: syncLock, notify: showToast });

  function compressImage(file, maxSide = 860, quality = 0.68) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          if (!w || !h) throw new Error('empty image');
          const scale = Math.min(1, maxSide / Math.max(w, h));
          const cw = Math.max(1, Math.round(w * scale));
          const ch = Math.max(1, Math.round(h * scale));
          const cv = document.createElement('canvas');
          cv.width = cw;
          cv.height = ch;
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          URL.revokeObjectURL(url);
          resolve({ src: cv.toDataURL('image/jpeg', quality), w: cw, h: ch });
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('이미지를 읽지 못했어요'));
      };
      img.src = url;
    });
  }

  function photoTagLabel(kind) {
    return kind === 'rx' ? '처방전' : '영수증';
  }

  function renderPhotos() {
    if (!draft) return;
    const max = MAX_PHOTOS[draft.kind] || 2;
    const grid = draft.kind === 'med' ? $('medPhotos') : $('visitPhotos');
    if (!grid) return;
    const cells = draft.photos.map((p, idx) => `
      <div class="photo-cell">
        <button type="button" class="photo" data-photo="${idx}" aria-label="${esc(photoTagLabel(p.kind))} 사진 ${idx + 1} 크게 보기">
          <img src="${p.src}" alt="${esc(photoTagLabel(p.kind))} 사진 ${idx + 1}">
          <i class="photo-tag">${esc(photoTagLabel(p.kind))}</i>
        </button>
        <button type="button" class="photo-del" data-photo-del="${idx}" aria-label="사진 ${idx + 1} 빼기">×</button>
      </div>`).join('');
    const add = draft.photos.length < max
      ? `<button type="button" class="photo-add" data-photo-add="1" aria-label="사진 추가"><b>＋</b>사진 ${draft.photos.length}/${max}</button>`
      : '';
    grid.innerHTML = cells + add;
  }

  /* 사진을 고르면 크롭 화면에서 자를 곳을 정한 뒤 붙인다. */
  function addPhotos(files, kind) {
    if (!draft) return;
    const max = MAX_PHOTOS[draft.kind] || 2;
    const list = Array.from(files || []).filter((f) => String(f.type || '').startsWith('image/'));
    if (!list.length) {
      showToast('사진 파일만 붙일 수 있어요');
      return;
    }
    const room = max - draft.photos.length;
    if (room <= 0) {
      showToast(`사진은 ${max}장까지 붙일 수 있어요`);
      return;
    }
    if (list.length > room) showToast(`사진은 ${max}장까지라 ${room}장만 넣을게요`);
    const tag = kind === 'rx' ? 'rx' : 'receipt';
    cropper.open(list.slice(0, room), {
      accept: (dataUrl) => {
        if (!draft) return false;
        const cap = MAX_PHOTOS[draft.kind] || 2;
        if (draft.photos.length >= cap) {
          showToast(`사진은 ${cap}장까지 붙일 수 있어요`);
          return false;
        }
        draft.photos.push({ src: dataUrl, kind: tag });
        renderPhotos();
        return true;
      },
      onError: () => showToast('사진을 읽지 못했어요'),
    });
  }

  function openViewer(src, cap) {
    $('viewerImg').src = src;
    $('viewerCap').textContent = cap;
    show('photoViewer');
  }
  function closeViewer() {
    hide('photoViewer');
    $('viewerImg').removeAttribute('src');
  }

  /* ───────── who 선택 ───────── */
  function renderWhoLabel() {
    const sub = $('brandSub');
    if (sub) sub.textContent = `${WHO[who]}가 기록 중 · 함께 쓰는 노트`;
  }

  function setDraftWho(id, value) {
    if (!draft) return;
    draft.who = value === 'dad' ? 'dad' : 'mom';
    document.querySelectorAll(`#${id} .who-btn`).forEach((b) => {
      b.classList.toggle('on', b.dataset.who === draft.who);
    });
    who = draft.who;
    persistWho();
    renderWhoLabel();
  }

  /* ───────── 약 복용 폼 ───────── */
  function renderNameQuick() {
    const val = $('medName').value.trim();
    $('medNameQuick').innerHTML = MED_QUICK.map((n) => `<button type="button" class="chip${n === val ? ' on' : ''}" data-name="${esc(n)}">${esc(n)}</button>`).join('');
  }

  /* ───────── 용량 · 단위 + 0.5 다이얼 ───────── */
  const doseNum = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));
  function doseLabel(unit, value) {
    const c = DOSE_UNIT_MAP[unit];
    return `${doseNum(value)}${c ? c.suffix : ''}`;
  }

  const DOSE_ITEMS = {};
  function doseItems(unit) {
    if (!DOSE_ITEMS[unit]) {
      const c = DOSE_UNIT_MAP[unit];
      const out = [];
      for (let v = c.min; v <= c.max + 1e-9; v += DOSE_STEP) {
        const value = Math.round(v * 10) / 10;
        out.push({ value, label: doseLabel(unit, value), sub: unit === 'tab' && value === 0.5 ? '반 정' : '' });
      }
      DOSE_ITEMS[unit] = out;
    }
    return DOSE_ITEMS[unit];
  }

  /* ‘5ml’ ‘2.5 정’ ‘1포’ ‘반 정’ ‘1.5정’처럼 적힌 값을 단위·숫자로 나누고, 모르는 글은 그대로 둔다 */
  function parseDose(raw) {
    const text = String(raw == null ? '' : raw).trim();
    const key = text.replace(/\s+/g, '');
    if (!key) return { unit: null, value: null, raw: text };
    const unitOf = { '정': 'tab', '알': 'tab', '포': 'pack', 'ml': 'ml' };
    let m = key.match(/^반(정|알|포|ml)?$/i);
    if (m) return { unit: m[1] ? unitOf[m[1].toLowerCase()] || null : null, value: 0.5, raw: text };
    m = key.match(/^(\d+(?:[.,]\d+)?)(정|알|포|ml)$/i);
    if (m) {
      const n = Number(m[1].replace(',', '.'));
      return { unit: unitOf[m[2].toLowerCase()] || null, value: Number.isFinite(n) ? n : null, raw: text };
    }
    return { unit: null, value: null, raw: text };
  }

  function indexOfDose(unit, value) {
    const c = DOSE_UNIT_MAP[unit];
    if (!c || value == null) return 0;
    const n = Math.round((value - c.min) / DOSE_STEP);
    return Math.max(0, Math.min(doseItems(unit).length - 1, n));
  }

  const dialH = () => {
    const el = $('medDoseScroll') && $('medDoseScroll').querySelector('.dial-item');
    return (el && el.offsetHeight) || 36;
  };

  function renderDoseUnits() {
    $('medDoseUnits').innerHTML = DOSE_UNITS.map((u) => `
      <button type="button" class="unit-chip${dialUnit === u.id ? ' on' : ''}" data-unit="${u.id}"
              aria-pressed="${dialUnit === u.id ? 'true' : 'false'}">${esc(u.label)}</button>`).join('');
  }

  function renderDoseHint() {
    const hint = $('medDoseHint');
    if (!hint) return;
    const raw = $('medDose').value.trim();
    const p = parseDose(raw);
    if (!dialUnit) {
      hint.textContent = raw ? `‘${raw}’ 그대로 저장돼요` : 'ml · 정 · 포 중에서 고르면 0.5 단위 다이얼이 열려요';
      return;
    }
    if (!raw) { hint.textContent = '다이얼을 돌리거나 항목을 눌러 용량을 골라 주세요'; return; }
    if (p.unit === dialUnit && p.value != null) { hint.textContent = '0.5 단위로 딱 맞춰 조절돼요 · 입력칸에 직접 써도 돼요'; return; }
    hint.textContent = `‘${raw}’ 그대로 저장돼요 · 다이얼을 움직이면 그 값으로 바뀌어요`;
  }

  function paintDial(idx) {
    dialIndex = idx;
    $('medDoseScroll').querySelectorAll('.dial-item').forEach((el, i) => {
      const on = i === idx;
      if (el.classList.contains('on') === on) return;
      el.classList.toggle('on', on);
      el.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function buildDial() {
    const scroll = $('medDoseScroll');
    dialItems = doseItems(dialUnit);
    scroll.innerHTML = '<div class="dial-pad" aria-hidden="true"></div>'
      + dialItems.map((it, i) => `<button type="button" class="dial-item" role="option" data-idx="${i}" data-value="${it.value}" aria-selected="false">${esc(it.label)}${it.sub ? `<i>${esc(it.sub)}</i>` : ''}</button>`).join('')
      + '<div class="dial-pad" aria-hidden="true"></div>';
    dialIndex = -1;
    $('medDoseDialUnit').textContent = DOSE_UNIT_MAP[dialUnit] ? DOSE_UNIT_MAP[dialUnit].label : dialUnit;
  }

  /* idx 위치를 중앙 선택 바에 맞춘다 (smooth=true 면 휠이 굴러가듯 이동) */
  function placeDial(idx, smooth) {
    const scroll = $('medDoseScroll');
    if (!scroll || !dialItems.length) return;
    const clamped = Math.max(0, Math.min(dialItems.length - 1, idx));
    dialAuto = true;
    clearTimeout(dialTimer);
    scroll.scrollTo({ top: clamped * dialH(), behavior: smooth ? 'smooth' : 'auto' });
    paintDial(clamped);
    dialTimer = setTimeout(() => { dialAuto = false; }, smooth ? 420 : 90);
  }

  function writeDialValue(idx) {
    const it = dialItems[idx];
    if (!it) return;
    const input = $('medDose');
    const val = doseLabel(dialUnit, it.value);
    if (input.value !== val) input.value = val;
    renderDoseHint();
  }

  function showDoseDial(unit, value, opts) {
    if (!DOSE_UNIT_MAP[unit]) return;
    const o = opts || {};
    const same = dialUnit === unit && dialItems.length === doseItems(unit).length;
    dialUnit = unit;
    if (draft) draft.doseUnit = unit;
    renderDoseUnits();
    $('medDoseDial').hidden = false;
    if (!same) buildDial();
    const idx = indexOfDose(unit, value == null ? DOSE_UNIT_MAP[unit].def : value);
    placeDial(idx, !!o.smooth);
    if (o.write) writeDialValue(idx);
    renderDoseHint();
  }

  function hideDoseDial() {
    dialUnit = null;
    dialItems = [];
    dialIndex = -1;
    if (draft) draft.doseUnit = null;
    const wrap = $('medDoseDial');
    if (wrap) wrap.hidden = true;
    renderDoseUnits();
    renderDoseHint();
  }

  /* 입력칸에 직접 쓴 값이 다이얼과 어긋나면 다이얼 쪽을 맞춘다 (입력값은 절대 덮어쓰지 않음) */
  function syncDoseFromInput() {
    const p = parseDose($('medDose').value);
    if (p.unit && p.value != null) {
      if (p.unit !== dialUnit) showDoseDial(p.unit, p.value);
      else {
        const idx = indexOfDose(p.unit, p.value);
        if (idx !== dialIndex) placeDial(idx, false);
      }
    }
    renderDoseHint();
  }

  /* 시트를 연 직후 — 저장된 값이나 제형 추천 단위로 다이얼을 맞춘다 */
  function initDoseUI(rec) {
    const p = parseDose($('medDose').value);
    dialUnit = null;
    dialItems = [];
    dialIndex = -1;
    $('medDoseDial').hidden = true;
    renderDoseUnits();
    if (draft) {
      draft.doseUnit = p.unit;
      draft.unitTouched = !!rec || !!p.unit;   // 수정 모드에선 제형으로 단위를 덮어쓰지 않는다
    }
    if (p.unit && p.value != null) showDoseDial(p.unit, p.value);
    else if (!rec) {
      const u = FORM_UNIT[draft ? draft.form : 'syrup'];
      if (u) showDoseDial(u, DOSE_UNIT_MAP[u].def);
    }
    renderDoseHint();
  }

  function renderShape() {
    $('medShape').innerHTML = FORMS.map((f) => `
      <button type="button" class="shape${draft && draft.form === f.id ? ' on' : ''}" data-form="${f.id}" aria-pressed="${draft && draft.form === f.id ? 'true' : 'false'}">
        <span aria-hidden="true">${f.emoji}</span>${esc(f.label)}
      </button>`).join('');
  }

  function renderSymChips() {
    const picked = (draft && draft.symptoms) || [];
    const extras = picked.filter((s) => !SYMPTOMS.includes(s));
    const all = SYMPTOMS.concat(extras);
    $('medSymChips').innerHTML = all.map((s) => `
      <button type="button" class="chip sym${picked.includes(s) ? ' on' : ''}" data-sym="${esc(s)}" aria-pressed="${picked.includes(s) ? 'true' : 'false'}">${esc(s)}</button>`).join('');
  }

  function openMed(id) {
    const rec = id ? state.records.find((r) => r.id === id && r.kind === 'med' && !r.deleted) : null;
    draft = {
      kind: 'med',
      id: rec ? rec.id : null,
      who: rec ? rec.who : who,
      name: rec ? rec.name : '',
      form: rec ? rec.form : 'syrup',
      dose: rec ? rec.dose : '',
      at: rec ? toLocalInput(rec.at) : toLocalInput(new Date()),
      temp: rec && rec.temp != null ? String(rec.temp) : '',
      symptoms: rec ? rec.symptoms.slice() : [],
      cost: rec && rec.cost != null ? String(rec.cost) : '',
      photos: rec ? rec.photos.map((p) => ({ ...p })) : [],
    };
    $('medTitle').textContent = rec ? '약 복용 수정' : '약 복용 기록';
    $('medName').value = draft.name;
    $('medDose').value = draft.dose;
    $('medAt').value = draft.at;
    $('medTemp').value = draft.temp;
    $('medCost').value = draft.cost;
    renderNameQuick();
    renderShape();
    renderSymChips();
    renderPhotos();
    setDraftWho('medWho', draft.who);
    $('medDelete').hidden = !rec;
    armDelete(false);
    openSheet('medWrap');
    initDoseUI(rec);
    $('medWrap').querySelector('.sheet-body').scrollTop = 0;
  }

  function shake(el) {
    if (!el) return;
    el.classList.remove('shake');
    void el.offsetWidth;
    el.classList.add('shake');
    el.focus();
  }

  function saveMed() {
    if (!draft || draft.kind !== 'med') return;
    const name = $('medName').value.trim();
    if (!name) {
      shake($('medName'));
      showToast('약 이름을 먼저 적어 주세요 ✏️');
      return;
    }
    const at = fromLocalInput($('medAt').value) || new Date();
    const temp = numOrNull($('medTemp').value.trim());
    const cost = numOrNull($('medCost').value.trim());
    const existing = draft.id ? state.records.find((r) => r.id === draft.id) : null;
    const rec = existing ? { ...existing } : { id: uid(), kind: 'med', createdAt: Date.now() };
    Object.assign(rec, {
      kind: 'med',
      who: draft.who,
      name: name.slice(0, 30),
      form: draft.form,
      dose: $('medDose').value.trim().slice(0, 12),
      at: at.toISOString(),
      temp: temp == null ? null : Math.min(45, Math.max(30, temp)),
      symptoms: draft.symptoms.slice(),
      cost,
      photos: draft.photos.map((p) => ({ ...p })),
      updatedAt: Date.now(),
      deleted: false,
    });
    commit(rec);
    hide('medWrap');
    setKind('med', { silent: true });
    render();
    who = rec.who;
    persistWho();
    renderWhoLabel();
    showToast(existing ? '약 기록을 고쳤어요' : `‘${rec.name}’ 복용을 남겼어요`);
  }

  function deleteMed() {
    if (!draft || !draft.id) return;
    if (!deleteArmed) {
      armDelete(true);
      showToast('한 번 더 누르면 삭제돼요');
      return;
    }
    const rec = state.records.find((r) => r.id === draft.id);
    if (!rec) return;
    rec.deleted = true;
    rec.updatedAt = Date.now();
    commit(rec);
    hide('medWrap');
    render();
    showToast('약 기록을 지웠어요');
  }

  /* ───────── 병원 폼 ───────── */
  function renderHospitalQuick() {
    const names = [];
    live('visit').forEach((r) => {
      if (!names.includes(r.hospital)) names.push(r.hospital);
    });
    const val = $('visitHospital').value.trim();
    const chips = names.slice(0, 6);
    $('visitHospitalQuick').innerHTML = chips.length
      ? chips.map((n) => `<button type="button" class="chip${n === val ? ' on' : ''}" data-hospital="${esc(n)}">${esc(n)}</button>`).join('')
      : '<span class="field-hint">병원을 한 번 남기면 여기에 최근 병원이 모여요</span>';
  }

  function openVisit(id) {
    const rec = id ? state.records.find((r) => r.id === id && r.kind === 'visit' && !r.deleted) : null;
    draft = {
      kind: 'visit',
      id: rec ? rec.id : null,
      who: rec ? rec.who : who,
      hospital: rec ? rec.hospital : '',
      doctor: rec ? rec.doctor : '',
      at: rec ? toLocalInput(rec.at) : toLocalInput(new Date()),
      note: rec ? rec.note : '',
      cost: rec && rec.cost != null ? String(rec.cost) : '',
      next: rec ? rec.next : '',
      photos: rec ? rec.photos.map((p) => ({ ...p })) : [],
    };
    $('visitTitle').textContent = rec ? '병원 기록 수정' : '병원 기록';
    $('visitHospital').value = draft.hospital;
    $('visitDoctor').value = draft.doctor;
    $('visitAt').value = draft.at;
    $('visitNote').value = draft.note;
    $('visitCost').value = draft.cost;
    $('visitNext').value = draft.next;
    renderHospitalQuick();
    renderPhotos();
    setDraftWho('visitWho', draft.who);
    $('visitDelete').hidden = !rec;
    armDelete(false);
    openSheet('visitWrap');
    $('visitWrap').querySelector('.sheet-body').scrollTop = 0;
  }

  function saveVisit() {
    if (!draft || draft.kind !== 'visit') return;
    const hospital = $('visitHospital').value.trim();
    if (!hospital) {
      shake($('visitHospital'));
      showToast('병원 이름을 먼저 적어 주세요 🏥');
      return;
    }
    const at = fromLocalInput($('visitAt').value) || new Date();
    const cost = numOrNull($('visitCost').value.trim());
    const next = /^\d{4}-\d{2}-\d{2}$/.test($('visitNext').value) ? $('visitNext').value : '';
    const existing = draft.id ? state.records.find((r) => r.id === draft.id) : null;
    const rec = existing ? { ...existing } : { id: uid(), kind: 'visit', createdAt: Date.now() };
    Object.assign(rec, {
      kind: 'visit',
      who: draft.who,
      hospital: hospital.slice(0, 30),
      doctor: $('visitDoctor').value.trim().slice(0, 20),
      at: at.toISOString(),
      note: $('visitNote').value.trim().slice(0, 300),
      cost,
      next,
      photos: draft.photos.map((p) => ({ ...p })),
      updatedAt: Date.now(),
      deleted: false,
    });
    commit(rec);
    $('visitHospital').value = hospital;
    hide('visitWrap');
    setKind('visit', { silent: true });
    render();
    who = rec.who;
    persistWho();
    renderWhoLabel();
    showToast(existing ? '병원 기록을 고쳤어요' : `‘${rec.hospital}’ 방문을 남겼어요`);
  }

  function deleteVisit() {
    if (!draft || !draft.id) return;
    if (!deleteArmed) {
      armDelete(true);
      showToast('한 번 더 누르면 삭제돼요');
      return;
    }
    const rec = state.records.find((r) => r.id === draft.id);
    if (!rec) return;
    rec.deleted = true;
    rec.updatedAt = Date.now();
    commit(rec);
    hide('visitWrap');
    render();
    showToast('병원 기록을 지웠어요');
  }

  function armDelete(on) {
    deleteArmed = !!on;
    clearTimeout(deleteTimer);
    ['medDelete', 'visitDelete'].forEach((id) => {
      const btn = $(id);
      if (!btn) return;
      btn.textContent = deleteArmed ? '정말 삭제할까요?' : '이 기록 삭제';
    });
    if (deleteArmed) deleteTimer = setTimeout(() => armDelete(false), 2600);
  }

  /* ───────── 저장 반영 (로컬 + 공유) ───────── */
  function commit(rec) {
    const idx = state.records.findIndex((r) => r.id === rec.id);
    if (idx >= 0) state.records[idx] = rec;
    else state.records.push(rec);
    persist();
    pushRecord(rec);
  }

  /* ═════════ 부부 실시간 공유 (Firebase RTDB REST + SSE) ═════════ */
  function normDb(u) {
    let s = String(u || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    return s.replace(/\/+$/, '');
  }
  function normRoom(code) {
    return String(code || '')
      .replace(/\s+/g, '')
      .replace(/[^0-9A-Za-z\uAC00-\uD7A3_-]/g, '')
      .replace(/[a-z]/g, (c) => c.toUpperCase())
      .slice(0, 12);
  }
  function roomValid(code) {
    return typeof code === 'string' && code.length >= 2 && code.length <= 12;
  }
  const roomReady = () => roomValid(share.room) && !!share.url;
  const roomBase = () => `${share.url}/${ROOM_ROOT}/${encodeURIComponent(share.room)}`;
  const roomUrl = () => `${roomBase()}.json`;
  const recordUrl = (id) => `${roomBase()}/records/${encodeURIComponent(id)}.json`;
  const inviteLink = () => `${APP_URL}?room=${encodeURIComponent(share.room)}`;

  function randomRoom() {
    const words = ['아기', '포근', '말랑', '튼튼', '하트', '구름', '별빛', '새싹'];
    const w = words[Math.floor(Math.random() * words.length)];
    return normRoom(`${w}${Math.floor(Math.random() * 900 + 100)}`);
  }

  function fbRequest(method, url, body) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), REQ_TIMEOUT) : null;
    const opts = { method, cache: 'no-store' };
    if (ctrl) opts.signal = ctrl.signal;
    if (body !== undefined) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then((res) => {
      if (timer) clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    }, (err) => {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }
  function fbGet(url) {
    return fbRequest('GET', url).then((txt) => {
      try { return txt ? JSON.parse(txt) : null; } catch (e) { return null; }
    });
  }

  function setMode(mode) {
    if (net.mode === mode) { renderShareState(); return; }
    net.mode = mode;
    renderShareState();
  }

  function renderShareState() {
    const dot = $('shareDot');
    if (dot) dot.dataset.mode = net.mode;
    const st = $('linkStatus');
    if (st) {
      st.dataset.mode = net.mode;
      if (net.mode === 'live') st.textContent = `● 부부 공유 중 (방: ${share.room})`;
      else if (net.mode === 'polling') st.textContent = `● 부부 공유 중 (방: ${share.room}) · 5초마다 확인`;
      else if (net.mode === 'connecting') st.textContent = `연결 중… (방: ${share.room})`;
      else if (net.mode === 'offline') st.textContent = '오프라인 · 이 기기에 먼저 저장하고 있어요';
      else if (net.mode === 'error') st.textContent = '연결하지 못했어요 · 방 코드와 인터넷을 확인해 주세요';
      else st.textContent = '부부 공유 꺼짐 · 이 기기에만 저장돼요';
    }
    const leave = $('linkLeave');
    if (leave) leave.hidden = !share.room;
    const invite = $('linkInvite');
    if (invite) invite.hidden = !share.room;
    const save = $('linkSave');
    if (save) save.textContent = share.room && net.mode !== 'local' ? '연결하기' : '부부 공유 켜기';
    const roomInput = $('roomInput');
    if (roomInput && document.activeElement !== roomInput) roomInput.value = share.room;
  }

  function connectShare(opts) {
    closeStream();
    stopPolling();
    net.synced = false;
    net.fails = 0;
    if (!roomReady()) { setMode('local'); return; }
    if (navigator.onLine === false) { setMode('offline'); return; }
    setMode('connecting');
    openStream();
    if (opts && opts.announce) showToast(`부부 방 ${share.room}에 연결하고 있어요`);
  }

  function openStream() {
    closeStream();
    if (!roomReady()) { setMode('local'); return; }
    if (typeof EventSource !== 'function') { startPolling(); return; }
    let es;
    try {
      es = new EventSource(roomUrl());
    } catch (e) {
      startPolling();
      return;
    }
    net.es = es;
    es.addEventListener('open', () => {
      if (net.es !== es) return;
      net.fails = 0;
      setMode('live');
      fetchRoom().catch(() => {});
    });
    es.addEventListener('put', (ev) => onStream(ev.data));
    es.addEventListener('patch', (ev) => onStream(ev.data));
    es.onerror = () => {
      if (net.es !== es) return;
      try { es.close(); } catch (e) { /* 무시 */ }
      net.es = null;
      if (navigator.onLine === false) { setMode('offline'); return; }
      startPolling();
    };
  }

  function closeStream() {
    if (net.es) {
      try { net.es.close(); } catch (e) { /* 무시 */ }
      net.es = null;
    }
  }

  function startPolling() {
    closeStream();
    if (!roomReady()) { setMode('local'); return; }
    if (net.pollTimer) return;
    setMode('polling');
    const tick = () => {
      fetchRoom().then(() => { net.fails = 0; if (net.mode !== 'polling') setMode('polling'); })
        .catch(() => {
          net.fails += 1;
          if (navigator.onLine === false) setMode('offline');
          else if (net.fails >= 3) setMode('error');
        });
    };
    tick();
    net.pollTimer = setInterval(tick, POLL_MS);
  }

  function stopPolling() {
    if (net.pollTimer) { clearInterval(net.pollTimer); net.pollTimer = null; }
  }

  function onStream(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg) return;
    if (msg.path === '/' && msg.data && typeof msg.data === 'object') applyRoom(msg.data);
    else fetchRoom();
  }

  function fetchRoom() {
    return fbGet(roomUrl()).then((data) => {
      applyRoom(data);
      return data;
    });
  }

  function applyRoom(data) {
    const room = (data && typeof data === 'object') ? data : {};
    const remote = room.records && typeof room.records === 'object' ? room.records : {};
    const byId = new Map(state.records.map((r) => [r.id, r]));
    let changed = false;

    Object.keys(remote).forEach((id) => {
      const clean = normalizeRecord({ ...remote[id], id });
      if (!clean) return;
      const local = byId.get(id);
      if (!local || (Number(clean.updatedAt) || 0) > (Number(local.updatedAt) || 0)) {
        if (local) Object.assign(local, clean);
        else { state.records.push(clean); byId.set(id, clean); }
        changed = true;
      }
    });

    if (changed) {
      persist();
      render();
      pushDirtyToRemote(remote);
    }

    if (!net.synced) {
      net.synced = true;
      pushLocalMissing(remote);
      flushDirty();
      if (net.mode === 'live' || net.mode === 'polling') {
        showToast(`부부 방 ${share.room} 연결 · 기록 ${state.records.filter((r) => !r.deleted).length}개`);
      }
    }
  }

  function pushDirtyToRemote(remote) {
    state.records.forEach((r) => {
      if (remote[r.id]) return;
      if (net.dirty.has(r.id)) return;
      fbRequest('PUT', recordUrl(r.id), r).catch(() => {
        net.dirty.add(r.id);
        persistDirty();
      });
    });
  }

  function pushLocalMissing(remote) {
    state.records.forEach((r) => {
      if (remote[r.id]) return;
      if (net.dirty.has(r.id)) return;
      fbRequest('PUT', recordUrl(r.id), r).catch(() => {
        net.dirty.add(r.id);
        persistDirty();
      });
    });
  }

  function pushRecord(rec) {
    if (!roomReady()) return;
    if (net.mode === 'local' || net.mode === 'offline') {
      net.dirty.add(rec.id);
      persistDirty();
      return;
    }
    fbRequest('PUT', recordUrl(rec.id), rec).then(() => {
      net.dirty.delete(rec.id);
      persistDirty();
    }).catch(() => {
      net.dirty.add(rec.id);
      persistDirty();
    });
  }

  function flushDirty() {
    if (!roomReady() || net.flushing || !net.dirty.size) return;
    net.flushing = true;
    const ids = Array.from(net.dirty);
    const jobs = ids.map((id) => {
      const rec = state.records.find((r) => r.id === id);
      if (!rec) { net.dirty.delete(id); return Promise.resolve(); }
      return fbRequest('PUT', recordUrl(id), rec).then(() => { net.dirty.delete(id); }).catch(() => {});
    });
    Promise.all(jobs).then(() => {
      persistDirty();
      net.flushing = false;
    });
  }

  function saveShareFromSheet() {
    const room = normRoom($('roomInput').value);
    if (!roomValid(room)) {
      shake($('roomInput'));
      showToast('방 코드를 2~12글자로 정해 주세요');
      return;
    }
    const changed = room !== share.room;
    share.room = room;
    persistShare();
    connectShare({ announce: true });
    renderShareState();
    if (changed) showToast(`부부 방 ${room} · 초대 링크를 보내 보세요`);
  }

  function leaveShare() {
    share.room = '';
    persistShare();
    closeStream();
    stopPolling();
    setMode('local');
    renderShareState();
    showToast('부부 공유를 껐어요 · 이 기기에만 저장돼요');
  }

  async function copyInvite() {
    if (!share.room) return;
    const link = inviteLink();
    try {
      await navigator.clipboard.writeText(link);
      showToast('초대 링크를 복사했어요 🔗');
    } catch (e) {
      showToast(`초대 링크 · ${link}`);
    }
  }

  /* ───────── 백업 / 복원 ───────── */
  function backup() {
    const payload = {
      app: 'baby-med',
      version: VERSION,
      exportedAt: new Date().toISOString(),
      records: state.records,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `baby-med-backup-${localKey()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast('백업 파일을 내려받았어요');
  }

  function askConfirm(title, desc, okLabel) {
    $('confirmTitle').textContent = title;
    $('confirmDesc').textContent = desc || '';
    $('confirmOk').textContent = okLabel || '확인';
    show('confirmWrap');
    return new Promise((resolve) => { confirmResolver = resolve; });
  }
  function resolveConfirm(value) {
    hide('confirmWrap');
    const fn = confirmResolver;
    confirmResolver = null;
    if (fn) fn(value);
  }

  async function restoreFromFile(file) {
    if (!file || restoreBusy) return;
    restoreBusy = true;
    let data = null;
    try {
      data = JSON.parse(await file.text());
    } catch (err) {
      restoreBusy = false;
      showToast('백업 파일을 읽을 수 없어요');
      return;
    }
    const list = Array.isArray(data) ? data : (data && data.records);
    if (!Array.isArray(list)) {
      restoreBusy = false;
      showToast('백업 파일이 아니에요');
      return;
    }
    const clean = list.map(normalizeRecord).filter(Boolean);
    if (!clean.length) {
      restoreBusy = false;
      showToast('불러올 기록이 없어요');
      return;
    }

    const ok = await askConfirm(`${clean.length}개 기록을 불러올까요?`, '지금 있는 기록은 백업에 있는 내용으로 바뀌어요.', '불러오기');
    if (!ok) {
      restoreBusy = false;
      return;
    }

    const prev = state.records.slice();
    state.records = clean;
    if (!safePersist()) {
      state.records = prev;
      restoreBusy = false;
      showToast('저장 공간이 부족해 불러오지 못했어요');
      return;
    }
    const merged = new Map();
    clean.forEach((r) => merged.set(r.id, r));
    state.records = Array.from(merged.values());
    state.records.forEach((r) => pushRecord(r));
    render();
    hide('setWrap');
    showToast(`${clean.length}개 기록을 불러왔어요`);
    restoreBusy = false;
  }

  function safePersist() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ records: state.records, savedAt: Date.now() }));
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ───────── 이벤트 ───────── */
  function bind() {
    document.querySelectorAll('.seg-btn').forEach((b) => {
      b.addEventListener('click', () => setKind(b.dataset.kind));
    });
    $('brandHome').addEventListener('click', () => setKind('med'));

    $('addMedBtn').addEventListener('click', () => openMed(null));
    $('addVisitBtn').addEventListener('click', () => openVisit(null));

    $('medList').addEventListener('click', (e) => {
      const item = e.target.closest('.card-item');
      if (!item) return;
      openMed(item.dataset.id);
    });
    $('visitList').addEventListener('click', (e) => {
      const item = e.target.closest('.card-item');
      if (!item) return;
      openVisit(item.dataset.id);
    });

    /* 약 폼 */
    $('medName').addEventListener('input', renderNameQuick);
    $('medName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveMed(); } });
    $('medNameQuick').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      $('medName').value = btn.dataset.name;
      renderNameQuick();
    });
    $('medShape').addEventListener('click', (e) => {
      const btn = e.target.closest('.shape');
      if (!btn) return;
      draft.form = btn.dataset.form;
      renderShape();
      /* 제형 추천 단위 — 사용자가 직접 고른 단위나 수정 모드에는 손대지 않는다 */
      if (!draft.unitTouched) {
        const unit = FORM_UNIT[draft.form];
        if (unit) showDoseDial(unit, DOSE_UNIT_MAP[unit].def);
        else hideDoseDial();
      }
    });
    $('medDose').addEventListener('input', () => {
      if (draft) draft.unitTouched = true;
      syncDoseFromInput();
    });
    $('medDoseUnits').addEventListener('click', (e) => {
      const btn = e.target.closest('.unit-chip');
      if (!btn) return;
      const unit = btn.dataset.unit;
      if (!DOSE_UNIT_MAP[unit]) return;
      if (draft) draft.unitTouched = true;
      const p = parseDose($('medDose').value);
      if (p.unit === unit && p.value != null) showDoseDial(unit, p.value);
      else showDoseDial(unit, DOSE_UNIT_MAP[unit].def, { write: true });
    });
    $('medDoseScroll').addEventListener('scroll', () => {
      if (!dialItems.length) return;
      const i = Math.max(0, Math.min(dialItems.length - 1, Math.round($('medDoseScroll').scrollTop / dialH())));
      if (i !== dialIndex) paintDial(i);
      if (dialAuto) return;
      clearTimeout(dialWriteTimer);
      dialWriteTimer = setTimeout(() => { if (!dialAuto) writeDialValue(dialIndex); }, 90);
    }, { passive: true });
    $('medDoseScroll').addEventListener('click', (e) => {
      const it = e.target.closest('.dial-item');
      if (!it) return;
      const idx = Number(it.dataset.idx);
      placeDial(idx, true);
      writeDialValue(idx);
    });
    $('medNow').addEventListener('click', () => { $('medAt').value = toLocalInput(new Date()); });
    $('medSymChips').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      const s = btn.dataset.sym;
      const i = draft.symptoms.indexOf(s);
      if (i >= 0) draft.symptoms.splice(i, 1);
      else if (draft.symptoms.length < 10) draft.symptoms.push(s);
      renderSymChips();
    });
    const addSym = () => {
      const v = $('medSymInput').value.trim().slice(0, 12);
      if (!v) return;
      if (!draft.symptoms.includes(v)) draft.symptoms.push(v);
      $('medSymInput').value = '';
      renderSymChips();
    };
    $('medSymAdd').addEventListener('click', addSym);
    $('medSymInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addSym(); } });
    $('medWho').addEventListener('click', (e) => {
      const btn = e.target.closest('.who-btn');
      if (btn) setDraftWho('medWho', btn.dataset.who);
    });
    $('medPhotos').addEventListener('click', (e) => {
      const del = e.target.closest('[data-photo-del]');
      if (del) {
        draft.photos.splice(Number(del.dataset.photoDel), 1);
        renderPhotos();
        return;
      }
      const add = e.target.closest('[data-photo-add]');
      if (add) { pendingPhotoKind = 'receipt'; $('medPhotoFile').click(); return; }
      const shot = e.target.closest('[data-photo]');
      if (shot) {
        const p = draft.photos[Number(shot.dataset.photo)];
        if (p) openViewer(p.src, `${photoTagLabel(p.kind)} 사진`);
      }
    });
    $('medPhotoFile').addEventListener('change', async (e) => {
      await addPhotos(e.target.files, 'receipt');
      e.target.value = '';
    });
    $('medSave').addEventListener('click', saveMed);
    $('medDelete').addEventListener('click', deleteMed);

    /* 병원 폼 */
    $('visitHospital').addEventListener('input', renderHospitalQuick);
    $('visitHospitalQuick').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      $('visitHospital').value = btn.dataset.hospital;
      renderHospitalQuick();
    });
    $('visitNow').addEventListener('click', () => { $('visitAt').value = toLocalInput(new Date()); });
    $('visitWho').addEventListener('click', (e) => {
      const btn = e.target.closest('.who-btn');
      if (btn) setDraftWho('visitWho', btn.dataset.who);
    });
    $('visitRxAdd').addEventListener('click', () => { pendingPhotoKind = 'rx'; $('visitPhotoFile').click(); });
    $('visitReceiptAdd').addEventListener('click', () => { pendingPhotoKind = 'receipt'; $('visitPhotoFile').click(); });
    $('visitPhotos').addEventListener('click', (e) => {
      const del = e.target.closest('[data-photo-del]');
      if (del) {
        draft.photos.splice(Number(del.dataset.photoDel), 1);
        renderPhotos();
        return;
      }
      const add = e.target.closest('[data-photo-add]');
      if (add) { pendingPhotoKind = 'receipt'; $('visitPhotoFile').click(); return; }
      const shot = e.target.closest('[data-photo]');
      if (shot) {
        const p = draft.photos[Number(shot.dataset.photo)];
        if (p) openViewer(p.src, `${photoTagLabel(p.kind)} 사진`);
      }
    });
    $('visitPhotoFile').addEventListener('change', async (e) => {
      await addPhotos(e.target.files, pendingPhotoKind);
      e.target.value = '';
    });
    $('visitSave').addEventListener('click', saveVisit);
    $('visitDelete').addEventListener('click', deleteVisit);

    /* 시트 닫기 */
    $('medClose').addEventListener('click', () => hide('medWrap'));
    $('visitClose').addEventListener('click', () => hide('visitWrap'));
    $('setClose').addEventListener('click', () => hide('setWrap'));
    ['medWrap', 'visitWrap', 'setWrap'].forEach((id) => {
      $(id).addEventListener('click', (e) => {
        if (e.target === $(id)) hide(id);
      });
    });

    /* 설정 · 공유 */
    $('setBtn').addEventListener('click', () => {
      renderShareState();
      show('setWrap');
    });
    $('linkSave').addEventListener('click', saveShareFromSheet);
    $('linkLeave').addEventListener('click', leaveShare);
    $('linkInvite').addEventListener('click', copyInvite);
    $('roomNew').addEventListener('click', () => { $('roomInput').value = randomRoom(); });
    $('roomInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveShareFromSheet(); });

    /* 백업/복원 */
    $('backupBtn').addEventListener('click', backup);
    $('restoreBtn').addEventListener('click', () => $('restoreInput').click());
    $('restoreInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) restoreFromFile(file);
      e.target.value = '';
    });

    /* 사진 크게 보기 */
    $('viewerClose').addEventListener('click', closeViewer);

    /* 확인 */
    $('confirmOk').addEventListener('click', () => resolveConfirm(true));
    $('confirmCancel').addEventListener('click', () => resolveConfirm(false));
    $('confirmWrap').addEventListener('click', (e) => { if (e.target === $('confirmWrap')) resolveConfirm(false); });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('cropWrap').hidden) return;   // 크롭 화면이 알아서 닫는다
      if (!$('photoViewer').hidden) closeViewer();
      else if (!$('confirmWrap').hidden) resolveConfirm(false);
      else if (!$('setWrap').hidden) hide('setWrap');
      else if (!$('medWrap').hidden) hide('medWrap');
      else if (!$('visitWrap').hidden) hide('visitWrap');
    });

    window.addEventListener('online', () => { if (roomReady()) connectShare(); });
    window.addEventListener('offline', () => { if (roomReady()) setMode('offline'); });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') renderSummaries();
    });
  }

  /* ───────── 시작 ───────── */
  function init() {
    load();
    $('medShape').innerHTML = '';
    renderNameQuick();
    renderDoseUnits();
    renderDoseHint();
    $('medSymChips').innerHTML = '';
    renderSummaries();
    renderList('med');
    renderList('visit');
    bind();
    setKind('med', { silent: true });
    setDraftWho('medWho', who);
    renderWhoLabel();
    $('appNote').textContent = `우리 아기 약·병원 v${VERSION} · 기록 ${state.records.filter((r) => !r.deleted).length}개`;

    if (roomReady()) {
      setMode('connecting');
      setTimeout(() => connectShare(), 350);
    } else {
      setMode('local');
    }

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    setInterval(() => {
      if (document.visibilityState === 'visible' && !anyModalOpen()) renderSummaries();
    }, 20000);

    window.__babymed = {
      version: VERSION,
      get records() { return state.records.map((r) => ({ ...r })); },
      get who() { return who; },
      get kind() { return currentKind; },
      get mode() { return net.mode; },
      get share() { return { url: share.url, room: share.room }; },
      get summary() {
        const m = medStats();
        const v = visitStats();
        return {
          lastMed: m.last ? { name: m.last.name, at: m.last.at, elapsedMs: m.elapsed } : null,
          medToday: m.today,
          medMonthCost: m.cost,
          recentHospital: v.recent ? v.recent.hospital : null,
          visitMonthCount: v.monthCount,
          visitMonthCost: v.cost,
        };
      },
      elapsedText,
      openMed,
      openVisit,
      parseDose,
      dial: () => ({
        hidden: $('medDoseDial').hidden,
        unit: dialUnit,
        index: dialIndex,
        count: dialItems.length,
        step: DOSE_STEP,
        value: dialItems[dialIndex] ? dialItems[dialIndex].value : null,
        label: dialItems[dialIndex] ? dialItems[dialIndex].label : null,
      }),
      maxPhotos: { ...MAX_PHOTOS },
      photos: () => (draft ? draft.photos.map((p) => ({ kind: p.kind, len: p.src.length })) : []),
      photoSrcs: () => (draft ? draft.photos.map((p) => p.src) : []),
      crop: () => cropper.state(),
      draft: () => (draft ? JSON.parse(JSON.stringify({ ...draft, photos: draft.photos.map((p) => ({ kind: p.kind })) })) : null),
    };
    document.documentElement.dataset.ready = '1';
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
