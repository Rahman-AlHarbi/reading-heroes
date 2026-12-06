/* wall.js – جدارية الأثر (لوحة المتصدرين) */
import { fetchLeaderboard, fetchWeeklyBoard, fetchOverallRank, WEEKLY_TRACKING } from './firebase.js';

const TOP_N = 30;          // عدد الأسماء في الترتيب العام
const MIN_ANSWERS = 10;    // حد أدنى من الأسئلة لاحتساب التحسّن
const PULSE_MS = 4200;

const TABS = [
  { id: 'weekly',   label: 'هذا الأسبوع',   note: 'تبدأ النقاط الأسبوعية من الصفر كل يوم أحد.' },
  { id: 'overall',  label: 'الترتيب العام', note: 'مجموع النقاط منذ بداية المسابقة.' },
  { id: 'improved', label: 'الأكثر تقدّمًا', note: `المعيار: دقة إجاباتك هذا الأسبوع مقارنةً بمعدلك السابق، بعد الإجابة عن ${MIN_ANSWERS} أسئلة على الأقل.` }
];

const RANK_WORDS = ['الأول', 'الثاني', 'الثالث'];

let S = null;          // حالة الجدارية الحالية
let pulseTimer = null;

/* ---------- أدوات مساعدة ---------- */
const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Number(n || 0).toLocaleString('en-US');
const pad = n => String(n).padStart(2, '0');
const num = (n, extra = '') => `<span class="w-num" dir="ltr"${extra}>${fmt(n)}</span>`;

/** الاسم الأول واسم الأب بأسلوب موحد */
function shortName(name) {
  const t = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!t.length) return 'قارئ';
  const out = [];
  for (let i = 0; i < t.length && out.length < 2; i++) {
    // "عبد الرحمن" تُعامل كاسم واحد
    if ((t[i] === 'عبد' || t[i] === 'أبو') && t[i + 1]) { out.push(t[i] + t[i + 1]); i++; }
    else out.push(t[i]);
  }
  return out.join(' ');
}
const initial = name => (String(name || '').trim().charAt(0) || '؟');

/** صيغ العدد والمعدود */
function pointsCount(n) {
  if (n === 1) return 'نقطة واحدة';
  if (n === 2) return 'نقطتان';
  if (n >= 3 && n <= 10) return `${num(n)} نقاط`;
  return `${num(n)} نقطة`;
}
function gapSentence(n) {
  if (n === 1) return 'نقطة واحدة تفصل بين الأول والثاني';
  if (n === 2) return 'نقطتان تفصلان بين الأول والثاني';
  if (n >= 3 && n <= 10) return `${num(n)} نقاط تفصل بين الأول والثاني`;
  return `${num(n)} نقطة تفصل بين الأول والثاني`;
}
function ranksPhrase(n) {
  if (n === 1) return 'مركزًا واحدًا';
  if (n === 2) return 'مركزين';
  if (n >= 3 && n <= 10) return `${num(n)} مراكز`;
  return `${num(n)} مركزًا`;
}
function readersSentence(n) {
  if (n === 1) return 'قارئ واحد صنع أثرًا هذا الأسبوع';
  if (n === 2) return 'قارئان صنعا أثرًا هذا الأسبوع';
  if (n >= 3 && n <= 10) return `${num(n)} قرّاء صنعوا أثرًا هذا الأسبوع`;
  return `${num(n)} قارئًا صنعوا أثرًا هذا الأسبوع`;
}
const riyadhDay = () => new Date(Date.now() + 3 * 3600 * 1000).getUTCDay();
const todayKey = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);

/* ---------- لقطة الزيارة السابقة (لمؤشرات تغيّر المركز) ---------- */
function loadSnap(key) {
  try { return JSON.parse(localStorage.getItem(key)) || null; } catch (e) { return null; }
}
function saveSnap(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* تجاهل */ }
}

/* ---------- تجهيز البيانات ---------- */
function normalize(d) {
  const ans = d.totalAnswered || 0;
  return {
    uid: d.uid || null,
    name: d.name || '',
    className: d.className || '',
    xp: d.xp || 0,
    textsCompleted: d.textsCompleted || 0,
    acc: ans > 0 ? Math.round(((d.totalCorrect || 0) / ans) * 100) : null,
    raw: d
  };
}

function weeklyList(docs) {
  return docs.map(d => {
    const e = normalize(d);
    e.score = Math.max(0, (d.xp || 0) - (d.weekStartXp || 0));
    return e;
  }).filter(e => e.score > 0).sort((a, b) => b.score - a.score);
}

function improvedList(docs) {
  return docs.map(d => {
    const baseAns = d.weekStartAnswered || 0;
    const weekAns = (d.totalAnswered || 0) - baseAns;
    if (baseAns < MIN_ANSWERS || weekAns < MIN_ANSWERS) return null;
    const baseAcc = (d.weekStartCorrect || 0) / baseAns;
    const weekAcc = ((d.totalCorrect || 0) - (d.weekStartCorrect || 0)) / weekAns;
    const gain = Math.round((weekAcc - baseAcc) * 100);
    if (gain <= 0) return null;
    const e = normalize(d);
    e.score = gain;
    e.weekAns = weekAns;
    return e;
  }).filter(Boolean).sort((a, b) => b.score - a.score || b.weekAns - a.weekAns);
}

async function loadTab(tab) {
  const ctx = S.ctx;
  if (tab === 'overall') {
    let list = await fetchLeaderboard(TOP_N);
    let offline = false;
    if (!list) { list = ctx.localBoard(TOP_N); offline = true; }
    const entries = list.map(d => { const e = normalize(d); e.score = e.xp; return e; });
    return { entries, offline };
  }
  if (!WEEKLY_TRACKING) return { entries: [], pending: true };
  if (!S.weeklyDocs) {
    const docs = await fetchWeeklyBoard();
    if (!docs) return { error: true };
    S.weeklyDocs = docs;
  }
  return { entries: tab === 'weekly' ? weeklyList(S.weeklyDocs) : improvedList(S.weeklyDocs) };
}

function isMe(e) {
  const { uid, profile } = S.ctx;
  if (uid && e.uid) return e.uid === uid;
  return !!profile && e.name === profile.name && e.className === profile.className;
}

/* ---------- القوالب ---------- */
function scoreHTML(e, tab, big) {
  if (tab === 'improved') {
    return `<span class="wcard-score"><span class="w-num" dir="ltr" data-count="${e.score}" data-prefix="+" data-suffix="%">+${e.score}%</span><span class="wcard-unit">تحسّن في الدقة</span></span>`;
  }
  const unit = tab === 'weekly' ? 'نقطة هذا الأسبوع' : 'نقطة';
  return `<span class="wcard-score${big ? ' is-big' : ''}">${num(e.score, ` data-count="${e.score}"`)}<span class="wcard-unit">${unit}</span></span>`;
}

function moveHTML(e, rank) {
  if (S.tab !== 'overall' || !S.prevRanks || !e.uid) return '';
  const before = S.prevRanks[e.uid];
  if (!before) return S.hasPrev ? '<span class="wcard-move is-new">جديد</span>' : '';
  const up = before - rank;
  if (up <= 0) return ''; // لا نعرض التراجع حتى لا يُحرج أحد
  const words = up === 1 ? 'مركزًا واحدًا' : up === 2 ? 'مركزين' : up <= 10 ? `${up} مراكز` : `${up} مركزًا`;
  return `<span class="wcard-move" role="img" aria-label="تقدّم ${words} منذ زيارتك السابقة"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.5 10 8H2z" fill="currentColor"/></svg>${num(up)}</span>`;
}

function detailsHTML(e, id) {
  const rows = [];
  if (e.className) rows.push(`<div><dt>الصف</dt><dd><bdi>${esc(e.className)}</bdi></dd></div>`);
  rows.push(`<div><dt>النصوص المقروءة</dt><dd>${num(e.textsCompleted)}</dd></div>`);
  if (e.acc !== null) rows.push(`<div><dt>دقة الإجابات</dt><dd><span class="w-num" dir="ltr">${e.acc}%</span></dd></div>`);
  if (S.tab !== 'overall') rows.push(`<div><dt>الرصيد الكلي</dt><dd>${num(e.xp)}</dd></div>`);
  return `<div class="wcard-details" id="${id}" aria-hidden="true"><div class="wcard-details-in"><dl>${rows.join('')}</dl></div></div>`;
}

function cardHTML(e, rank, i) {
  const me = isMe(e);
  const top = rank <= 3;
  const id = `wd-${S.tab}-${rank}`;
  const tag = S.tab === 'improved' ? ''
            : rank === 1 ? '<span class="wcard-tag">في الصدارة</span>'
            : rank === 2 ? '<span class="wcard-tag">يطارد الصدارة</span>' : '';
  const label = top ? `<span class="sr-only">المركز ${RANK_WORDS[rank - 1]}: </span>` : `<span class="sr-only">المركز ${rank}: </span>`;
  return `
    <article class="wcard ${top ? 'wcard--r' + rank : 'wcard--rest'}${me ? ' is-me' : ''}" data-uid="${esc(e.uid || e.name)}" style="--i:${i}">
      <button type="button" class="wcard-hit" aria-expanded="false" aria-controls="${id}">
        <span class="wcard-glyph" aria-hidden="true">${esc(initial(shortName(e.name)))}</span>
        <span class="wcard-top">
          <span class="wcard-rank" aria-hidden="true"><span class="w-num" dir="ltr">${pad(rank)}</span></span>
          ${moveHTML(e, rank)}
        </span>
        <span class="wcard-bottom">
          ${tag}
          <span class="wcard-name">${label}${esc(shortName(e.name))}${me ? '<span class="wcard-you">أنت</span>' : ''}</span>
          ${scoreHTML(e, S.tab, top)}
        </span>
      </button>
      ${detailsHTML(e, id)}
    </article>`;
}

function pulseMessages(entries) {
  const msgs = [];
  const tab = S.tab;
  if (tab !== 'improved' && entries.length >= 2) {
    const a = entries[0].score, b = entries[1].score, gap = a - b;
    if (gap === 0) msgs.push('تعادل على الصدارة بين الأول والثاني');
    else {
      msgs.push(gapSentence(gap));
      if (gap <= Math.max(20, a * 0.05)) msgs.push('منافسة متقاربة على الصدارة');
    }
  }
  if (tab === 'overall' && S.hasPrev && S.prevLeader && entries[0] && entries[0].uid && S.prevLeader !== entries[0].uid) {
    msgs.push('متصدر جديد للجدارية');
  }
  if (tab === 'overall' && S.myClimb > 0) msgs.push(`تقدّمتَ ${ranksPhrase(S.myClimb)} منذ زيارتك السابقة`);
  if (tab === 'weekly') {
    if (riyadhDay() === 0) msgs.push('بداية أسبوع، وفرصة جديدة للجميع');
    if (entries.length > 0) msgs.push(readersSentence(entries.length));
  }
  return msgs;
}

function pulseHTML(msgs) {
  if (!msgs.length) return '';
  return `
    <div class="wall-pulse">
      <span class="wall-pulse-label"><span class="wall-pulse-dot" aria-hidden="true"></span>نبض المنافسة</span>
      <span class="wall-pulse-msg">${msgs[0]}</span>
    </div>`;
}

function meHTML(myRank) {
  const { profile, progress, xpPerLevel } = S.ctx;
  if (!profile) return '';
  const xp = progress.xp || 0;
  const per = xpPerLevel || 200;
  const level = Math.floor(xp / per) + 1;
  const into = xp - (level - 1) * per;
  const remain = per - into;
  const pct = Math.round((into / per) * 100);
  const weekPts = WEEKLY_TRACKING ? (S.myWeekly ?? 0) : null;

  let quote = 'اصنع أثرك.';
  if (myRank === 1) quote = 'إنجازك اليوم بداية لإنجاز أكبر.';
  else if (S.myClimb > 0) quote = 'تقدّم على نفسك.';
  else if (weekPts > 0) quote = 'كل قراءة تصنع فرقًا.';

  if (S.pending) myRank = S.myOverallRank || null;
  const rankText = myRank ? `<span class="w-num" dir="ltr">${pad(myRank)}</span>`
                          : `<span class="wall-me-na">${S.pending || S.tab === 'overall' ? '—' : 'لم يظهر بعد'}</span>`;
  const rankLabel = S.pending || S.tab === 'overall' ? 'ترتيبك العام'
                  : S.tab === 'weekly' ? 'ترتيبك هذا الأسبوع' : 'ترتيبك في التقدّم';

  return `
    <section class="wall-me${S.celebrate ? ' is-celebrating' : ''}" aria-labelledby="wall-me-title">
      <span class="wall-me-glyph" aria-hidden="true">${esc(initial(shortName(profile.name)))}</span>
      <div class="wall-me-head">
        <h2 id="wall-me-title">أثرك</h2>
        <p class="wall-me-quote">${quote}</p>
      </div>
      <dl class="wall-me-stats">
        <div><dt>${rankLabel}</dt><dd>${rankText}</dd></div>
        <div><dt>رصيدك</dt><dd>${num(xp, ` data-count="${xp}"`)} <small>نقطة</small></dd></div>
        ${weekPts !== null ? `<div><dt>هذا الأسبوع</dt><dd>${num(weekPts)} <small>نقطة</small></dd></div>` : ''}
      </dl>
      <div class="wall-me-level">
        <div class="wall-me-level-row">
          <span>المستوى ${num(level)}</span>
          <span>المتبقي للمستوى ${num(level + 1)}: ${pointsCount(remain)}</span>
        </div>
        <div class="wall-me-bar" role="progressbar" aria-label="التقدّم نحو المستوى التالي" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
          <span style="--p:${pct}%"></span>
        </div>
      </div>
    </section>`;
}

function stateHTML(kind) {
  const tab = S.tab;
  let title = '', text = '', action = '';
  if (kind === 'error') {
    title = 'تعذّر تحميل الجدارية';
    text = 'تحقّق من اتصالك بالإنترنت ثم حاول مرة أخرى.';
    action = '<button type="button" class="wall-retry">إعادة المحاولة</button>';
  } else if (kind === 'pending') {
    title = tab === 'weekly' ? 'الترتيب الأسبوعي قادم قريبًا' : 'ترتيب الأكثر تقدّمًا قادم قريبًا';
    text = tab === 'weekly'
      ? 'ستبدأ فيه المنافسة من الصفر كل أسبوع، ليكون لكل قارئ فرصة جديدة.'
      : 'سيُبرز القرّاء الذين تحسّنت دقة إجاباتهم مقارنةً بمعدلهم السابق.';
  } else if (tab === 'weekly') {
    title = 'بداية أسبوع، وفرصة جديدة للجميع';
    text = 'أول نص تقرؤه هذا الأسبوع يضع اسمك في الجدارية.';
  } else if (tab === 'improved') {
    title = 'لا توجد أسماء بعد';
    text = `يظهر هنا من تحسّنت دقة إجاباته هذا الأسبوع بعد الإجابة عن ${MIN_ANSWERS} أسئلة على الأقل.`;
  } else {
    title = 'الجدارية بانتظار أول الأسماء';
    text = 'اقرأ نصًّا وأجب عن أسئلته ليظهر اسمك هنا.';
  }
  return `<div class="wall-state"><span class="wall-state-glyph" aria-hidden="true">أثر</span><h2>${title}</h2><p>${text}</p>${action}</div>`;
}

function skeletonHTML() {
  return `
    <div class="wall-skel" aria-hidden="true">
      <div class="wall-top"><div class="sk sk-r1"></div><div class="sk"></div><div class="sk"></div></div>
      <div class="wall-rest"><div class="sk sk-sm"></div><div class="sk sk-sm"></div><div class="sk sk-sm"></div><div class="sk sk-sm"></div></div>
    </div>
    <p class="sr-only">جارٍ تحميل الجدارية…</p>`;
}

/* ---------- الحركة ---------- */
function captureRects(root) {
  const m = new Map();
  root.querySelectorAll('.wcard[data-uid]').forEach(el => m.set(el.dataset.uid, el.getBoundingClientRect()));
  return m;
}
function playFlip(root, before) {
  if (reduceMotion() || !before.size) return;
  root.querySelectorAll('.wcard[data-uid]').forEach(el => {
    const old = before.get(el.dataset.uid);
    if (!old || !el.animate) return;
    const now = el.getBoundingClientRect();
    const dx = old.left - now.left, dy = old.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.classList.add('no-enter');
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
      { duration: 320, easing: 'cubic-bezier(.2,.7,.2,1)' });
  });
}
function runCounters(root) {
  const els = root.querySelectorAll('[data-count]');
  if (reduceMotion()) return;
  els.forEach(el => {
    const to = Number(el.dataset.count) || 0;
    const key = (el.closest('[data-uid]')?.dataset.uid || 'me') + ':' + S.tab;
    const from = S.counts.has(key) ? S.counts.get(key) : 0;
    S.counts.set(key, to);
    if (from === to) return;
    const pre = el.dataset.prefix || '', suf = el.dataset.suffix || '';
    const t0 = performance.now(), dur = 700;
    const step = t => {
      const k = Math.min(1, (t - t0) / dur);
      const v = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)));
      el.textContent = pre + fmt(v) + suf;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
function startPulse(root, msgs) {
  clearInterval(pulseTimer);
  const box = root.querySelector('.wall-pulse-msg');
  if (!box || msgs.length < 2 || reduceMotion()) return;
  let i = 0;
  pulseTimer = setInterval(() => {
    if (!document.body.contains(box)) { clearInterval(pulseTimer); return; }
    box.classList.add('is-out');
    setTimeout(() => {
      i = (i + 1) % msgs.length;
      box.innerHTML = msgs[i];
      box.classList.remove('is-out');
    }, 220);
  }, PULSE_MS);
}

/* ---------- العرض ---------- */
async function renderBody(animateFrom) {
  const body = S.root.querySelector('.wall-body');
  const tab = S.tab;
  const tabInfo = TABS.find(t => t.id === tab);
  S.root.querySelector('.wall-note').textContent = tabInfo.note;

  if (!S.cache[tab]) {
    body.innerHTML = skeletonHTML();
    S.cache[tab] = await loadTab(tab);
    if (S.tab !== tab) return; // انتقل الطالب لتبويب آخر أثناء التحميل
  }
  const res = S.cache[tab];

  // ترتيب الطالب الحالي
  const entries = res.entries || [];
  let myRank = null;
  const myIdx = entries.findIndex(isMe);
  if (myIdx >= 0) myRank = myIdx + 1;
  if (WEEKLY_TRACKING && S.weeklyDocs && S.ctx.uid) {
    const mine = weeklyList(S.weeklyDocs).find(e => e.uid === S.ctx.uid);
    S.myWeekly = mine ? mine.score : 0;
  }
  if (tab === 'overall') {
    if (!myRank && S.ctx.profile && !res.offline && S.ctx.uid) {
      if (S.overallRank === undefined) S.overallRank = await fetchOverallRank(S.ctx.progress.xp || 0);
      myRank = S.overallRank;
      if (S.tab !== tab) return;
    }
    trackSnapshot(entries, myRank);
    S.myOverallRank = myRank;
  }

  S.pending = !!res.pending;
  let html;
  if (res.error) html = stateHTML('error');
  else if (res.pending) html = stateHTML('pending');
  else if (!entries.length) html = stateHTML('empty');
  else {
    const msgs = pulseMessages(entries);
    const top = entries.slice(0, 3).map((e, i) => cardHTML(e, i + 1, i)).join('');
    const rest = entries.slice(3).map((e, i) => cardHTML(e, i + 4, i + 3)).join('');
    html = `
      <section class="wall-top" aria-label="المراكز الأولى">${top}</section>
      ${pulseHTML(msgs)}
      ${rest ? `<section class="wall-rest-wrap" aria-labelledby="wall-rest-title"><h2 id="wall-rest-title" class="wall-h2">بقية القرّاء</h2><div class="wall-rest">${rest}</div></section>` : ''}`;
    S.msgs = msgs;
  }
  if (res.offline && !res.error) html = '<p class="wall-offline">تعرض الجدارية آخر بيانات محفوظة على هذا الجهاز.</p>' + html;
  html += meHTML(myRank);

  body.innerHTML = html;
  body.classList.remove('is-fading');

  // تأثير ضوئي عند تحقيق الطالب المركز الأول
  if (myRank === 1 && !res.error) body.querySelector('.wcard--r1')?.classList.add('is-glow');

  playFlip(body, animateFrom || new Map());
  runCounters(body);
  startPulse(body, S.msgs || []);
  S.celebrate = false;
}

function trackSnapshot(entries, myRank) {
  if (S.snapDone) return;
  S.snapDone = true;
  const key = 'rh_wall_' + (S.ctx.uid || 'guest');
  const snap = loadSnap(key);
  const now = {
    ranks: Object.fromEntries(entries.filter(e => e.uid).map((e, i) => [e.uid, i + 1])),
    leader: entries[0] ? entries[0].uid : null,
    myRank: myRank || null,
    level: S.ctx.progress.level || 1
  };
  let prev = null;
  if (snap && snap.day === todayKey()) prev = snap.prev;
  else if (snap) prev = snap.cur;
  saveSnap(key, { day: todayKey(), prev, cur: now });

  if (prev) {
    S.hasPrev = true;
    S.prevRanks = prev.ranks || {};
    S.prevLeader = prev.leader;
    if (prev.myRank && myRank && prev.myRank > myRank) S.myClimb = prev.myRank - myRank;
    if ((prev.level && now.level > prev.level) || S.myClimb > 0) S.celebrate = true;
  }
}

function switchTab(tab) {
  if (!S || S.tab === tab) return;
  const body = S.root.querySelector('.wall-body');
  const before = captureRects(body);
  S.tab = tab;
  S.root.querySelectorAll('.wall-tab').forEach(b => {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
  });
  S.root.querySelector('.wall-tabs').style.setProperty('--tab-i', TABS.findIndex(t => t.id === tab));
  body.classList.add('is-fading');
  setTimeout(() => renderBody(before), reduceMotion() ? 0 : 160);
}

function bindEvents(root) {
  root.addEventListener('click', ev => {
    const tabBtn = ev.target.closest('.wall-tab');
    if (tabBtn) { switchTab(tabBtn.dataset.tab); return; }
    if (ev.target.closest('.wall-retry')) {
      delete S.cache[S.tab]; S.weeklyDocs = null; renderBody(); return;
    }
    const hit = ev.target.closest('.wcard-hit');
    if (hit) {
      const open = hit.getAttribute('aria-expanded') !== 'true';
      hit.setAttribute('aria-expanded', open ? 'true' : 'false');
      const card = hit.closest('.wcard');
      card.classList.toggle('is-open', open);
      card.querySelector('.wcard-details')?.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
  });
  root.querySelector('.wall-tabs').addEventListener('keydown', ev => {
    const order = TABS.map(t => t.id);
    let i = order.indexOf(S.tab);
    if (ev.key === 'ArrowLeft') i = (i + 1) % order.length;       // RTL: اليسار = التالي
    else if (ev.key === 'ArrowRight') i = (i - 1 + order.length) % order.length;
    else if (ev.key === 'Home') i = 0;
    else if (ev.key === 'End') i = order.length - 1;
    else return;
    ev.preventDefault();
    switchTab(order[i]);
    root.querySelector(`.wall-tab[data-tab="${order[i]}"]`).focus();
  });
}

/**
 * ctx: { uid, profile, progress, xpPerLevel, localBoard(count) }
 */
export function renderWall(container, ctx) {
  clearInterval(pulseTimer);
  const defTab = WEEKLY_TRACKING ? 'weekly' : 'overall';
  S = { ctx, tab: defTab, cache: {}, counts: new Map(), weeklyDocs: null,
        hasPrev: false, prevRanks: null, prevLeader: null, myClimb: 0, celebrate: false, snapDone: false };
  const ti = TABS.findIndex(t => t.id === defTab);

  container.innerHTML = `
    <div class="wall">
      <header class="wall-intro">
        <span class="wall-intro-glyph" aria-hidden="true">أثر</span>
        <h1 class="wall-title">جدارية الأثر</h1>
        <p class="wall-tagline">أسماء تصنع الأثر.</p>
      </header>
      <div class="wall-tabs" role="tablist" aria-label="أنظمة المنافسة" style="--tab-i:${ti}">
        <span class="wall-tabs-ind" aria-hidden="true"></span>
        ${TABS.map(t => `<button type="button" role="tab" class="wall-tab" data-tab="${t.id}" aria-selected="${t.id === defTab}" tabindex="${t.id === defTab ? 0 : -1}" aria-controls="wall-panel">${t.label}</button>`).join('')}
      </div>
      <p class="wall-note"></p>
      <div class="wall-body" id="wall-panel" role="tabpanel"></div>
      <a class="wall-back" href="#dashboard">العودة للرئيسية</a>
    </div>`;
  S.root = container.querySelector('.wall');
  bindEvents(S.root);
  renderBody();
}
