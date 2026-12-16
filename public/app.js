(function () {
  'use strict';
  var TYPES = ['Purchase', 'Payment', 'Refund', 'Fee/Interest'];
  var TABS = ['dashboard', 'transactions', 'cards', 'installments', 'billing', 'settings'];
  var state = null, tab = parseTab(), authStatus = 'pin', hubUrl = '';
  var pg = { tx: { page: 1, size: loadSize('tx') }, bill: { page: 1, size: loadSize('bill') } };
  function loadSize(k) { try { var n = Number(localStorage.getItem('kk-size-' + k)); return [10, 25, 50, 100].indexOf(n) >= 0 ? n : 25; } catch (e) { return 25; } }
  function saveSize(k, n) { try { localStorage.setItem('kk-size-' + k, String(n)); } catch (e) {} }
  var MAX_BACKUP_BYTES = 20 * 1024 * 1024;
  var pendingImport = null; // backup file waiting for confirmation in Settings
  var confirmDel = null, filt = freshFilt(), busy = false, opener = null;
  function freshFilt() { return { q: '', card: '', labels: [], match: 'any', pay: '' }; }
  var sel = new Set(), txView = { pageIds: [], matchIds: [] };
  var sortSt = { tx: { key: 'date', dir: 'desc' }, bill: { key: 'due', dir: 'desc' } };
  var LABEL_COLORS = [['#2F5FD0', 'Blue'], ['#7B3FBF', 'Purple'], ['#1E7B4F', 'Green'], ['#B26A00', 'Amber'], ['#B3261E', 'Red'], ['#0F766E', 'Teal'], ['#B0307A', 'Pink'], ['#44546A', 'Slate']];
  var MAX_TX_LABELS = 3, MAX_TENOR = 120;

  var $ = function (s) { return document.querySelector(s); };
  var t = window.I18N.t;
  // Translated text with user data escaped: every string var is HTML-escaped (numbers pass through).
  var te = function (key, vars) { var v = {}; for (var k in vars || {}) v[k] = typeof vars[k] === 'string' ? esc(vars[k]) : vars[k]; return t(key, v); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var fmt = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
  // Every amount shown as content goes through rp(), so "Hide amounts" (privacy.js) masks all of them.
  var rp = function (n) { return SuitePrivacy.hidden ? SuitePrivacy.MASK : fmt.format(Math.round(n || 0)); };
  // Transaction amount with a minus for payments and refunds; no stray sign next to the mask.
  var rpTx = function (x) { return (!SuitePrivacy.hidden && (x.type === 'Payment' || x.type === 'Refund') ? '−' : '') + rp(x.amount); };
  var pct = function (n) { return (n * 100).toFixed(1).replace('.', ',') + '%'; };
  function iso(d) { var p = function (x) { return String(x).padStart(2, '0'); }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
  function todayISO() { return iso(new Date()); }
  function addDays(n) { var d = new Date(); d.setDate(d.getDate() + n); return iso(d); }
  // Same rule as the server: one month later on the given day, or on the last day of a shorter month.
  function addMonths(s, n, day) {
    var d = new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1 + n, 1), last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day || Number(s.slice(8)), last));
    return iso(d);
  }
  function daysUntil(s) { return Math.round((new Date(s + 'T00:00:00') - new Date(todayISO() + 'T00:00:00')) / 864e5); }
  function dshow(s) { return s ? new Date(s + 'T00:00:00').toLocaleDateString(I18N.locale, { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }
  function parseTab() { var h = (location.hash || '').slice(1); return TABS.indexOf(h) >= 0 ? h : 'dashboard'; }

  /* ---------- icons (inline SVG, stroke-based) ---------- */
  var ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    transactions: '<path d="M7 7h13l-3-3"/><path d="M17 17H4l3 3"/>',
    cards: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19"/><path d="M6.5 15h4"/>',
    billing: '<rect x="3.5" y="4.5" width="17" height="16" rx="2.5"/><path d="M8 2.5v4M16 2.5v4M3.5 9.5h17"/><path d="M12 13v3l2 1"/>',
    installments: '<circle cx="12" cy="12" r="9"/><path d="M12 3v9h9"/>',
    settings: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5"/><path d="M5 12h11"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    system: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    download: '<path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/>',
    upload: '<path d="M12 16V4"/><path d="M7 9l5-5 5 5"/><path d="M5 20h14"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>',
    filter: '<path d="M4 7h16M7 12h10M10 17h4"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.75"/>',
    eyeoff: '<path d="M3 3l18 18M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.7M6.7 6.7C4 8.4 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.9-1.4M10 10a2.75 2.75 0 0 0 4 4"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/>',
    link: '<path d="M9.5 14.5l5-5"/><path d="M11 6.5l1.5-1.5a4.2 4.2 0 0 1 6 6L17 12.5"/><path d="M13 17.5L11.5 19a4.2 4.2 0 0 1-6-6L7 11.5"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><circle cx="12" cy="12" r="2.5"/>',
    hub: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>'
  };
  function icon(n, cls) { return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[n] || '') + '</svg>'; }

  /* ---------- theme ---------- */
  // Suite-wide setting (theme.js, localStorage "suite-theme"): applied before first paint and synced across tabs and apps.
  var THEMES = SuiteTheme.list;
  function themeBtn(cls) {
    var theme = SuiteTheme.value, next = SuiteTheme.next;
    var name = t('theme.' + theme);
    return '<button type="button" class="iconbtn ' + (cls || '') + '" data-act="theme" aria-label="' + esc(t('theme.aria', { name: name, next: t('theme.' + next).toLowerCase() })) + '" title="' + esc(t('theme.title', { name: name })) + '">' + icon(theme === 'system' ? 'system' : theme === 'light' ? 'sun' : 'moon') + '<span class="iconbtn-l">' + esc(t('theme.label', { name: name })) + '</span></button>';
  }
  // Theme changed here, in another tab or in another app: update the toggles in place (no re-render, so open sheets and typing survive).
  SuiteTheme.onChange(function (v) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-act="theme"]'), function (b) {
      var had = document.activeElement === b, tmp = document.createElement('div');
      tmp.innerHTML = themeBtn('compact');
      var nb = tmp.firstChild; b.replaceWith(nb); if (had) nb.focus();
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-act="settheme"]'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === v)); });
  });
  // Language toggle (EN / ID), right after the theme toggle; i18n.js handles the click via [data-lang-toggle].
  function langBtn() {
    var l = esc(t('lang.label'));
    return '<button type="button" class="iconbtn lang-btn compact" data-lang-toggle title="' + l + '" aria-label="' + l + '">' + I18N.code + '</button>';
  }

  /* ---------- hide amounts ---------- */
  // Suite-wide setting (privacy.js, localStorage "suite-hide"), synced across tabs and apps.
  function privacyTitle() { return t(SuitePrivacy.hidden ? 'privacy.show' : 'privacy.hide'); }
  function privacyIcon() { return icon(SuitePrivacy.hidden ? 'eyeoff' : 'eye'); }
  function privacyBtn() {
    return '<button type="button" class="iconbtn compact privacy-btn" data-act="privacy" aria-pressed="' + SuitePrivacy.hidden + '" aria-label="' + esc(t('privacy.hide')) + '" title="' + esc(privacyTitle()) + '">' + privacyIcon() + '</button>';
  }
  // Copy changed text from b into a. Both are renders of the same state, so only amounts differ; if the structure
  // moved on (e.g. the day changed), that part is replaced. The open sheet (#layer) is never touched.
  function syncText(a, b) {
    if (a.id === 'layer') return;
    if (a.nodeType === 3 && b.nodeType === 3) { if (a.data !== b.data) a.data = b.data; return; }
    var ac = Array.from(a.childNodes), bc = Array.from(b.childNodes);
    if (a.nodeName !== b.nodeName || ac.length !== bc.length) { a.replaceWith(b); return; }
    ac.forEach(function (n, i) { syncText(n, bc[i]); });
  }
  // Changed here, in another tab or in another app: update in place, so focus, scroll, open sheets and typing survive.
  SuitePrivacy.onChange(function (hidden) {
    if (!state || state.user.needsPin) return;
    Array.prototype.forEach.call(document.querySelectorAll('.privacy-btn'), function (b) {
      b.setAttribute('aria-pressed', String(hidden)); b.title = privacyTitle(); b.innerHTML = privacyIcon();
    });
    var sw = $('.switch[data-act="privacy"]'); if (sw) sw.setAttribute('aria-checked', String(hidden));
    var tmp = document.createElement('div'); tmp.innerHTML = shellHtml();
    syncText($('.shell'), tmp.firstChild);
    var da = $('.txd-amt'), dx = da && state.transactions.find(function (x) { return x.id === Number(da.dataset.id); });
    if (dx) da.textContent = rpTx(dx);
    var pf = $('.payform'), bill = pf && state.statements.find(function (b) { return b.id === Number(pf.dataset.bill); });
    if (bill) $('#pay-rem').textContent = rp(billInfo(bill).rem);
    var po = $('#payoffform'), plan = po && instOf(Number(po.dataset.id));
    if (plan) $('#po-rem').textContent = rp(instLeft(plan));
    var im = $('#ins-months'), mp = im && instOf(Number(im.dataset.id));
    if (mp) { tmp.innerHTML = instMonthsHtml(mp); syncText(im, tmp.firstChild); }
    syncInstPreview();
  });

  // Optional link back to the hub dashboard (server HUB_URL); hidden when not configured.
  // Same markup in every suite app: labelled pill on wide screens, icon-only button on phones (see shared.css).
  function hubLink() {
    return hubUrl ? '<a class="iconbtn hublink" href="' + esc(hubUrl) + '" aria-label="' + esc(t('hub.label')) + '" title="' + esc(t('hub.label')) + '">' + icon('hub') + '<span class="hublink-l">' + esc(t('hub.label')) + '</span></a>' : '';
  }

  function toast(msg, ok) {
    var old = $('.toast'); if (old) old.remove();
    var t = document.createElement('div'); t.className = 'toast' + (ok ? ' ok' : ' err'); t.setAttribute('role', ok ? 'status' : 'alert');
    t.innerHTML = icon(ok ? 'check' : 'alert'); var s = document.createElement('span'); s.textContent = msg; t.appendChild(s);
    document.body.appendChild(t); setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 250); }, 3200);
  }

  /* ---------- API ---------- */
  // Relative URL so the app also works when served under a path prefix (e.g. /kartu/).
  function apiUrl(path) { return path.charAt(0) === '/' ? path.slice(1) : path; }
  function api(method, path, body) {
    var opts = { method: method, headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(apiUrl(path), opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/setup') { signedOut(); }
        if (!r.ok) { var err = new Error(j.error ? I18N.srv(j.error) : t('common.requestFailed')); err.status = r.status; throw err; }
        return j;
      });
    });
  }
  // Download a file produced by a POST/GET endpoint, surfacing server errors as toasts.
  function download(method, path, body, fallbackName) {
    var opts = { method: method, credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(apiUrl(path), opts).then(function (r) {
      if (r.status === 401) signedOut();
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error ? I18N.srv(j.error) : t('common.downloadFailed')); });
      var cd = r.headers.get('Content-Disposition') || '', m = cd.match(/filename="([^"]+)"/);
      return r.blob().then(function (blob) {
        var a = document.createElement('a'), u = URL.createObjectURL(blob);
        a.href = u; a.download = m ? m[1] : fallbackName; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(u); }, 3000);
      });
    });
  }
  function signedOut() {
    state = null; picking = false; sel.clear(); filt = freshFilt(); confirmDel = null; pendingImport = null;
    closeSheet(true); render();
  }
  // keepSheet: refresh the page behind an open sheet without losing what was typed in it.
  function reload(keepSheet) {
    return api('GET', '/api/data').then(function (d) {
      state = d;
      var have = new Set(d.transactions.map(function (t) { return t.id; }));
      sel.forEach(function (id) { if (!have.has(id)) sel.delete(id); });
      filt.labels = filt.labels.filter(function (x) { return x === 'none' || d.labels.some(function (l) { return l.id === x; }); });
      if (keepSheet === true) renderBehindSheet(); else render();
    });
  }
  // After adding/editing a transaction, make sure it is actually visible in the Transactions list:
  // clear filters that would hide it and jump to the page that contains it.
  function revealTx(id) {
    if (!id || tab !== 'transactions' || !state) return;
    if (!state.transactions.some(function (t) { return t.id === id; })) return;
    if (!txFiltered().some(function (t) { return t.id === id; })) { filt = freshFilt(); }
    var list = sortList('tx', txFiltered(), txSortVal), idx = list.findIndex(function (t) { return t.id === id; });
    if (idx >= 0) pg.tx.page = Math.floor(idx / pg.tx.size) + 1;
    render();
  }
  function act(fn, okMsg) {
    if (busy) return Promise.resolve();
    busy = true;
    return fn().then(function () { if (okMsg) toast(okMsg, true); }).catch(function (e) { toast(e.message); }).then(function () { busy = false; });
  }

  /* ---------- calculations ---------- */
  function cardOf(id) { return state.cards.find(function (c) { return c.id === id; }); }
  function cardName(id) { var c = cardOf(id); return c ? c.name : t('card.deleted'); }
  function balance(id) {
    var b = 0;
    state.transactions.forEach(function (t) { if (t.cardId !== id) return; if (t.type === 'Purchase' || t.type === 'Fee/Interest') b += t.amount; else b -= t.amount; });
    return b;
  }
  function groupOf(id) { return state.limitGroups.find(function (g) { return g.id === id; }); }
  function groupCards(g) { return state.cards.filter(function (c) { return c.limitGroupId === g.id; }); }
  /* installments: the bank holds the limit for every month that is not billed yet, next to the balance */
  function instOf(id) { return state.installments.find(function (x) { return x.id === id; }); }
  function instActive(x) { return !x.settledDate && x.billed < x.tenor; }
  function instLeft(x) { return instActive(x) ? x.amount * (x.tenor - x.billed) : 0; }
  function instHeld(x) { return x.holdsLimit ? instLeft(x) : 0; }
  function heldBy(cardId) { return state.installments.reduce(function (n, x) { return x.cardId === cardId ? n + instHeld(x) : n; }, 0); }
  // Credit of a set of cards that share one limit (or of a single card): bal is the transaction balance, held the
  // unbilled installments, used both together.
  function creditOf(limit, cards) {
    var bal = cards.reduce(function (n, c) { return n + balance(c.id); }, 0), hold = cards.reduce(function (n, c) { return n + heldBy(c.id); }, 0), used = bal + hold;
    return { limit: limit, bal: bal, held: hold, used: used, avail: limit - used, util: limit ? used / limit : 0 };
  }
  function groupCredit(g) { return creditOf(g.limit, groupCards(g)); }
  // A card with a shared limit has the numbers of its whole group; only its balance stays its own.
  function cardCredit(c) { var g = groupOf(c.limitGroupId); return g ? groupCredit(g) : creditOf(c.limit || 0, [c]); }
  function billInfo(b) {
    var rem = Math.max(b.stmtBal - b.paid, 0), d = daysUntil(b.dueDate), s, c;
    if (rem <= 0) { s = 'Paid'; c = 'ok'; }
    else if (b.minDue > 0 && b.paid >= b.minDue) { s = d < 0 ? 'Min paid, overdue' : 'Min paid'; c = d < 0 ? 'bad' : 'warn'; }
    else if (d < 0) { s = 'Overdue'; c = 'bad'; }
    else if (d <= 5) { s = 'Due soon'; c = 'warn'; }
    else { s = 'Upcoming'; c = 'neutral'; }
    return { rem: rem, days: d, status: s, cls: c };
  }
  function totals() {
    // A shared limit counts once, however many cards use it.
    var limit = state.limitGroups.reduce(function (n, g) { return n + g.limit; }, 0);
    state.cards.forEach(function (c) { if (!groupOf(c.limitGroupId)) limit += c.limit || 0; });
    var all = creditOf(limit, state.cards);
    var ym = todayISO().slice(0, 7), spent = 0;
    state.transactions.forEach(function (t) { if (t.type === 'Purchase' && t.date.slice(0, 7) === ym) spent += t.amount; });
    var owed = 0, soon = 0, over = 0;
    state.statements.forEach(function (b) { var i = billInfo(b); owed += i.rem; if (i.status === 'Due soon') soon++; if (i.cls === 'bad' && i.rem > 0) over++; });
    return { limit: limit, bal: all.bal, held: all.held, avail: all.avail, util: all.util, spent: spent, owed: owed, soon: soon, over: over };
  }
  function utilCls(u) { return u >= 0.7 ? 'bad' : u >= 0.3 ? 'warn' : 'ok'; }
  function barW(u) { return Math.min(Math.max(u, 0) * 100, 100).toFixed(2); }
  // Utilization bar of a creditOf() result; installments get their own, striped part.
  function utilBar(cr) {
    var cls = utilCls(cr.util), w = Number(barW(cr.util)), h = cr.held > 0 && cr.used > 0 ? w * Math.min(cr.held / cr.used, 1) : 0;
    return '<i class="' + cls + '" style="width:' + (w - h).toFixed(2) + '%"></i>' + (h ? '<i class="held ' + cls + '" style="width:' + h.toFixed(2) + '%"></i>' : '');
  }

  /* ---------- helpers & sorting ---------- */
  function labelOf(id) { return state.labels.find(function (l) { return l.id === id; }); }
  function chip(l) { return '<span class="lbl" style="--c:' + esc(l.color) + '">' + esc(l.name) + '</span>'; }
  function chipsFor(t) { var h = (t.labels || []).map(labelOf).filter(Boolean).map(chip).join(''); return h ? '<div class="chips-inline">' + h + '</div>' : ''; }
  function signedAmt(t) { return (t.type === 'Payment' || t.type === 'Refund') ? -t.amount : t.amount; }
  // Column labels are translation keys (col.<id>).
  var TX_COLS = [['date'], ['card'], ['desc'], ['cat'], ['type'], ['amount', 'num']];
  var BILL_COLS = [['card'], ['stmt'], ['due'], ['bal', 'num'], ['min', 'num'], ['paid', 'num'], ['rem', 'num'], ['status']];
  function statusText(s) { return t('status.' + s); }
  function typeText(s) { return t('type.' + s); }
  var DESC_FIRST = { date: 1, amount: 1, stmt: 1, due: 1, bal: 1, min: 1, paid: 1, rem: 1 };
  var STATUS_ORDER = { 'Overdue': 0, 'Min paid, overdue': 1, 'Due soon': 2, 'Min paid': 3, 'Upcoming': 4, 'Paid': 5 };

  function txSortVal(col, t) {
    return col === 'date' ? t.date : col === 'card' ? cardName(t.cardId).toLowerCase() : col === 'desc' ? t.desc.toLowerCase() : col === 'cat' ? t.cat.toLowerCase() : col === 'type' ? t.type : signedAmt(t);
  }
  function billSortVal(col, b) {
    return col === 'card' ? cardName(b.cardId).toLowerCase() : col === 'stmt' ? b.stmtDate : col === 'due' ? b.dueDate : col === 'bal' ? b.stmtBal : col === 'min' ? b.minDue : col === 'paid' ? b.paid : col === 'rem' ? billInfo(b).rem : STATUS_ORDER[billInfo(b).status];
  }
  function sortList(k, list, valFn) {
    var s = sortSt[k], m = s.dir === 'asc' ? 1 : -1;
    return list.slice().sort(function (a, b) {
      var x = valFn(s.key, a), y = valFn(s.key, b);
      var c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y));
      return c ? c * m : (a.id - b.id) * m;
    });
  }
  function sortHead(k, cols, lead, trail) {
    var s = sortSt[k];
    return '<tr>' + (lead || '') + cols.map(function (c) {
      var on = s.key === c[0], aria = on ? (s.dir === 'asc' ? 'ascending' : 'descending') : 'none';
      return '<th scope="col" class="' + (c[1] || '') + '" aria-sort="' + aria + '"><button type="button" class="sortbtn' + (on ? ' on' : '') + '" data-act="sort" data-k="' + k + '" data-col="' + c[0] + '">' + t('col.' + c[0]) +
        '<span class="arr" aria-hidden="true">' + (on ? (s.dir === 'asc' ? '↑' : '↓') : '↕') + '</span></button></th>';
    }).join('') + (trail || '') + '</tr>';
  }
  function paged(k, list) {
    var p = pg[k], pages = Math.max(1, Math.ceil(list.length / p.size));
    if (p.page > pages) p.page = pages; if (p.page < 1) p.page = 1;
    var s = (p.page - 1) * p.size;
    return { items: list.slice(s, s + p.size), start: list.length ? s + 1 : 0, end: Math.min(s + p.size, list.length), pages: pages, total: list.length };
  }
  function pagerHtml(k, info) {
    if (!info.total) return '';
    var p = pg[k], first = p.page <= 1, last = p.page >= info.pages;
    var btn = function (act, label, off, aria) { return '<button type="button" class="btn ghost small" data-act="' + act + '" data-k="' + k + '"' + (off ? ' disabled' : '') + ' aria-label="' + aria + '">' + label + '</button>'; };
    return '<nav class="pager" aria-label="' + t('pager.aria') + '"><span class="muted" aria-live="polite">' + t('pager.showing', { start: info.start, end: info.end, total: info.total }) + '</span>' +
      '<label class="pgsize">' + t('pager.rows') + '<select data-pgsize="' + k + '">' + [10, 25, 50, 100].map(function (n) { return '<option value="' + n + '"' + (n === p.size ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select></label>' +
      '<div class="pgbtns">' + btn('pgfirst', '«', first, t('pager.first')) + btn('pgprev', '‹', first, t('pager.prev')) +
      '<span class="pgnum">' + p.page + ' / ' + info.pages + '</span>' +
      btn('pgnext', '›', last, t('pager.next')) + btn('pgend', '»', last, t('pager.last')) + '</div></nav>';
  }
  // delKeys: text keys for the delete button and its confirmation, when it is not a plain delete.
  function rowActs(key, id, editAct, delAct, lead, delKeys) {
    delKeys = delKeys || ['common.delete', 'common.confirmDelete'];
    var b = '<div class="actbox">';
    if (confirmDel === key) return b + '<button class="btn ghost small" data-act="cancelconfirm">' + t('common.cancel') + '</button><button class="btn danger small" data-act="' + delAct + '" data-id="' + id + '">' + t(delKeys[1]) + '</button></div>';
    return b + (lead || '') + (editAct ? '<button class="btn ghost small" data-act="' + editAct + '" data-id="' + id + '">' + t('common.edit') + '</button>' : '') + '<button class="btn ghost small warnlink" data-act="' + delAct + '" data-id="' + id + '">' + t(delKeys[0]) + '</button></div>';
  }
  function tile(l, v, note, cls) { return '<div class="stat"><div class="l">' + l + '</div><div class="v num ' + (cls || '') + '">' + v + '</div>' + (note ? '<div class="note">' + note + '</div>' : '') + '</div>'; }
  function opts(arr, selVal, idKey) { return arr.map(function (x) { var v = idKey ? x.id : x, l = idKey ? x.name : x; return '<option value="' + esc(v) + '"' + (String(v) === String(selVal) ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join(''); }
  function catNames(extra) { var n = state.categories.map(function (c) { return c.name; }); if (extra && n.indexOf(extra) < 0) n.push(extra); return n; }
  function emptyBanner() {
    return state.cards.length ? '' : '<div class="banner"><div class="banner-ico">' + icon('spark') + '</div><div class="banner-t"><b>' + t('dash.welcomeTitle') + '</b><span>' + t('dash.welcomeText') + '</span></div><div class="btns"><button class="btn small primary" data-act="newcard">' + icon('plus') + t('act.addCard') + '</button><button class="btn small ghost" data-act="demo">' + t('act.loadSample') + '</button></div></div>';
  }
  function dueText(days) { return days < 0 ? t('due.late', { count: Math.abs(days) }) : days === 0 ? t('due.today') : t('due.left', { count: days }); }

  // A credit-card shaped visual. Finish is picked from the card id so it stays stable.
  var FINISHES = ['obsidian', 'champagne', 'sapphire', 'emerald', 'bordeaux', 'graphite'];
  function finishOf(c) { return FINISHES[(((c.id - 1) % FINISHES.length) + FINISHES.length) % FINISHES.length]; }
  // Small "Shared · <name>" marker for cards with a shared limit.
  function sharedTag(c) {
    var g = groupOf(c.limitGroupId);
    return g ? '<span class="shared-tag" title="' + te('limit.sharedTitle', { name: g.name }) + '">' + icon('link') + '<span>' + te('limit.shared', { name: g.name }) + '</span></span>' : '';
  }
  function cardVisual(c, compact) {
    var bl = balance(c.id), cr = cardCredit(c), u = cr.util, hold = heldBy(c.id);
    return '<article class="ccard f-' + finishOf(c) + (compact ? ' compact' : '') + '">' +
      '<div class="cc-top"><span class="cc-issuer">' + esc(c.issuer || t('card.creditCard')) + '</span><span class="cc-util num">' + pct(u) + '</span></div>' +
      '<div class="cc-mid"><span class="cc-chip" aria-hidden="true"></span>' + sharedTag(c) + '</div>' +
      '<div class="cc-num" aria-label="' + te('card.endingIn', { last4: c.last4 || t('card.unknown') }) + '">•••• •••• •••• ' + esc(c.last4 || '····') + '</div>' +
      (hold ? '<div class="cc-held"><span>' + t('inst.held') + '</span><span class="num">' + rp(hold) + '</span></div>' : '') +
      '<div class="cc-bottom"><div><span class="cc-k">' + esc(c.name) + '</span><span class="cc-v num">' + rp(bl) + '</span></div>' +
      '<div class="cc-right"><span class="cc-k">' + t('card.available') + '</span><span class="cc-v small num">' + rp(cr.avail) + '</span></div></div>' +
      '<div class="cc-bar" role="img" aria-label="' + t('card.utilAria', { pct: pct(u) }) + '">' + utilBar(cr) + '</div>' +
      '</article>';
  }

  /* ---------- Views ---------- */
  function vDashboard() {
    var tt = totals(), h = emptyBanner();
    // Utilization meter: one segment per card, sized by its balance against the combined limit, then what installments hold.
    var seg = function (cls, amount) {
      var w = Math.max(amount, 0) / tt.limit * 100;
      return w > 0 ? '<i class="seg ' + cls + '" style="width:' + Math.min(w, 100).toFixed(2) + '%"></i>' : '';
    };
    var segs = tt.limit ? state.cards.map(function (c) { return seg('f-' + finishOf(c), balance(c.id)); }).join('') + seg('held', tt.held) : '';
    var legend = state.cards.map(function (c) {
      return '<li><i class="sw f-' + finishOf(c) + '"></i><span class="lg-n">' + esc(c.name) + '</span><span class="lg-v num">' + rp(balance(c.id)) + '</span></li>';
    }).join('') + (tt.held ? '<li class="lg-held"><i class="sw held"></i><span class="lg-n">' + t('inst.held') + '</span><span class="lg-v num">' + rp(tt.held) + '</span></li>' : '');
    var next = state.statements.filter(function (b) { return billInfo(b).rem > 0; }).sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : 1; })[0];
    var side;
    if (!state.cards.length) side = '<p class="eyebrow">' + t('dash.getStarted') + '</p><p class="hn-t">' + t('dash.getStartedText') + '</p><button class="btn accent" data-act="newcard">' + icon('plus') + t('act.addFirstCard') + '</button>';
    else if (next) {
      var ni = billInfo(next);
      side = '<p class="eyebrow">' + t('dash.nextPayment') + '</p><p class="hn-amt num">' + rp(ni.rem) + '</p><p class="hn-s">' + esc(cardName(next.cardId)) + ' · ' + dshow(next.dueDate) + '</p>' +
        '<span class="pill ' + ni.cls + '">' + dueText(ni.days) + '</span><button class="btn accent" data-act="payopen" data-id="' + next.id + '">' + t('act.recordPayment') + '</button>';
    } else side = '<p class="eyebrow">' + t('dash.nextPayment') + '</p><p class="hn-t">' + t('dash.allClear') + '</p><button class="btn glass" data-act="newbill">' + icon('plus') + t('act.addStatement') + '</button>';

    h += '<section class="hero"><div class="hero-main">' +
      '<div class="hero-top"><p class="eyebrow">' + t('dash.totalBalance') + '</p><span class="hero-util ' + utilCls(tt.util) + '">' + t('dash.used', { pct: pct(tt.util) }) + '</span></div>' +
      '<p class="hero-amt num">' + rp(tt.bal) + '</p>' +
      '<p class="hero-sub">' + t('dash.availableOf', { avail: '<span class="num">' + rp(tt.avail) + '</span>', limit: '<span class="num">' + rp(tt.limit) + '</span>' }) + '</p>' +
      '<div class="meter" role="img" aria-label="' + t('dash.utilAria', { pct: pct(tt.util) }) + '">' + segs + '</div>' +
      (legend ? '<ul class="legend">' + legend + '</ul>' : '') +
      '</div><aside class="hero-next">' + side + '</aside></section>';

    h += '<div class="stats">' + tile(t('dash.spentMonth'), rp(tt.spent), t('dash.purchasesIn', { month: new Date().toLocaleDateString(I18N.locale, { month: 'long' }) })) + tile(t('dash.stillOwed'), rp(tt.owed), t('dash.acrossOpen')) +
      tile(t('dash.dueWithin5'), String(tt.soon), t('dash.statementWord', { count: tt.soon }), tt.soon ? 'warn' : '') + tile(t('dash.overdue'), String(tt.over), t('dash.statementWord', { count: tt.over }), tt.over ? 'bad' : '') + '</div>';

    if (state.cards.length) {
      h += '<section class="section"><div class="block-head"><h2>' + t('dash.yourCards') + '</h2><a class="textlink" href="#cards">' + t('dash.manage') + ' ' + icon('arrow') + '</a></div><div class="cardgrid">' +
        state.cards.map(function (c) { return cardVisual(c); }).join('') + '</div></section>';
    }

    var open = state.statements.filter(function (b) { return billInfo(b).rem > 0; }).sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : 1; });
    h += '<div class="cols"><section class="panel padded"><div class="block-head"><h2>' + t('dash.upcoming') + '</h2>' + (open.length ? '<a class="textlink" href="#billing">' + t('dash.allStatements') + ' ' + icon('arrow') + '</a>' : '') + '</div>';
    if (!open.length) h += '<div class="empty"><p>' + t('dash.nothingDue') + '</p></div>';
    open.slice(0, 5).forEach(function (b) {
      var i = billInfo(b);
      h += '<div class="listrow due-row"><div class="lr-main"><span class="lr-t">' + esc(cardName(b.cardId)) + '</span><span class="lr-s">' + t('dash.dueOn', { date: dshow(b.dueDate) }) + ' · ' + dueText(i.days) + '</span></div>' +
        '<div class="lr-end"><span class="lr-amt num">' + rp(i.rem) + '</span><div class="btns"><span class="pill ' + i.cls + '">' + statusText(i.status) + '</span><button class="btn small ghost" data-act="payopen" data-id="' + b.id + '">' + t('act.pay') + '</button></div></div></div>';
    });
    h += '</section><section class="panel padded"><div class="block-head"><h2>' + t('dash.byCategory') + '</h2></div>';
    var by = {}, max = 0;
    state.transactions.forEach(function (x) { if (x.type === 'Purchase') by[x.cat] = (by[x.cat] || 0) + x.amount; else if (x.type === 'Refund') by[x.cat] = (by[x.cat] || 0) - x.amount; });
    var list = Object.keys(by).map(function (k) { return [k, by[k]]; }).filter(function (p) { return p[1] > 0; }).sort(function (a, b) { return b[1] - a[1]; });
    list.forEach(function (p) { if (p[1] > max) max = p[1]; });
    if (!list.length) h += '<div class="empty"><p>' + t('dash.byCategoryEmpty') + '</p></div>';
    list.slice(0, 8).forEach(function (p) { h += '<div class="statrow"><span class="sr-k">' + esc(p[0]) + '</span><span class="num sr-v">' + rp(p[1]) + '</span><div class="bar"><i style="width:' + (p[1] / max * 100).toFixed(2) + '%"></i></div></div>'; });
    h += '</section></div>';

    if (state.transactions.length) {
      h += '<section class="panel padded"><div class="block-head"><h2>' + t('dash.recent') + '</h2><a class="textlink" href="#transactions">' + t('dash.allTransactions') + ' ' + icon('arrow') + '</a></div>';
      state.transactions.slice(0, 6).forEach(function (x) {
        var credit = x.type === 'Payment' || x.type === 'Refund';
        h += '<div class="listrow"><span class="mono-av" aria-hidden="true">' + esc((x.desc || '?').charAt(0).toUpperCase()) + '</span><div class="lr-main"><span class="lr-t">' + esc(x.desc) + '</span><span class="lr-s">' + dshow(x.date) + ' · ' + esc(cardName(x.cardId)) + ' · ' + esc(x.cat) + '</span></div>' +
          '<span class="lr-amt num' + (credit ? ' credit' : '') + '">' + rpTx(x) + '</span></div>';
      });
      h += '</section>';
    }
    return h;
  }

  /* ---------- phone layout: lists instead of tables ---------- */
  // Below the width where the bottom navigation appears (shared.css), tables would scroll sideways and hide the amounts.
  var phoneMq = window.matchMedia('(max-width: 899px)');
  var picking = false; // selection mode of the transaction list
  phoneMq.addEventListener('change', function () { picking = false; if (state && !state.user.needsPin) renderBehindSheet(); });
  var TX_SORTS = [['date:desc', 'sort.newest'], ['date:asc', 'sort.oldest'], ['amount:desc', 'sort.highest'], ['amount:asc', 'sort.lowest']];
  var BILL_SORTS = [['due:desc', 'sort.dueLatest'], ['due:asc', 'sort.dueEarliest'], ['rem:desc', 'sort.mostOwed'], ['card:asc', 'col.card']];
  function sortKey(k) { return sortSt[k].key + ':' + sortSt[k].dir; }
  function setSort(k, v) { var p = v.split(':'); sortSt[k] = { key: p[0], dir: p[1] }; pg[k].page = 1; applyPage(k); }
  function dpart(s, o) { return new Date(s + 'T00:00:00').toLocaleDateString(I18N.locale, o); }
  function isCredit(x) { return x.type === 'Payment' || x.type === 'Refund'; }

  function txPhoneRow(x, dateLead, showDay) {
    var year = x.date.slice(0, 4), credit = isCredit(x), on = sel.has(x.id);
    var lead = picking ? '<input type="checkbox" data-sel="' + x.id + '" aria-label="' + te('tx.selectRowAria', { name: x.desc }) + '"' + (on ? ' checked' : '') + '>'
      : showDay ? '<b>' + Number(x.date.slice(8)) + '</b><small>' + (dateLead ? dpart(x.date, { weekday: 'short' }) : dpart(x.date, { month: 'short' }) + (year === todayISO().slice(0, 4) ? '' : ' ’' + year.slice(2))) + '</small>' : '<span class="sr">' + dshow(x.date) + '</span>';
    var meta = (x.labels || []).map(labelOf).filter(Boolean).map(function (l) { return '<span class="txr-lbl" style="--c:' + esc(l.color) + '">' + esc(l.name) + '</span>'; });
    if (!filt.card) meta.push(esc(cardName(x.cardId)));
    meta.push(esc(x.cat));
    var tag = picking ? 'label' : 'button';
    return '<li><' + tag + (picking ? '' : ' type="button" data-act="txopen"') + ' class="txr' + (on ? ' selected' : '') + '" data-id="' + x.id + '"><span class="txr-lead">' + lead + '</span>' +
      '<span class="txr-main"><span class="txr-l"><span class="txr-t">' + esc(x.desc) + '</span><span class="txr-amt num' + (credit ? ' credit' : '') + '">' + rpTx(x) + '</span></span>' +
      '<span class="txr-l"><span class="txr-s">' + meta.join(' · ') + '</span>' + (x.type === 'Purchase' ? '' : '<span class="type ' + (credit ? 't-payment' : 't-fee') + '">' + esc(typeText(x.type)) + '</span>') + '</span></span></' + tag + '></li>';
  }
  function txPhone() {
    var all = txFiltered(), list = sortList('tx', all, txSortVal), info = paged('tx', list), byDate = sortSt.tx.key === 'date';
    txView.pageIds = info.items.map(function (x) { return x.id; });
    txView.matchIds = list.map(function (x) { return x.id; });
    var filtered = list.length !== state.transactions.length, sortName = TX_SORTS.filter(function (s) { return s[0] === sortKey('tx'); })[0];
    var left = [];
    if (filt.pay) left.push(t('tx.net', { count: t('count.transactions', { count: list.length }), amount: rp(list.reduce(function (n, x) { return n + signedAmt(x); }, 0)) }));
    else if (filtered) left.push(t('count.transactions', { count: list.length }));
    if (!filt.pay && sortName) left.push(t(sortName[1]));
    var top = '<span class="muted" aria-live="polite">' + (picking ? t('tx.tapToSelect') : left.join(' · ')) + '</span>' +
      (picking || !list.length ? '' : '<button type="button" class="linkbtn" data-act="pickon">' + t('tx.select') + '</button>');
    if (!list.length) return { top: top, sel: txPickBar(), rows: '<div class="empty big"><p>' + t('tx.noMatch') + '</p>' + (state.transactions.length ? '<button type="button" class="btn small ghost" data-act="freset">' + t('tx.clearFilters') + '</button>' : '') + '</div>', pager: '' };
    // Month totals cover every match in the month, also those on other pages. Card payments are not spending.
    var spent = {};
    list.forEach(function (x) { if (x.type !== 'Payment') { var m = x.date.slice(0, 7); spent[m] = (spent[m] || 0) + signedAmt(x); } });
    var rows = '', month = null, day = null;
    info.items.forEach(function (x) {
      var m = x.date.slice(0, 7);
      if (byDate && m !== month) {
        rows += (month ? '</ul>' : '') + '<h2 class="txm-month"><span>' + dpart(x.date, { month: 'long', year: 'numeric' }) + '</span>' + (m in spent ? '<span class="num">' + t('tx.spent', { amount: rp(spent[m]) }) + '</span>' : '') + '</h2><ul class="txm-rows">';
        month = m;
      }
      rows += txPhoneRow(x, byDate, !byDate || x.date !== day);
      day = x.date;
    });
    return { top: top, sel: txPickBar(), rows: (byDate ? '' : '<ul class="txm-rows">') + rows + '</ul>', pager: info.pages > 1 ? pagerHtml('tx', info) : '' };
  }
  // Replaces the bottom navigation while selecting.
  function txPickBar() {
    if (!picking) return '';
    var n = sel.size, dis = n ? '' : ' disabled', all = txView.matchIds.length && txView.matchIds.every(function (id) { return sel.has(id); });
    var lopts = state.labels.map(function (l) { return '<option value="' + l.id + '">' + esc(l.name) + '</option>'; }).join('');
    return '<div class="pickbar" role="group" aria-label="' + t('tx.select') + '"><div class="pick-top"><button type="button" class="iconbtn" data-act="pickoff" aria-label="' + t('common.cancel') + '">' + icon('x') + '</button><b aria-live="polite">' + t('tx.selected', { count: n }) + '</b>' +
      (all ? '<button type="button" class="linkbtn" data-act="selclear">' + t('common.clear') + '</button>' : '<button type="button" class="linkbtn" data-act="selmatch">' + t('tx.selectAll', { count: txView.matchIds.length }) + '</button>') + '</div>' +
      '<div class="pick-acts"><select data-bulk="add" aria-label="' + t('tx.addLabelAria') + '"' + dis + '><option value="">' + t('tx.addLabelShort') + '</option>' + lopts + '</select>' +
      '<select data-bulk="remove" aria-label="' + t('tx.removeLabelAria') + '"' + dis + '><option value="">' + t('tx.removeLabelShort') + '</option>' + lopts + '</select>' +
      '<button type="button" class="btn primary" data-act="exportpdf"' + dis + '>' + icon('file') + 'PDF</button></div></div>';
  }
  function filterCount() { return (filt.pay ? 1 : 0) + filt.labels.length; }
  function filterBtnInner() { var n = filterCount(); return icon('filter') + t('tx.filter') + (n ? '<span class="fcount">' + n + '</span>' : ''); }
  function vTxPhone() {
    var p = txPhone();
    var chipBtn = function (v, inner) { return '<button type="button" class="fchip" data-act="fcard" data-v="' + v + '" aria-pressed="' + (String(filt.card) === String(v)) + '">' + inner + '</button>'; };
    return '<div class="txm"><div class="txm-bar"><label class="search">' + icon('search') + '<span class="sr">' + t('common.search') + '</span><input id="f-q" type="search" enterkeyhint="search" placeholder="' + t('tx.searchShort') + '" value="' + esc(filt.q) + '"></label>' +
      '<button type="button" class="btn ghost" id="f-btn" data-act="filters">' + filterBtnInner() + '</button></div>' +
      (state.cards.length > 1 ? '<div class="fchips" id="f-cards" role="group" aria-label="' + t('col.card') + '">' + chipBtn('', t('tx.allCards')) + state.cards.map(function (c) { return chipBtn(c.id, '<i class="f-' + finishOf(c) + '"></i>' + esc(c.name)); }).join('') + '</div>' : '') +
      '<div class="txm-top" id="txtop">' + p.top + '</div><section class="panel txpanel" id="txlist">' + p.rows + '</section><div id="txpager">' + p.pager + '</div><div id="txsel">' + p.sel + '</div></div>';
  }
  function applyTxPhone() {
    var p = txPhone();
    $('#txtop').innerHTML = p.top; $('#txlist').innerHTML = p.rows; $('#txpager').innerHTML = p.pager; $('#txsel').innerHTML = p.sel;
    $('#f-btn').innerHTML = filterBtnInner();
    Array.prototype.forEach.call(document.querySelectorAll('#f-cards .fchip'), function (b) { b.setAttribute('aria-pressed', String(String(filt.card) === b.dataset.v)); });
    syncFilterSheet();
  }
  function setPicking(on) { picking = on; if (!on) sel.clear(); applyTx(); }

  // Sort and filters apply at once; the list behind the sheet and the count on the button follow.
  function openFilterSheet(fromEl) {
    var btn = function (act, v, inner, style) { return '<button type="button" class="' + (style ? 'lblbtn" style="--c:' + style : 'fchip') + '" data-act="' + act + '" data-v="' + v + '" aria-pressed="false">' + inner + '</button>'; };
    var html = '<div class="fsheet" id="fsheet"><div role="group" aria-labelledby="fs-sort"><p class="fs-h" id="fs-sort">' + t('tx.sort') + '</p><div class="fs-grid">' + TX_SORTS.map(function (s) { return btn('fsort', s[0], t(s[1])); }).join('') + '</div></div>' +
      '<div><label class="fs-h" for="f-pay">' + t('tx.payments') + '</label><select id="f-pay">' + payOptions() + '</select></div>' +
      '<div role="group" aria-labelledby="fs-lbl"><div class="fs-row"><p class="fs-h" id="fs-lbl">' + t('sheet.labels') + '</p><div class="lf-seg" id="lf-seg" role="group" aria-label="' + t('lf.match') + '">' +
      '<button type="button" data-act="lfmatch" data-m="any">' + t('lf.anyBtn') + '</button><button type="button" data-act="lfmatch" data-m="all">' + t('lf.allBtn') + '</button></div></div>' +
      '<div class="lblpick-list">' + state.labels.map(function (l) { return btn('flbl', l.id, esc(l.name), esc(l.color)); }).join('') + btn('flbl', 'none', t('lf.noLabel'), 'var(--ds-muted)') + '</div></div>' +
      '<div class="actions"><button type="button" class="btn ghost" data-act="freset">' + t('tx.reset') + '</button><button type="button" class="btn primary" data-act="closesheet" id="fs-show"></button></div></div>';
    showSheet(t('tx.filterTitle'), html, '.sheet-head .iconbtn', fromEl);
    syncFilterSheet();
  }
  function syncFilterSheet() {
    var box = $('#fsheet'); if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll('[data-act="fsort"], [data-act="flbl"]'), function (b) {
      var v = b.dataset.v, on = b.dataset.act === 'fsort' ? v === sortKey('tx') : filt.labels.indexOf(v === 'none' ? v : Number(v)) >= 0;
      b.setAttribute('aria-pressed', String(on));
    });
    var seg = $('#lf-seg'); seg.hidden = filt.labels.filter(function (x) { return x !== 'none'; }).length < 2;
    Array.prototype.forEach.call(seg.children, function (b) { b.disabled = false; b.setAttribute('aria-pressed', String(filt.match === b.dataset.m)); });
    $('#f-pay').value = filt.pay;
    $('#fs-show').textContent = t('tx.show', { count: t('count.transactions', { count: txView.matchIds.length }) });
  }

  function openTxDetail(id, fromEl) {
    var x = state.transactions.find(function (y) { return y.id === id; }); if (!x) return;
    var row = function (k, v) { return '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>'; };
    var chips = (x.labels || []).map(labelOf).filter(Boolean).map(chip).join('');
    showSheet(t('tx.details'), '<div class="txd"><p class="txd-amt num' + (isCredit(x) ? ' credit' : '') + '" data-id="' + x.id + '">' + rpTx(x) + '</p><p class="txd-desc">' + esc(x.desc) + '</p>' +
      '<dl>' + row(t('col.date'), dpart(x.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) + row(t('col.card'), esc(cardName(x.cardId))) + row(t('col.cat'), esc(x.cat)) + row(t('col.type'), esc(typeText(x.type))) + (chips ? row(t('sheet.labels'), '<span class="chips-inline">' + chips + '</span>') : '') + '</dl>' +
      '<div class="actions" id="txd-acts">' + txDetailActs(x.id) + '</div></div>', '.sheet-head .iconbtn', fromEl);
  }
  function txDetailActs(id, confirming) {
    return confirming ? '<button type="button" class="btn ghost" data-act="txdelno" data-id="' + id + '">' + t('common.cancel') + '</button><button type="button" class="btn danger" data-act="txdelgo" data-id="' + id + '">' + t('common.confirmDelete') + '</button>'
      : '<button type="button" class="btn ghost warnlink" data-act="txdel" data-id="' + id + '">' + t('common.delete') + '</button><button type="button" class="btn primary" data-act="txedit" data-id="' + id + '">' + t('common.edit') + '</button>';
  }

  function factsHtml(facts) { return '<dl>' + facts.map(function (f) { return '<div><dt>' + f[0] + '</dt><dd class="num">' + f[1] + '</dd></div>'; }).join('') + '</dl>'; }
  function vBillPhone() {
    var p = billPhone();
    return '<div class="txm">' + (state.statements.length > 1 ? '<label class="msort"><span class="sr">' + t('tx.sort') + '</span><select id="bill-sort">' + BILL_SORTS.map(function (s) { return '<option value="' + s[0] + '"' + (s[0] === sortKey('bill') ? ' selected' : '') + '>' + t(s[1]) + '</option>'; }).join('') + '</select></label>' : '') +
      '<div class="mlist" id="billlist">' + p.rows + '</div><div id="billpager">' + p.pager + '</div></div>';
  }
  function billPhone() {
    var info = paged('bill', sortList('bill', state.statements, billSortVal));
    if (!info.total) return { rows: '<div class="panel"><div class="empty big"><p>' + t('bill.none') + '</p></div></div>', pager: '' };
    return { pager: info.pages > 1 ? pagerHtml('bill', info) : '', rows: info.items.map(function (b) {
      var i = billInfo(b), open = i.rem > 0;
      return '<article class="mitem"><div class="mi-top"><div class="mi-t"><h2>' + esc(cardName(b.cardId)) + '</h2><p class="muted small">' + t('dash.dueOn', { date: dshow(b.dueDate) }) + (open ? ' · ' + dueText(i.days) : '') + '</p></div><span class="pill ' + i.cls + '">' + statusText(i.status) + '</span></div>' +
        '<p class="mi-amt num">' + rp(open ? i.rem : b.stmtBal) + '</p>' +
        factsHtml([[t('col.stmt'), dshow(b.stmtDate)]].concat(open ? [[t('col.bal'), rp(b.stmtBal)], [t('col.min'), rp(b.minDue)], [t('col.paid'), rp(b.paid)]] : b.paidDate ? [[t('col.paid'), dshow(b.paidDate)]] : [])) +
        rowActs('bill' + b.id, b.id, null, 'delbill', open ? '<button class="btn small primary" data-act="payopen" data-id="' + b.id + '">' + t('bill.payBtn') + '</button>' : '') + '</article>';
    }).join('') };
  }
  function cardDelWarn(c, n) {
    var plans = state.installments.filter(function (x) { return x.cardId === c.id; }).length;
    return t('cards.alsoDeletes', { count: n }) + (plans ? ' ' + t('cards.alsoPlans', { count: plans }) : '');
  }
  // The card visual already shows the name, balance and utilization; the block below adds the rest.
  function cardsPhone() {
    return '<div class="mlist">' + state.cards.map(function (c) {
      var cr = cardCredit(c), n = state.transactions.filter(function (x) { return x.cardId === c.id; }).length;
      return '<div class="mcard">' + cardVisual(c, true) + '<div class="mitem">' +
        factsHtml([[t('col.limit'), rp(cr.limit)], [t('col.closesDue'), te('cards.day', { day: String(c.closeDay || '—') }) + ' / ' + te('cards.day', { day: String(c.dueDay || '—') })], [t('col.fee'), rp(c.fee)]]) +
        (confirmDel === 'card' + c.id ? '<p class="warntext">' + cardDelWarn(c, n) + '</p>' : '') + rowActs('card' + c.id, c.id, 'editcard', 'delcard') + '</div></div>';
    }).join('') + '</div>';
  }

  // Press and hold a transaction to start selecting (the Select button does the same).
  var hold = null, held = false;
  function holdEnd() { clearTimeout(hold); hold = null; }
  document.addEventListener('pointerdown', function (ev) {
    held = false; holdEnd();
    var r = ev.pointerType === 'touch' && !picking && ev.target.closest('.txr'); if (!r) return;
    hold = setTimeout(function () { held = true; sel.add(Number(r.dataset.id)); setPicking(true); }, 450);
  });
  ['pointerup', 'pointercancel'].forEach(function (n) { document.addEventListener(n, holdEnd); });
  document.addEventListener('pointermove', function (ev) { if (hold && Math.abs(ev.movementX) + Math.abs(ev.movementY) > 6) holdEnd(); });
  document.addEventListener('contextmenu', function (ev) { if ((hold || held) && ev.target.closest('.txr')) ev.preventDefault(); });
  // Lifting the finger after the hold must not also open or toggle the row.
  document.addEventListener('click', function (ev) { if (held) { held = false; ev.preventDefault(); ev.stopPropagation(); } }, true);

  function vTransactions() {
    if (!state.cards.length) return emptyBanner() + '<div class="panel"><div class="empty big"><p>' + t('tx.needCard') + '</p><button class="btn primary" data-act="newcard">' + icon('plus') + t('act.addCard') + '</button></div></div>';
    if (phoneMq.matches) return vTxPhone();
    var tp = txPart();
    return '<section class="panel txpanel">' +
      '<div class="toolbar"><label class="search">' + icon('search') + '<span class="sr">' + t('common.search') + '</span><input id="f-q" type="search" placeholder="' + t('tx.searchPh') + '" value="' + esc(filt.q) + '"></label>' +
      '<label><span class="sr">' + t('col.card') + '</span><select id="f-card"><option value="">' + t('tx.allCards') + '</option>' + opts(state.cards, filt.card, true) + '</select></label>' +
      labelFilterHtml() +
      '<label><span class="sr">' + t('tx.payments') + '</span><select id="f-pay">' + payOptions() + '</select></label></div>' +
      '<div class="selbar" id="txsel">' + tp.sel + '</div>' +
      '<div class="scroll"><table><thead id="txhead">' + tp.head + '</thead><tbody id="txbody">' + tp.rows + '</tbody></table></div>' +
      '<div id="txpager">' + tp.pager + '</div></section>';
  }

  /* ---------- multi-label filter ---------- */
  function labelFilterSummary() {
    var fl = filt.labels, picked = state.labels.filter(function (l) { return fl.indexOf(l.id) >= 0; }), none = fl.indexOf('none') >= 0;
    var n = picked.length + (none ? 1 : 0);
    var text = !n ? t('lf.allLabels') : n === 1 ? (none ? t('lf.noLabel') : picked[0].name) : t('lf.nLabels', { count: n }) + (picked.length > 1 ? ' · ' + (filt.match === 'all' ? t('lf.all') : t('lf.any')) : '');
    var dots = picked.slice(0, 4).map(function (l) { return '<i style="--c:' + esc(l.color) + '"></i>'; }).join('');
    return (dots ? '<span class="lf-dots" aria-hidden="true">' + dots + '</span>' : '') + '<span class="lf-text">' + esc(text) + '</span>';
  }
  function labelFilterHtml() {
    var counts = {}, unl = 0;
    state.transactions.forEach(function (t) { var ls = t.labels || []; if (!ls.length) unl++; ls.forEach(function (id) { counts[id] = (counts[id] || 0) + 1; }); });
    var row = function (v, inner, cnt) {
      return '<label class="lf-opt"><input type="checkbox" data-flbl="' + v + '"' + (filt.labels.indexOf(v) >= 0 ? ' checked' : '') + '>' + inner + '<span class="lf-cnt">' + cnt + '</span></label>';
    };
    var list = state.labels.map(function (l) { return row(l.id, chip(l), counts[l.id] || 0); }).join('');
    var multi = filt.labels.filter(function (x) { return x !== 'none'; }).length > 1;
    var seg = function (m, txt) { return '<button type="button" data-act="lfmatch" data-m="' + m + '" aria-pressed="' + (filt.match === m) + '"' + (multi ? '' : ' disabled') + '>' + txt + '</button>'; };
    return '<div class="lf" id="lf">' +
      '<button type="button" class="lf-btn' + (filt.labels.length ? ' on' : '') + '" id="lf-btn" data-act="lftoggle" aria-haspopup="true" aria-expanded="false" aria-controls="lf-pop"><span class="sr">' + t('lf.labelsPrefix') + '</span><span id="lf-sum">' + labelFilterSummary() + '</span></button>' +
      '<div class="lf-pop" id="lf-pop" role="group" aria-label="' + t('lf.aria') + '" hidden>' +
        '<div class="lf-head"><span class="eyebrow">' + t('lf.match') + '</span><div class="lf-seg" id="lf-seg">' + seg('any', t('lf.anyBtn')) + seg('all', t('lf.allBtn')) + '</div></div>' +
        '<div class="lf-list">' + (list || '<p class="hint lf-empty">' + t('lf.empty') + '</p>') +
          '<div class="lf-sep"></div>' + row('none', '<span class="lf-none">' + t('lf.noLabel') + '</span>', unl) + '</div>' +
        '<div class="lf-foot"><button type="button" class="linkbtn" data-act="lfclear">' + t('common.clear') + '</button><button type="button" class="btn small primary" data-act="lfdone">' + t('common.done') + '</button></div>' +
      '</div></div>';
  }
  function lfOpen(open, focusBtn) {
    var pop = $('#lf-pop'), btn = $('#lf-btn'); if (!pop || !btn) return;
    pop.hidden = !open; btn.setAttribute('aria-expanded', String(open));
    if (open) { var f = pop.querySelector('input[type=checkbox]'); if (f) f.focus(); }
    else if (focusBtn) btn.focus();
  }
  function lfSync() {
    var multi = filt.labels.filter(function (x) { return x !== 'none'; }).length > 1;
    var sum = $('#lf-sum'); if (sum) sum.innerHTML = labelFilterSummary();
    var btn = $('#lf-btn'); if (btn) btn.classList.toggle('on', filt.labels.length > 0);
    Array.prototype.forEach.call(document.querySelectorAll('#lf-seg button'), function (b) { b.disabled = !multi; b.setAttribute('aria-pressed', String(filt.match === b.dataset.m)); });
    Array.prototype.forEach.call(document.querySelectorAll('#lf-pop [data-flbl]'), function (c) { var v = c.dataset.flbl; c.checked = filt.labels.indexOf(v === 'none' ? v : Number(v)) >= 0; });
    pg.tx.page = 1; applyPage('tx');
  }
  function labelMatch(t) {
    var fl = filt.labels; if (!fl.length) return true;
    var tl = t.labels || [], ids = fl.filter(function (x) { return x !== 'none'; });
    var has = function (id) { return tl.indexOf(id) >= 0; };
    if (fl.indexOf('none') >= 0 && !tl.length) return true;
    return ids.length > 0 && (filt.match === 'all' ? ids.every(has) : ids.some(has));
  }

  // Payments per card, oldest first (date, then id), used by the "Payments" filter.
  function paymentsByCard() {
    var by = {};
    state.transactions.forEach(function (t) { if (t.type === 'Payment') (by[t.cardId] = by[t.cardId] || []).push(t); });
    Object.keys(by).forEach(function (k) { by[k].sort(txAsc); });
    return by;
  }
  function txAsc(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id; }
  // Returns a predicate for the Payments filter, or null when it is off.
  //   'out'  -> purchases/fees/refunds after each card's latest payment (still outstanding)
  //   'p<id>' -> the activity between that payment and the next payment on the same card
  function payFilter() {
    if (!filt.pay) return null;
    var by = paymentsByCard();
    if (filt.pay === 'out') {
      return function (t) {
        if (t.type === 'Payment') return false;
        var list = by[t.cardId]; if (!list) return true;
        return txAsc(list[list.length - 1], t) < 0;
      };
    }
    var id = Number(filt.pay.slice(1)), start = state.transactions.find(function (t) { return t.id === id; });
    if (!start) return null;
    var list = by[start.cardId] || [], i = list.findIndex(function (p) { return p.id === id; }), next = list[i + 1];
    return function (t) {
      if (t.type === 'Payment' || t.cardId !== start.cardId) return false;
      return txAsc(start, t) < 0 && (!next || txAsc(t, next) < 0);
    };
  }
  function payOptions() {
    var pays = state.transactions.filter(function (t) { return t.type === 'Payment'; }).sort(function (a, b) { return -txAsc(a, b); });
    var h = '<option value=""' + (!filt.pay ? ' selected' : '') + '>' + t('tx.allActivity') + '</option><option value="out"' + (filt.pay === 'out' ? ' selected' : '') + '>' + t('tx.outstanding') + '</option>';
    if (pays.length) {
      h += '<optgroup label="' + t('tx.afterPayment') + '">' + pays.map(function (p) {
        var v = 'p' + p.id;
        return '<option value="' + v + '"' + (filt.pay === v ? ' selected' : '') + '>' + esc(dshow(p.date) + ' · ' + cardName(p.cardId) + ' · ' + rp(p.amount)) + '</option>';
      }).join('') + '</optgroup>';
    }
    return h;
  }
  function txFiltered() {
    var q = filt.q.trim().toLowerCase(), pf = payFilter();
    return state.transactions.filter(function (t) {
      if (filt.card && String(t.cardId) !== String(filt.card)) return false;
      if (pf && !pf(t)) return false;
      if (!labelMatch(t)) return false;
      if (!q) return true;
      var names = (t.labels || []).map(function (id) { var l = labelOf(id); return l ? l.name : ''; }).join(' ');
      return (t.desc + ' ' + t.cat + ' ' + names).toLowerCase().indexOf(q) >= 0;
    });
  }
  function selHtml() {
    var n = sel.size, left, matchIds = txView.matchIds;
    if (!n && filt.pay) {
      var byId = {}; state.transactions.forEach(function (t) { byId[t.id] = t; });
      var net = matchIds.reduce(function (a, id) { return a + signedAmt(byId[id]); }, 0);
      left = '<span class="muted">' + t('tx.net', { count: t('count.transactions', { count: matchIds.length }), amount: rp(net) }) + '</span>';
    } else if (!n) left = '<span class="muted">' + t('tx.selectHint') + '</span>';
    else {
      left = '<b>' + t('tx.selected', { count: n }) + '</b>';
      var pageAll = txView.pageIds.length && txView.pageIds.every(function (id) { return sel.has(id); });
      if (pageAll && matchIds.length > txView.pageIds.length && !matchIds.every(function (id) { return sel.has(id); })) left += ' <button type="button" class="linkbtn" data-act="selmatch">' + t('tx.selectAllMatching', { count: matchIds.length }) + '</button>';
      left += ' <button type="button" class="linkbtn" data-act="selclear">' + t('common.clear') + '</button>';
    }
    var dis = n ? '' : ' disabled';
    var lopts = state.labels.map(function (l) { return '<option value="' + l.id + '">' + esc(l.name) + '</option>'; }).join('');
    return '<div class="selinfo" aria-live="polite">' + left + '</div><div class="selact">' +
      '<select data-bulk="add" aria-label="' + t('tx.addLabelAria') + '"' + dis + '><option value="">' + t('tx.addLabel') + '</option>' + lopts + '</select>' +
      '<select data-bulk="remove" aria-label="' + t('tx.removeLabelAria') + '"' + dis + '><option value="">' + t('tx.removeLabel') + '</option>' + lopts + '</select>' +
      '<button type="button" class="btn small ghost" data-act="exportpdf"' + dis + '>' + icon('file') + t('tx.exportPdf') + (n ? ' (' + n + ')' : '') + '</button></div>';
  }
  function txPart() {
    var all = txFiltered(), list = sortList('tx', all, txSortVal), info = paged('tx', list);
    txView.pageIds = info.items.map(function (t) { return t.id; });
    txView.matchIds = list.map(function (t) { return t.id; });
    var pageAll = txView.pageIds.length && txView.pageIds.every(function (id) { return sel.has(id); });
    var pageSome = txView.pageIds.some(function (id) { return sel.has(id); });
    var head = sortHead('tx', TX_COLS, '<th scope="col" class="chk"><input type="checkbox" id="selpage" aria-label="' + t('tx.selectPageAria') + '"' + (pageAll ? ' checked' : '') + (txView.pageIds.length ? '' : ' disabled') + '></th>', '<th scope="col"><span class="sr">' + t('common.actions') + '</span></th>');
    if (!list.length) return { head: head, sel: selHtml(), rows: '<tr><td colspan="8" class="empty">' + t('tx.noMatch') + '</td></tr>', pager: '', some: false };
    // Row callbacks shadow t() with the transaction; helpers they call (te, typeText, rowActs) use the outer t().
    var rows = info.items.map(function (t) {
      var cls = t.type === 'Payment' ? 't-payment' : t.type === 'Refund' ? 't-refund' : t.type === 'Fee/Interest' ? 't-fee' : 't-purchase';
      var credit = t.type === 'Payment' || t.type === 'Refund';
      var on = sel.has(t.id);
      return '<tr class="' + (on ? 'selected' : '') + '"><td class="chk"><input type="checkbox" data-sel="' + t.id + '" aria-label="' + te('tx.selectRowAria', { name: t.desc }) + '"' + (on ? ' checked' : '') + '></td>' +
        '<td class="nowrap">' + dshow(t.date) + '</td><td class="muted nowrap">' + esc(cardName(t.cardId)) + '</td><td class="desc"><span class="d">' + esc(t.desc) + '</span>' + chipsFor(t) + '</td><td class="muted">' + esc(t.cat) + '</td><td><span class="type ' + cls + '">' + esc(typeText(t.type)) + '</span></td><td class="num amt' + (credit ? ' credit' : '') + '">' + rpTx(t) + '</td>' +
        '<td class="acts">' + rowActs('tx' + t.id, t.id, 'edittx', 'deltx') + '</td></tr>';
    }).join('');
    return { head: head, sel: selHtml(), rows: rows, pager: pagerHtml('tx', info), some: pageSome && !pageAll };
  }
  function applyTx() {
    if (phoneMq.matches) { applyTxPhone(); return; }
    var p = txPart();
    $('#txhead').innerHTML = p.head; $('#txbody').innerHTML = p.rows; $('#txpager').innerHTML = p.pager; $('#txsel').innerHTML = p.sel;
    var cb = $('#selpage'); if (cb) cb.indeterminate = p.some;
  }
  function syncPick() {
    var box = $('#tx-labels'); if (!box) return;
    var btns = box.querySelectorAll('.lblbtn'), n = box.querySelectorAll('[aria-pressed="true"]').length;
    Array.prototype.forEach.call(btns, function (b) { b.disabled = n >= MAX_TX_LABELS && b.getAttribute('aria-pressed') !== 'true'; });
  }
  function exportPdf() {
    if (!sel.size) { toast(t('tx.selectFirst')); return; }
    var ids = sortList('tx', state.transactions, txSortVal).filter(function (t) { return sel.has(t.id); }).map(function (t) { return t.id; });
    act(function () { return download('POST', '/api/export.pdf', { ids: ids, lang: I18N.lang }, 'transaksi-' + todayISO() + '.pdf'); },
      t('tx.pdfReady', { count: ids.length }));
  }

  /* ---------- full backup & restore (Settings) ---------- */
  function countRecords(d) {
    return ['cards', 'transactions', 'statements', 'installments'].reduce(function (n, k) { return n + (Array.isArray(d[k]) ? d[k].length : 0); }, 0);
  }
  function savedText(exported) {
    var d = new Date(typeof exported === 'string' ? exported : NaN);
    return isNaN(d) ? '' : t('exp.saved', { date: dshow(iso(d)) });
  }
  function focusId(id) { var el = document.getElementById(id); if (el) el.focus(); }
  function pickBackup(f) {
    if (!f) return;
    if (f.size > MAX_BACKUP_BYTES) { toast(t('exp.tooLarge')); return; }
    f.text().then(function (txt) {
      var j;
      try { j = JSON.parse(txt); } catch (e) { throw new Error(t('exp.notJson')); }
      if (!j || j.app !== 'kartukredit-tracker' || !j.data) throw new Error(t('exp.notBackup'));
      if (!state || tab !== 'settings' || busy) return;
      pendingImport = { body: j, name: f.name, count: countRecords(j.data), exported: j.exported };
      render(); focusId('import-confirm');
    }).catch(function (e) { toast(e.message); });
  }
  function cancelImport() { pendingImport = null; render(); focusId('restore-btn'); }
  function dataBusy(on) { Array.prototype.forEach.call(document.querySelectorAll('#set-data button'), function (b) { b.disabled = on; }); }
  function downloadBackup() {
    if (busy) return;
    dataBusy(true);
    act(function () { return download('GET', '/api/export/backup.json', undefined, 'kartukredit-tracker-backup-' + todayISO() + '.json'); })
      .then(function () { dataBusy(false); focusId('backup-download'); });
  }
  function runImport() {
    if (busy || !pendingImport) return;
    var body = pendingImport.body;
    dataBusy(true);
    act(function () {
      return api('POST', '/api/import', body).then(function () {
        // Restored records have new ids, so filters, selection and pages start over.
        pendingImport = null; sel.clear(); filt = freshFilt(); pg.tx.page = pg.bill.page = 1;
        return reload();
      });
    }, t('exp.restored')).then(function () {
      if (!state) return;
      if (!pendingImport && $('#import-confirm')) render(); // restored, but the refresh failed
      dataBusy(false);
      focusId(pendingImport ? 'import-confirm' : 'restore-btn');
    });
  }

  function vCards() {
    var h = emptyBanner();
    if (phoneMq.matches && state.cards.length) return h + groupsHtml() + cardsPhone();
    if (state.cards.length) h += '<div class="cardgrid">' + state.cards.map(function (c) { return cardVisual(c, true); }).join('') + '</div>';
    h += groupsHtml();
    h += '<section class="panel"><div class="scroll"><table><thead><tr><th scope="col">' + t('col.card') + '</th><th scope="col">' + t('col.last4') + '</th><th scope="col" class="num">' + t('col.limit') + '</th><th scope="col">' + t('col.closesDue') + '</th><th scope="col" class="num">' + t('col.fee') + '</th><th scope="col" class="num">' + t('col.bal') + '</th><th scope="col" class="num">' + t('col.util') + '</th><th scope="col"><span class="sr">' + t('common.actions') + '</span></th></tr></thead><tbody>';
    if (!state.cards.length) h += '<tr><td colspan="8" class="empty">' + t('cards.none') + '</td></tr>';
    state.cards.forEach(function (c) {
      var bl = balance(c.id), cr = cardCredit(c), u = cr.util, hold = heldBy(c.id), n = state.transactions.filter(function (tx) { return tx.cardId === c.id; }).length;
      h += '<tr><td><span class="strong">' + esc(c.name) + '</span><div class="muted small">' + esc(c.issuer) + '</div>' + (confirmDel === 'card' + c.id ? '<div class="warntext">' + cardDelWarn(c, n) + '</div>' : '') + '</td><td class="mono">' + esc(c.last4 || '—') + '</td><td class="num">' + rp(cr.limit) + sharedTag(c) + '</td><td class="nowrap">' + te('cards.day', { day: String(c.closeDay || '—') }) + ' / ' + te('cards.day', { day: String(c.dueDay || '—') }) + '</td><td class="num muted">' + rp(c.fee) + '</td><td class="num strong">' + rp(bl) + (hold ? '<div class="muted small held-note">' + t('inst.plusHeld', { amount: rp(hold) }) + '</div>' : '') + '</td>' +
        '<td class="num"><span class="pill ' + utilCls(u) + '">' + pct(u) + '</span></td>' +
        '<td class="acts">' + rowActs('card' + c.id, c.id, 'editcard', 'delcard') + '</td></tr>';
    });
    return h + '</tbody></table></div></section>';
  }

  function groupsHtml() {
    if (!state.limitGroups.length) return '';
    return '<section class="panel padded groups"><div class="block-head"><h2>' + t('limit.title') + '</h2></div>' + state.limitGroups.map(function (g) {
      var cards = groupCards(g), cr = groupCredit(g), key = 'grp' + g.id, warn = '';
      if (confirmDel === key) {
        var unset = cards.filter(function (c) { return !c.limit; }).map(function (c) { return c.name; });
        warn = t('limit.stopWarn') + (unset.length ? ' ' + te('limit.stopUnset', { names: unset.join(', ') }) : '');
      }
      return '<div class="grouprow"><div class="gr-main"><h3>' + esc(g.name) + '</h3><p class="muted small">' + esc(cards.map(function (c) { return c.name; }).join(' · ')) + '</p></div>' +
        '<div class="gr-amts"><p>' + t('limit.usedOf', { used: '<span class="num strong">' + rp(cr.used) + '</span>', limit: '<span class="num">' + rp(cr.limit) + '</span>' }) + '</p>' +
        '<p class="muted small">' + t('card.available') + ' <span class="num gr-avail">' + rp(cr.avail) + '</span></p>' +
        (cr.held ? '<p class="muted small gr-held">' + t('col.bal') + ' <span class="num">' + rp(cr.bal) + '</span> · ' + t('inst.held') + ' <span class="num">' + rp(cr.held) + '</span></p>' : '') + '</div>' +
        '<div class="gr-util"><div class="bar" role="img" aria-label="' + t('card.utilAria', { pct: pct(cr.util) }) + '">' + utilBar(cr) + '</div><span class="pill ' + utilCls(cr.util) + '">' + pct(cr.util) + '</span></div>' +
        '<div class="gr-foot">' + (warn ? '<p class="warntext">' + warn + '</p>' : '') + rowActs(key, g.id, 'editgroup', 'delgroup', '', ['limit.stop', 'limit.stopConfirm']) + '</div></div>';
    }).join('') + '</section>';
  }

  /* ---------- installments ---------- */
  function instEnd(x) { return dpart(addMonths(x.nextDate, x.tenor - x.billed - 1, x.billDay), { month: 'short', year: 'numeric' }); }
  function instNote(x) { return (x.holdsLimit ? '' : ' · ' + t('inst.noHold')); }
  function instProgress(x) {
    var k = x.billed + '/' + x.tenor;
    return '<div class="ins-prog"><span class="num">' + k + '</span><div class="bar" role="img" aria-label="' + t('inst.progressAria', { k: x.billed, n: x.tenor }) + '"><i style="width:' + (x.billed / x.tenor * 100).toFixed(2) + '%"></i></div></div>';
  }
  // The recorded transactions of a plan (its months and a payoff). The server tells which ones are paid.
  function instTxs(x) { return state.transactions.filter(function (y) { return y.installmentId === x.id; }); }
  function instSummary(x) {
    var txs = instTxs(x), unpaid = txs.filter(function (y) { return !y.paid; }).length;
    var months = txs.filter(function (y) { return y.installmentNo != null; }).length;
    // Months without a transaction are unknown, so they are never called paid.
    var pill = unpaid ? '<span class="pill warn">' + t('inst.nUnpaid', { count: unpaid }) + '</span>'
      : txs.length ? '<span class="pill ok">' + t(months < x.billed ? 'inst.recordedPaid' : 'inst.allPaid') + '</span>' : '';
    return '<div class="ins-sum">' + pill + '<button type="button" class="btn ghost small" data-act="instmonths" data-id="' + x.id + '">' + t('inst.months') + '</button></div>';
  }
  function instMonthsHtml(x) {
    var by = {}, payoff = null, h = '', k;
    instTxs(x).forEach(function (y) { if (y.installmentNo == null) payoff = y; else by[y.installmentNo] = y; });
    var row = function (name, date, amount, cls, status) {
      return '<li' + (date ? '' : ' class="bare"') + '><span class="im-n num">' + name + '</span>' + (date ? '<span class="im-d">' + dshow(date) + '</span><span class="im-a num">' + amount + '</span>' : '') + '<span class="im-s"><span class="pill ' + cls + '">' + t(status) + '</span></span></li>';
    };
    var txRow = function (name, y) { return row(name, y.date, rpTx(y), y.paid ? 'ok' : 'warn', y.paid ? 'inst.paid' : 'inst.unpaid'); };
    for (k = 1; k <= x.billed; k++) h += by[k] ? txRow(k + '/' + x.tenor, by[k]) : row(k + '/' + x.tenor, '', '', 'neutral', 'inst.notRecorded');
    if (x.settledDate) {
      if (payoff) h += txRow(t('inst.payoffRow'), payoff);
      // One row for all months the payoff replaced.
      if (x.billed < x.tenor) h += row((x.billed + 1 < x.tenor ? x.billed + 1 + '–' : '') + x.tenor + '/' + x.tenor, '', '', 'neutral', 'inst.early');
    } else for (; k <= x.tenor; k++) h += row(k + '/' + x.tenor, addMonths(x.nextDate, k - x.billed - 1, x.billDay), rp(x.amount), 'neutral', 'inst.notYet');
    return '<ul class="ins-months" id="ins-months" data-id="' + x.id + '">' + h + '</ul>';
  }
  function openInstMonths(x, fromEl) {
    showSheet(t('inst.months'), '<p class="im-plan"><b>' + esc(x.name) + '</b><span class="muted small">' + esc(cardName(x.cardId)) + '</span></p><p class="hint">' + t('inst.monthsHint') + '</p>' + instMonthsHtml(x), '.sheet-head .iconbtn', fromEl);
  }
  function instActs(x) {
    return rowActs('ins' + x.id, x.id, x.settledDate ? null : 'editinst', 'delinst', instActive(x) ? '<button class="btn ghost small" data-act="payoff" data-id="' + x.id + '">' + t('inst.payoff') + '</button>' : '');
  }
  function instWarn(x, tag) { return confirmDel === 'ins' + x.id ? '<' + tag + ' class="warntext">' + t(instHeld(x) ? 'inst.delWarnHeld' : 'inst.delWarn') + '</' + tag + '>' : ''; }
  function instStatus(x) { return x.settledDate ? t('inst.paidOffOn', { date: dshow(x.settledDate) }) : t('inst.completed'); }

  // Plans recorded by hand: purchases like "Power Cash 3/12" that belong to no plan yet, grouped by card, name and months.
  // Only an offer, because a date such as "Dinner 11/12" looks the same.
  var FOUND_KEY = 'kk-found-hidden';
  function hiddenFound() { try { var a = JSON.parse(localStorage.getItem(FOUND_KEY)); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function setHiddenFound(a) { try { localStorage.setItem(FOUND_KEY, JSON.stringify(a)); } catch (e) {} }
  function foundPlans() {
    var by = {};
    state.transactions.forEach(function (x) {
      var m = x.type === 'Purchase' && x.installmentId == null && x.desc.trim().match(/^(.*\S)\s+(\d{1,3})\/(\d{1,3})$/); if (!m) return;
      var k = Number(m[2]), n = Number(m[3]); if (k < 1 || k > n || n < 2 || n > MAX_TENOR) return;
      var key = JSON.stringify([x.cardId, m[1].toLowerCase(), n]);
      (by[key] = by[key] || []).push({ k: k, n: n, name: m[1], tx: x });
    });
    return Object.keys(by).map(function (key) {
      var list = by[key].sort(function (a, b) { return b.k - a.k || txAsc(b.tx, a.tx); }), top = list[0], months = {};
      // One transaction per month; if a month is there twice, the one with the same amount as the latest month.
      list.forEach(function (r) { var cur = months[r.k]; if (!cur || (cur.tx.amount !== top.tx.amount && r.tx.amount === top.tx.amount)) months[r.k] = r; });
      var txs = Object.keys(months).map(function (k) { return months[k].tx; }), day = Number(top.tx.date.slice(8));
      // Billed on the last day of a short month: an earlier month tells the real billing day.
      if (top.tx.date === addMonths(top.tx.date, 0, 31)) txs.forEach(function (x) { day = Math.max(day, Number(x.date.slice(8))); });
      return { key: key, id: top.tx.id, k: top.k, name: top.name.slice(0, 190), cardId: top.tx.cardId, cat: top.tx.cat, amount: top.tx.amount, tenor: top.n, billed: top.k, nextDate: addMonths(top.tx.date, 1, day), holdsLimit: true, links: txs.map(function (x) { return x.id; }) };
    }).filter(function (p) {
      // The same plan is tracked already: the extra row is more likely a duplicate than a second plan.
      return p.k < p.tenor && !state.installments.some(function (x) { return instActive(x) && x.cardId === p.cardId && x.tenor === p.tenor && x.name.toLowerCase() === p.name.toLowerCase(); });
    });
  }
  function foundHtml(found) {
    var off = hiddenFound(), list = found.filter(function (p) { return off.indexOf(p.key) < 0; }), gone = found.length - list.length;
    var show = gone ? '<button type="button" class="linkbtn" data-act="foundshow">' + t('inst.foundShow', { count: gone }) + '</button>' : '';
    if (!list.length) return show ? '<p class="found-off">' + show + '</p>' : '';
    return '<section class="panel padded found" id="ins-found"><div class="block-head"><h2>' + t('inst.found') + '</h2>' + show + '</div><p class="hint">' + t('inst.foundHint') + '</p>' + list.map(function (p) {
      return '<div class="listrow"><div class="lr-main"><span class="lr-t">' + esc(p.name) + ' ' + p.k + '/' + p.tenor + '</span><span class="lr-s">' + esc(cardName(p.cardId)) + ' · ' + t('inst.perMonth', { amount: '<span class="num">' + rp(p.amount) + '</span>' }) + '</span></div>' +
        '<div class="btns"><button type="button" class="btn small ghost" data-act="foundhide" data-id="' + p.id + '" aria-label="' + te('inst.dismissAria', { name: p.name }) + '">' + t('inst.dismiss') + '</button><button type="button" class="btn small primary" data-act="foundtrack" data-id="' + p.id + '" aria-label="' + te('inst.trackAria', { name: p.name }) + '">' + t('inst.track') + '</button></div></div>';
    }).join('') + '</section>';
  }

  function vInstallments() {
    if (!state.cards.length) return emptyBanner() + '<div class="panel"><div class="empty big"><p>' + t('inst.needCard') + '</p><button class="btn primary" data-act="newcard">' + icon('plus') + t('act.addCard') + '</button></div></div>';
    var active = state.installments.filter(instActive).sort(function (a, b) { return a.nextDate < b.nextDate ? -1 : a.nextDate > b.nextDate ? 1 : a.id - b.id; });
    var done = state.installments.filter(function (x) { return !instActive(x); }).reverse(), found = foundHtml(foundPlans()), h = '';
    if (!state.installments.length) return found + '<div class="panel"><div class="empty big"><h2>' + t('inst.emptyTitle') + '</h2><p>' + t('inst.emptyText') + '</p><button class="btn primary" data-act="newinst">' + icon('plus') + t('inst.add') + '</button></div></div>';
    var unpaid = state.transactions.reduce(function (n, y) { return y.installmentId != null && !y.paid ? n + y.amount : n; }, 0);
    h += '<div class="stats" id="ins-stats">' + tile(t('inst.heldNow'), rp(active.reduce(function (n, x) { return n + instHeld(x); }, 0)), t('inst.heldNote')) +
      tile(t('inst.duePerMonth'), rp(active.reduce(function (n, x) { return n + x.amount; }, 0)), t('inst.dueNote')) + tile(t('inst.active'), String(active.length), t('inst.planWord', { count: active.length })) +
      tile(t('inst.unpaidNow'), rp(unpaid), t('inst.unpaidNote'), unpaid ? 'warn' : '') + '</div>' + found;
    h += '<section class="section" id="ins-active"><h2>' + t('inst.activeTitle') + '</h2>' + (active.length ? instList(active, true) : '<div class="panel"><div class="empty big"><p>' + t('inst.noneActive') + '</p></div></div>') + '</section>';
    if (done.length) h += '<section class="section" id="ins-done"><h2>' + t('inst.doneTitle') + '</h2>' + instList(done, false) + '</section>';
    return h;
  }
  function instList(list, active) {
    if (phoneMq.matches) return '<div class="mlist">' + list.map(function (x) {
      return '<article class="mitem" data-inst="' + x.id + '"><div class="mi-top"><div class="mi-t"><h3>' + esc(x.name) + '</h3><p class="muted small">' + esc(cardName(x.cardId)) + instNote(x) + '</p></div>' + (active ? '' : '<span class="pill ok">' + instStatus(x) + '</span>') + '</div>' +
        '<p class="mi-amt num">' + t('inst.perMonth', { amount: rp(x.amount) }) + '</p>' + instProgress(x) + instSummary(x) +
        (active ? factsHtml([[t('col.rem'), rp(instLeft(x))], [t('inst.next'), dshow(x.nextDate)], [t('inst.ends'), instEnd(x)]]) : '') + instWarn(x, 'p') + instActs(x) + '</article>';
    }).join('') + '</div>';
    var th = function (key, cls) { return '<th scope="col"' + (cls ? ' class="' + cls + '"' : '') + '>' + t(key) + '</th>'; };
    return '<div class="panel"><div class="scroll"><table class="bill-table"><thead><tr>' + th('inst.plan') + th('inst.progress') + th('inst.monthly', 'num') +
      (active ? th('col.rem', 'num') + th('inst.next') + th('inst.ends') : th('col.status')) + '<th scope="col"><span class="sr">' + t('common.actions') + '</span></th></tr></thead><tbody>' + list.map(function (x) {
        return '<tr data-inst="' + x.id + '"><td><span class="strong">' + esc(x.name) + '</span><div class="muted small">' + esc(cardName(x.cardId)) + instNote(x) + '</div>' + instWarn(x, 'div') + '</td><td><div class="ins-cell">' + instProgress(x) + instSummary(x) + '</div></td><td class="num">' + rp(x.amount) + '</td>' +
          (active ? '<td class="num strong">' + rp(instLeft(x)) + '</td><td class="nowrap">' + dshow(x.nextDate) + '</td><td class="nowrap">' + instEnd(x) + '</td>' : '<td><span class="pill ok">' + instStatus(x) + '</span></td>') +
          '<td class="acts">' + instActs(x) + '</td></tr>';
      }).join('') + '</tbody></table></div></div>';
  }

  function vBilling() {
    if (!state.cards.length) return emptyBanner() + '<div class="panel"><div class="empty big"><p>' + t('bill.needCard') + '</p><button class="btn primary" data-act="newcard">' + icon('plus') + t('act.addCard') + '</button></div></div>';
    if (phoneMq.matches) return vBillPhone();
    var bp = billPart();
    return '<section class="panel">' +
      '<div class="scroll"><table class="bill-table"><thead id="billhead">' + bp.head + '</thead><tbody id="billbody">' + bp.rows + '</tbody></table></div>' +
      '<div id="billpager">' + bp.pager + '</div></section>';
  }
  function billPart() {
    var list = sortList('bill', state.statements, billSortVal), binfo = paged('bill', list), h = '';
    var head = sortHead('bill', BILL_COLS, '', '<th scope="col"><span class="sr">' + t('common.actions') + '</span></th>');
    if (!state.statements.length) h += '<tr><td colspan="9" class="empty">' + t('bill.none') + '</td></tr>';
    binfo.items.forEach(function (b) {
      var i = billInfo(b);
      h += '<tr><td class="nowrap"><span class="strong">' + esc(cardName(b.cardId)) + '</span></td><td class="nowrap">' + dshow(b.stmtDate) + '</td><td class="nowrap">' + dshow(b.dueDate) + (i.rem > 0 ? '<div class="muted small">' + dueText(i.days) + '</div>' : '') + '</td><td class="num">' + rp(b.stmtBal) + '</td><td class="num muted">' + rp(b.minDue) + '</td><td class="num">' + rp(b.paid) + (b.paidDate ? '<div class="muted small">' + dshow(b.paidDate) + '</div>' : '') + '</td><td class="num strong">' + rp(i.rem) + '</td><td><span class="pill ' + i.cls + '">' + statusText(i.status) + '</span></td>' +
        '<td class="acts">' + rowActs('bill' + b.id, b.id, null, 'delbill', i.rem > 0 ? '<button class="btn small primary" data-act="payopen" data-id="' + b.id + '">' + t('bill.payBtn') + '</button>' : '') + '</td></tr>';
    });
    return { head: head, rows: h, pager: pagerHtml('bill', binfo) };
  }
  function applyBill() {
    var p;
    if (phoneMq.matches) { p = billPhone(); $('#billlist').innerHTML = p.rows; $('#billpager').innerHTML = p.pager; return; }
    p = billPart(); $('#billhead').innerHTML = p.head; $('#billbody').innerHTML = p.rows; $('#billpager').innerHTML = p.pager;
  }
  function applyPage(k) { confirmDel = null; if (k === 'tx') applyTx(); else applyBill(); }

  /* ---------- Settings (Ledger Suite settings pattern, see .settings in shared.css) ---------- */
  function setSection(id, title, desc, rows, danger) {
    return '<section class="set-section' + (danger ? ' set-danger' : '') + '" id="' + id + '" aria-labelledby="' + id + '-h"><div class="set-head"><h2 id="' + id + '-h">' + title + '</h2>' +
      (desc ? '<p>' + desc + '</p>' : '') + '</div>' + rows.join('') + '</section>';
  }
  // o: layout ('block' | 'inline'), labelFor (when the control is one input/select), labelId, icon, extra (appended after
  // the control, e.g. a confirm strip). A row without a label renders only its control.
  function setRow(label, desc, ctrl, o) {
    o = o || {};
    var lab = o.labelFor ? '<label class="set-label" for="' + o.labelFor + '">' + label + '</label>'
      : '<span class="set-label"' + (o.labelId ? ' id="' + o.labelId + '"' : '') + '>' + (o.icon ? icon(o.icon) : '') + label + '</span>';
    return '<div class="set-row' + (o.layout ? ' is-' + o.layout : '') + '">' +
      (label != null ? '<div class="set-row-text">' + lab + (desc ? '<span class="set-desc">' + desc + '</span>' : '') + '</div>' : '') +
      (ctrl ? '<div class="set-row-ctrl">' + ctrl + '</div>' : '') + (o.extra || '') + '</div>';
  }
  // Segmented control: opts are [value, label, lang?]; each button carries data-act + data-v.
  function segmented(labelId, opts, val, actName) {
    return '<div class="seg" role="group" aria-labelledby="' + labelId + '">' + opts.map(function (o) {
      return '<button type="button" data-act="' + actName + '" data-v="' + esc(o[0]) + '"' + (o[2] ? ' lang="' + o[2] + '"' : '') + ' aria-pressed="' + (String(o[0]) === String(val)) + '">' + esc(o[1]) + '</button>';
    }).join('') + '</div>';
  }
  // Inline confirmation strip for a destructive action (Escape or Cancel returns focus to the trigger).
  function setConfirm(id, msg, confirmLabel, confirmAct, cancelAct) {
    return '<div class="set-confirm" role="alertdialog" aria-labelledby="' + id + '-msg">' + icon('alert') + '<p id="' + id + '-msg">' + msg + '</p>' +
      '<div class="set-confirm-actions"><button class="btn danger small" type="button" id="' + id + '" data-act="' + confirmAct + '">' + confirmLabel + '</button>' +
      '<button class="btn ghost small" type="button" data-act="' + cancelAct + '">' + t('common.cancel') + '</button></div></div>';
  }

  function vSettings() {
    var h = '<div class="settings">';
    h += setSection('set-appearance', t('settings.appearance'), t('settings.appearanceDesc'), [
      setRow(t('settings.theme'), null, segmented('set-theme-l', THEMES.map(function (x) { return [x, t('theme.' + x)]; }), SuiteTheme.value, 'settheme'), { labelId: 'set-theme-l' }),
      // Language names are endonyms and never translated.
      setRow(t('lang.label'), null, segmented('set-lang-l', [['en', 'English', 'en'], ['id', 'Bahasa Indonesia', 'id']], I18N.lang, 'setlang'), { labelId: 'set-lang-l' }),
      setRow(t('privacy.hide'), t('set.hide.hint'), '<button class="switch" type="button" role="switch" data-act="privacy" aria-checked="' + SuitePrivacy.hidden + '" aria-labelledby="set-hide-l"><span class="knob"></span></button>',
        { labelId: 'set-hide-l', layout: 'inline' })
    ]);

    var chips = '<div class="chips">' + state.categories.map(function (c) {
      return '<span class="chip">' + esc(c.name) + '<button type="button" data-act="delcat" data-id="' + c.id + '" aria-label="' + te('set.removeAria', { name: c.name }) + '">' + icon('x') + '</button></span>';
    }).join('') + '</div>';
    var catForm = '<form class="inline-form" id="catform"><div class="grow"><label for="cat-name">' + t('set.newCategory') + '</label><input id="cat-name" type="text" required maxlength="40" placeholder="' + t('set.categoryPh') + '"></div><button class="btn primary" type="submit">' + t('common.add') + '</button></form>';
    h += setSection('set-categories', t('set.categories'), t('set.categoriesHint'), [setRow(null, null, chips, { layout: 'block' }), setRow(null, null, catForm, { layout: 'block' })]);

    var lbls = '<div class="lbllist">' + state.labels.map(function (l) {
      var n = state.transactions.filter(function (t) { return (t.labels || []).indexOf(l.id) >= 0; }).length;
      return '<div class="lblrow">' + chip(l) + '<span class="muted small">' + t('count.transactions', { count: n }) + '</span>' +
        (confirmDel === 'lbl' + l.id ? '<span class="warntext">' + t('set.removesFrom', { count: n }) + '</span>' : '<span></span>') + rowActs('lbl' + l.id, l.id, null, 'dellbl') + '</div>';
    }).join('') + (state.labels.length ? '' : '<p class="hint">' + t('set.noLabels') + '</p>') + '</div>';
    var lblForm = '<form class="inline-form" id="lblform"><div class="grow"><label for="lbl-name">' + t('set.newLabel') + '</label><input id="lbl-name" type="text" required maxlength="24" placeholder="' + t('set.labelPh') + '"></div>' +
      '<fieldset class="swatches"><legend>' + t('set.color') + '</legend>' + LABEL_COLORS.map(function (c, i) { return '<label class="swatch"><input type="radio" name="lblcolor" value="' + c[0] + '"' + (i === 0 ? ' checked' : '') + '><span class="dot" style="background:' + c[0] + '"></span><span class="sr">' + t('color.' + c[1]) + '</span></label>'; }).join('') + '</fieldset>' +
      '<button class="btn primary" type="submit">' + t('common.add') + '</button></form>';
    h += setSection('set-labels', t('set.labels'), t('set.labelsHint', { max: MAX_TX_LABELS }), [setRow(null, null, lbls, { layout: 'block' }), setRow(null, null, lblForm, { layout: 'block' })]);

    var pinForm = '<form class="set-form" id="pinform" novalidate>' +
      pinField('pin-cur', t('auth.currentPin'), 'current-password', 'field set-form-full') + pinField('pin-new', t('auth.newPin'), 'new-password', 'field') + pinField('pin-new2', t('auth.confirmNewPin'), 'new-password', 'field') +
      '<p class="set-error" role="alert"></p><div class="set-form-actions"><button class="btn primary" type="submit">' + t('set.changePin') + '</button></div></form>';
    h += setSection('set-security', t('settings.security'), t('settings.securityDesc'), [
      setRow(t('set.changePin'), t('set.changePinHint'), pinForm, { layout: 'block' }),
      setRow(t('settings.lockNow'), t('settings.lockNowDesc'), '<button class="btn ghost" type="button" data-act="logout">' + icon('lock') + t('settings.lockNow') + '</button>')
    ]);

    var backupBtns = '<div class="set-actions"><button class="btn ghost" type="button" id="backup-download" data-act="backup">' + icon('download') + t('exp.download') + '</button>' +
      '<button class="btn ghost" type="button" id="restore-btn" data-act="restore">' + icon('upload') + t('exp.restore') + '</button></div>' +
      '<input type="file" id="restore-file" accept="application/json,.json" hidden>';
    var importConfirm = pendingImport ? setConfirm('import-confirm', t('exp.confirm', {
      cur: '<strong>' + t('exp.records', { count: countRecords(state) }) + '</strong>', inc: '<strong>' + t('exp.records', { count: pendingImport.count }) + '</strong>',
      file: esc(pendingImport.name), saved: esc(savedText(pendingImport.exported)) }), t('exp.replace'), 'importgo', 'importcancel') : '';
    var dataRows = [setRow(t('exp.full'), t('exp.fullDesc'), backupBtns, { layout: 'block', extra: importConfirm }),
      setRow(t('set.exportTitle'), t('set.exportDesc'), '<button class="btn ghost" type="button" data-act="exportcsv">' + icon('download') + t('set.downloadCsv') + '</button>')];
    if (!state.cards.length) dataRows.push(setRow(t('set.sampleTitle'), t('set.sampleDesc'), '<button class="btn ghost" type="button" data-act="demo">' + icon('spark') + t('act.loadSample') + '</button>'));
    h += setSection('set-data', esc(t('set.data')), t('set.dataHint'), dataRows);

    h += setSection('set-about', t('settings.about'), null, [
      setRow(t('app.name'), t('settings.aboutDesc'), hubUrl ? '<a class="btn ghost" href="' + esc(hubUrl) + '">' + icon('hub') + t('hub.label') + '</a>' : '')
    ]);

    h += setSection('set-danger', t('settings.danger'), t('settings.dangerDesc'), [
      setRow(t('set.resetTitle'), t('set.resetHint'), '<button class="btn danger-ghost" type="button" data-act="reset">' + t('set.resetBtn') + '</button>',
        { extra: confirmDel === 'reset' ? setConfirm('reset-confirm', t('set.resetWarn'), t('common.confirmDelete'), 'resetgo', 'resetcancel') : '' })
    ], true);
    return h + '</div>';
  }

  // 6-digit numeric PIN field; masked like a password but shows the number pad on phones.
  function pinField(id, label, autocomplete, cls) {
    return '<div' + (cls ? ' class="' + cls + '"' : '') + '><label for="' + id + '">' + label + '</label><input id="' + id + '" class="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" autocomplete="' + autocomplete + '" title="' + t('auth.sixDigits') + '" placeholder="••••••" required></div>';
  }
  function brandMark() { return '<span class="brand-mark" aria-hidden="true"><i></i></span>'; }
  function brand() { return '<div class="brand">' + brandMark() + '<span class="brand-name">Kartu<b>&nbsp;Kredit</b><span>Tracker</span></span></div>'; }
  function authShell(inner) {
    return '<div class="auth-wrap"><div class="auth-art" aria-hidden="true"><div class="art-card a1"></div><div class="art-card a2"></div><div class="art-copy"><p class="eyebrow">' + t('auth.eyebrow') + '</p><p class="art-title"><span>' + t('auth.tag1') + '</span> <span>' + t('auth.tag2') + '</span></p></div></div>' +
      '<div class="auth-pane"><div class="auth-top">' + brand() + '<div class="auth-tools">' + hubLink() + themeBtn('compact') + langBtn() + '</div></div><div class="auth">' + inner + '</div><p class="auth-foot">' + icon('lock') + t('auth.foot') + '</p></div></div>';
  }
  function vLogin() {
    var create = authStatus === 'create', migrate = authStatus === 'migrate';
    var h = '<h1>' + t(create ? 'auth.createTitle' : migrate ? 'auth.chooseTitle' : 'auth.welcome') + '</h1>' +
      '<p class="hint">' + t(create ? 'auth.createHint' : migrate ? 'auth.migrateHint' : 'auth.unlockHint') + '</p>' +
      '<form class="stack" id="authform">';
    if (migrate) h += '<div><label for="a-cur">' + t('auth.oldPassword') + '</label><input id="a-cur" type="password" autocomplete="current-password" required maxlength="200"></div>';
    if (create || migrate) h += pinField('a-pin', t('auth.newPin'), 'new-password') + pinField('a-pin2', t('auth.confirmPin'), 'new-password');
    else h += pinField('a-pin', t('auth.pin'), 'current-password');
    return authShell(h + '<button class="btn primary block" type="submit">' + t(create || migrate ? 'auth.savePin' : 'auth.unlock') + icon('arrow') + '</button></form>');
  }
  function vSetPin() {
    return authShell('<h1>' + t('auth.chooseTitle') + '</h1><p class="hint">' + t('auth.migrateHint') + '</p>' +
      '<form class="stack" id="pinform">' +
      '<div><label for="pin-cur">' + t('auth.oldPassword') + '</label><input id="pin-cur" type="password" autocomplete="current-password" required maxlength="200"></div>' +
      pinField('pin-new', t('auth.newPin'), 'new-password') + pinField('pin-new2', t('auth.confirmPin'), 'new-password') +
      '<button class="btn primary block" type="submit">' + t('auth.savePin') + icon('arrow') + '</button></form>' +
      '<button class="linkbtn center" type="button" data-act="logout">' + t('auth.signOut') + '</button>');
  }

  /* ---------- Modal / bottom-sheet editors ---------- */
  function closeSheet(noFocus) {
    var layer = $('#layer');
    if (layer) layer.innerHTML = '';
    document.removeEventListener('keydown', onSheetKey);
    document.body.classList.remove('locked');
    if (!noFocus && opener && document.body.contains(opener)) opener.focus();
    opener = null;
  }
  function onSheetKey(e) {
    if (e.key === 'Escape') { closeSheet(); return; }
    if (e.key !== 'Tab') return;
    // Keep keyboard focus inside the dialog.
    var sheet = $('.sheet'); if (!sheet) return;
    var f = sheet.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, a[href]');
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function showSheet(title, html, firstInputSelector, fromEl) {
    opener = fromEl || document.activeElement;
    var layer = $('#layer');
    if (!layer) return;
    layer.innerHTML = '<div class="scrim" id="scrim"><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title"><div class="sheet-head"><h2 id="sheet-title">' + title + '</h2><button type="button" class="iconbtn" data-act="closesheet" aria-label="' + t('common.close') + '">' + icon('x') + '</button></div>' + html + '</div></div>';
    $('#scrim').addEventListener('mousedown', function (e) { if (e.target.id === 'scrim') closeSheet(); });
    document.addEventListener('keydown', onSheetKey);
    document.body.classList.add('locked');
    var first = $(firstInputSelector);
    if (first) first.focus();
  }
  function sheetActions(label, editId) {
    return '<div class="actions"><button class="btn ghost" type="button" data-act="closesheet">' + t('common.cancel') + '</button><button class="btn primary" type="submit"' + (editId != null ? ' data-editid="' + editId + '"' : '') + '>' + label + '</button></div>';
  }

  function openTxSheet(id, fromEl) {
    var e = id ? state.transactions.find(function (x) { return x.id === id; }) : null;
    var d = e || { date: todayISO(), cardId: state.cards[0].id, desc: '', cat: state.categories.length ? state.categories[0].name : 'Other', type: 'Purchase', amount: '', labels: [] };
    var picked = d.labels || [];
    var html = '<form id="txform"><div class="fields">' +
      '<div class="full"><label for="tx-amt">' + t('sheet.amountRp') + '</label><input id="tx-amt" class="amount-in" type="number" min="0" step="1" inputmode="numeric" required placeholder="250000" value="' + esc(d.amount) + '"></div>' +
      '<div class="full"><label for="tx-desc">' + t('col.desc') + '</label><input id="tx-desc" type="text" required maxlength="200" placeholder="' + t('sheet.descPh') + '" value="' + esc(d.desc) + '"></div>' +
      '<div><label for="tx-date">' + t('col.date') + '</label><input id="tx-date" type="date" required value="' + esc(d.date) + '"></div>' +
      '<div><label for="tx-card">' + t('col.card') + '</label><select id="tx-card">' + opts(state.cards, d.cardId, true) + '</select></div>' +
      '<div><label for="tx-cat">' + t('col.cat') + '</label><select id="tx-cat">' + opts(catNames(d.cat), d.cat) + '</select></div>' +
      '<div><label for="tx-type">' + t('col.type') + '</label><select id="tx-type">' + TYPES.map(function (x) { return '<option value="' + esc(x) + '"' + (x === d.type ? ' selected' : '') + '>' + esc(typeText(x)) + '</option>'; }).join('') + '</select></div>' +
      '<div class="lblpick full" id="tx-labels" role="group" aria-label="' + t('sheet.labels') + '"><span class="lblpick-title">' + t('sheet.labels') + ' <span class="muted">' + t('sheet.upTo', { max: MAX_TX_LABELS }) + '</span></span><div class="lblpick-list">' +
      (state.labels.length ? state.labels.map(function (l) { return '<button type="button" class="lblbtn" data-act="togglelbl" data-id="' + l.id + '" aria-pressed="' + (picked.indexOf(l.id) >= 0) + '" style="--c:' + esc(l.color) + '">' + esc(l.name) + '</button>'; }).join('') : '<span class="hint">' + t('lf.empty') + '</span>') + '</div></div>' +
      '</div>' + sheetActions(t(e ? 'common.saveChanges' : 'act.addTransaction'), e ? e.id : null) + '</form>';
    showSheet(t(e ? 'sheet.editTx' : 'sheet.newTx'), html, e ? '#tx-desc' : '#tx-amt', fromEl);
    syncPick();
  }

  function openCardSheet(id, fromEl) {
    var e = id ? cardOf(id) : null;
    var d = e || { name: '', issuer: '', last4: '', limit: '', closeDay: '', dueDay: '', fee: 0 };
    var html = '<form id="cardform"><div class="fields">' +
      '<div class="full"><label for="c-name">' + t('sheet.cardName') + '</label><input id="c-name" type="text" required maxlength="120" placeholder="' + t('sheet.cardNamePh') + '" value="' + esc(d.name) + '"></div>' +
      '<div><label for="c-issuer">' + t('sheet.issuer') + '</label><input id="c-issuer" type="text" maxlength="120" placeholder="' + t('sheet.issuerPh') + '" value="' + esc(d.issuer) + '"></div>' +
      '<div><label for="c-last4">' + t('sheet.last4') + '</label><input id="c-last4" type="text" maxlength="4" inputmode="numeric" pattern="[0-9]{4}" placeholder="1234" value="' + esc(d.last4) + '"></div>' +
      '<div class="full" id="c-group-box"></div>' +
      '<div class="full" id="c-limit-box"><label for="c-limit">' + t('sheet.limit') + '</label><input id="c-limit" type="number" min="0" required placeholder="50000000" value="' + esc(d.limitGroupId != null && !d.limit ? '' : d.limit) + '"></div>' +
      '<div><label for="c-close">' + t('sheet.closeDay') + '</label><input id="c-close" type="number" min="1" max="31" placeholder="1–31" value="' + esc(d.closeDay == null ? '' : d.closeDay) + '"></div>' +
      '<div><label for="c-due">' + t('sheet.dueDay') + '</label><input id="c-due" type="number" min="1" max="31" placeholder="1–31" value="' + esc(d.dueDay == null ? '' : d.dueDay) + '"></div>' +
      '<div class="full"><label for="c-fee">' + t('sheet.fee') + '</label><input id="c-fee" type="number" min="0" placeholder="0" value="' + esc(d.fee) + '"></div>' +
      '</div>' + sheetActions(t(e ? 'common.saveChanges' : 'act.addCard'), e ? e.id : null) + '</form>';
    showSheet(t(e ? 'sheet.editCard' : 'sheet.newCard'), html, '#c-name', fromEl);
    fillLimitChoice(d.limitGroupId, d.limitGroupId);
  }
  // "Limit" choice in the card sheet: own limit or one of the shared limits. was: the card's group now, picked: the choice.
  function fillLimitChoice(was, picked) {
    var box = $('#c-group-box'); if (!box) return;
    box.innerHTML = state.limitGroups.length ? '<label for="c-group">' + t('col.limit') + '</label><select id="c-group" data-was="' + (groupOf(was) ? was : '') + '" aria-describedby="c-group-hint"><option value="">' + t('limit.own') + '</option>' +
      state.limitGroups.map(function (g) { return '<option value="' + g.id + '"' + (g.id === picked ? ' selected' : '') + '>' + te('limit.shared', { name: g.name }) + '</option>'; }).join('') + '</select><p class="hint" id="c-group-hint"></p>' : '';
    box.hidden = !state.limitGroups.length;
    syncLimitChoice();
  }
  function syncLimitChoice() {
    var s = $('#c-group'), g = s && s.value ? groupOf(Number(s.value)) : null, own = $('#c-limit');
    // Disabled while hidden: the value is kept, but it is neither required nor validated.
    $('#c-limit-box').hidden = own.disabled = !!g;
    if (!s) return;
    var id = Number($('#cardform [type="submit"]').dataset.editid), others = g ? groupCards(g).filter(function (c) { return c.id !== id; }).map(function (c) { return c.name; }) : [];
    $('#c-group-hint').textContent = others.length ? t('limit.sharedWith', { names: others.join(', ') }) : '';
  }

  /* ---------- shared limits ---------- */
  // The cards most likely to share a limit: the first issuer with two or more ungrouped cards, or the only two cards.
  function likelyGroup() {
    var free = state.cards.filter(function (c) { return !groupOf(c.limitGroupId); }), by = {}, hit = null;
    free.forEach(function (c) {
      var k = c.issuer.trim().toLowerCase(); if (!k) return;
      k = 'i:' + k; (by[k] = by[k] || []).push(c);
      if (!hit && by[k].length > 1) hit = by[k];
    });
    return (hit || (state.cards.length === 2 && free.length === 2 ? free : [])).map(function (c) { return c.id; });
  }
  // The issuer when all picked cards have the same one and no other group uses that name.
  function suggestedName(ids) {
    var names = ids.map(function (id) { return cardOf(id).issuer.trim(); }), n = names[0] || '';
    if (!names.every(function (x) { return x.toLowerCase() === n.toLowerCase(); })) return '';
    n = n.slice(0, 40).trim();
    return state.limitGroups.some(function (g) { return g.name.toLowerCase() === n.toLowerCase(); }) ? '' : n;
  }
  function pickedCards() { return Array.prototype.map.call(document.querySelectorAll('#g-cards input:checked'), function (x) { return Number(x.value); }); }
  function groupCardsHtml(gid, picked) {
    return state.cards.map(function (c) {
      var g = groupOf(c.limitGroupId), info = [c.issuer, c.last4 ? '•••• ' + c.last4 : ''].filter(Boolean).map(esc).join(' · ');
      return '<label class="gc-opt"><input type="checkbox" value="' + c.id + '"' + (picked.indexOf(c.id) >= 0 ? ' checked' : '') + '><span class="gc-t"><span class="gc-n">' + esc(c.name) + '</span>' +
        (info ? '<span class="muted small">' + info + '</span>' : '') + '</span>' + (g && g.id !== gid ? '<span class="gc-in">' + te('limit.nowIn', { name: g.name }) + '</span>' : '') + '</label>';
    }).join('');
  }
  function openGroupSheet(id, fromEl) {
    var g = id ? groupOf(id) : null, picked = g ? groupCards(g).map(function (c) { return c.id; }) : likelyGroup(), name = g ? g.name : suggestedName(picked);
    var err = function (x) { return '<p class="field-err" id="' + x + '-err" role="alert"></p>'; };
    var html = '<form id="groupform" novalidate' + (g ? ' data-id="' + g.id + '"' : '') + '><p class="hint gc-intro">' + t('limit.explain') + '</p><div class="fields">' +
      '<div class="full"><label for="g-name">' + t('limit.name') + '</label><input id="g-name" type="text" required maxlength="40" autocomplete="off" placeholder="' + t('sheet.issuerPh') + '" aria-describedby="g-name-err" value="' + esc(name) + '"' + (g ? '' : ' data-auto') + '>' + err('g-name') + '</div>' +
      '<div class="full"><label for="g-limit">' + t('limit.total') + '</label><input id="g-limit" type="number" min="1" step="1" inputmode="numeric" required placeholder="50000000" aria-describedby="g-limit-err" value="' + (g ? g.limit : '') + '">' + err('g-limit') + '</div>' +
      '<fieldset class="full gc" aria-describedby="g-cards-err"><legend>' + t('nav.cards') + '</legend><div id="g-cards">' + groupCardsHtml(id, picked) + '</div>' + err('g-cards') + '</fieldset>' +
      '</div>' + err('g-form') + sheetActions(t(g ? 'common.saveChanges' : 'limit.share')) + '</form>';
    showSheet(t(g ? 'limit.edit' : 'limit.share'), html, name && !g ? '#g-limit' : '#g-name', fromEl);
  }
  function groupErr(field, msg) {
    var p = $('#g-' + field + '-err'), inp = $(field === 'cards' ? '#g-cards input' : '#g-' + field);
    if (p) p.textContent = msg;
    if (inp && field !== 'cards') inp.setAttribute('aria-invalid', String(!!msg));
    if (inp && msg) inp.focus();
  }
  function saveGroup(f) {
    if (busy) return;
    var id = Number(f.dataset.id) || null, name = val('#g-name').trim(), limit = Number(val('#g-limit')), cards = pickedCards(), btn = f.querySelector('[type="submit"]'), saved = false;
    ['name', 'limit', 'cards', 'form'].forEach(function (x) { groupErr(x, ''); });
    // Last one first, so focus ends on the first field with a problem.
    if (cards.length < 2) groupErr('cards', t('limit.errCards'));
    if (!(limit > 0 && limit <= 1e13 && limit % 1 === 0)) groupErr('limit', t('limit.errLimit'));
    if (!name) groupErr('name', t('limit.errName'));
    if (f.querySelector('.field-err:not(:empty)')) return;
    busy = true; btn.disabled = true;
    api(id ? 'PUT' : 'POST', '/api/limit-groups' + (id ? '/' + id : ''), { name: name, limit: limit, cardIds: cards }).then(function (r) {
      saved = true; closeSheet(true); toast(t(id ? 'toast.limitUpdated' : 'toast.limitShared'), true);
      return reload().then(function () { var b = $('[data-act="editgroup"][data-id="' + (id || r.id) + '"]'); if (b) b.focus(); });
    }).catch(function (e) {
      if (saved || !f.isConnected) { toast(e.message); return; }
      if (e.status === 409) { groupErr('name', e.message); return; }
      groupErr('form', e.message);
      // A card or the group may be gone (deleted in another tab): refresh the choices and keep what was typed.
      if (e.status === 400 || e.status === 404) return reload(true).then(function () {
        if (id && !groupOf(id)) {
          id = null; f.removeAttribute('data-id');
          $('#sheet-title').textContent = btn.textContent = t('limit.share');
          groupErr('form', t('limit.errGone'));
        } else if (!cards.every(cardOf)) groupErr('form', t('limit.errCardGone'));
        $('#g-cards').innerHTML = groupCardsHtml(id, cards);
      }).catch(function () {});
    }).then(function () {
      busy = false; btn.disabled = false;
      if (btn.isConnected && document.activeElement === document.body) btn.focus();
    });
  }

  function openBillSheet(fromEl) {
    var html = '<form id="billform"><div class="fields">' +
      '<div class="full"><label for="b-card">' + t('col.card') + '</label><select id="b-card">' + opts(state.cards, state.cards[0].id, true) + '</select></div>' +
      '<div><label for="b-stmt">' + t('sheet.stmtDate') + '</label><input id="b-stmt" type="date" required value="' + todayISO() + '"></div>' +
      '<div><label for="b-due">' + t('sheet.dueDate') + '</label><input id="b-due" type="date" required value="' + addDays(20) + '"></div>' +
      '<div><label for="b-bal">' + t('sheet.stmtBal') + '</label><input id="b-bal" type="number" min="0" step="1" required placeholder="3500000"></div>' +
      '<div><label for="b-min">' + t('sheet.minDue') + '</label><input id="b-min" type="number" min="0" step="1" placeholder="175000"></div>' +
      '</div>' + sheetActions(t('act.addStatement')) + '</form>';
    showSheet(t('sheet.newStatement'), html, '#b-bal', fromEl);
  }

  function openPaySheet(billId, fromEl) {
    var b = state.statements.find(function (x) { return x.id === billId; });
    if (!b) return;
    var i = billInfo(b);
    var def = b.minDue > b.paid && b.minDue < i.rem ? b.minDue - b.paid : i.rem;
    var html = '<div class="paysum"><span>' + esc(cardName(b.cardId)) + '</span><span class="muted small">' + t('sheet.remaining') + '</span><b class="num" id="pay-rem">' + rp(i.rem) + '</b></div>' +
      '<form class="payform" data-bill="' + b.id + '"><div class="fields">' +
      '<div><label for="p-amt">' + t('sheet.amountPaid') + '</label><input id="p-amt" type="number" min="1" step="1" required value="' + def + '"></div>' +
      '<div><label for="p-date">' + t('sheet.payDate') + '</label><input id="p-date" type="date" required value="' + todayISO() + '"></div>' +
      '</div><p class="hint mt">' + t('sheet.payHint') + '</p>' +
      sheetActions(t('sheet.savePayment')) + '</form>';
    showSheet(t('act.recordPayment'), html, '#p-amt', fromEl);
  }

  /* ---------- installment sheets ---------- */
  // e: the plan to edit, found: a plan recorded by hand (see foundPlans) whose transactions get linked.
  function openInstSheet(e, found, fromEl) {
    var cat = catNames().filter(function (c) { return c.toLowerCase() === 'installment'; })[0] || 'Installment';
    var d = e || found || { name: '', cardId: state.cards[0].id, amount: '', tenor: '', billed: 0, nextDate: addMonths(todayISO(), 1), cat: cat, holdsLimit: true };
    var num = function (id, label, min, max, v, ph) { return '<div><label for="' + id + '">' + t(label) + '</label><input id="' + id + '" type="number" min="' + min + '" max="' + max + '" step="1" inputmode="numeric" required placeholder="' + ph + '" value="' + esc(v) + '"></div>'; };
    var cats = catNames(d.cat); if (cats.indexOf(cat) < 0) cats.push(cat);
    var html = '<form id="instform" data-billed="' + d.billed + '"' + (e ? ' data-id="' + e.id + '"' : '') + (found ? ' data-links="' + found.links.join(',') + '"' : '') + '><p class="hint gc-intro">' +
      (e ? t('inst.editHint', { k: e.billed, n: e.tenor }) : found ? t('inst.linkHint', { count: found.links.length }) : t('inst.noDouble')) + '</p><div class="fields">' +
      '<div class="full"><label for="i-name">' + t('limit.name') + '</label><input id="i-name" type="text" required maxlength="190" autocomplete="off" placeholder="' + t('inst.namePh') + '" value="' + esc(d.name) + '"></div>' +
      '<div class="full"><label for="i-card">' + t('col.card') + '</label><select id="i-card"' + (found ? ' disabled' : '') + '>' + opts(state.cards, d.cardId, true) + '</select></div>' +
      num('i-amt', 'inst.monthlyRp', 1, 1e13, d.amount, '625000') + num('i-tenor', 'inst.tenor', Math.max(2, e ? e.billed : 2), MAX_TENOR, d.tenor, '12') +
      (e ? '' : num('i-billed', 'inst.billed', found ? found.k : 0, MAX_TENOR - 1, d.billed, '0')) +
      '<div' + (e ? ' class="full"' : '') + '><label for="i-next">' + t('inst.nextDate') + '</label><input id="i-next" type="date" min="2000-01-01" required value="' + esc(d.nextDate) + '"></div>' +
      '<div class="full"><label for="i-cat">' + t('col.cat') + '</label><select id="i-cat">' + opts(cats, d.cat) + '</select></div>' +
      '<div class="full switchrow"><div><span class="sw-l" id="i-hold-l">' + t('inst.holds') + '</span><p class="hint" id="i-hold-d">' + t('inst.holdsHint') + '</p></div><button class="switch" type="button" role="switch" id="i-hold" data-act="insthold" aria-checked="' + d.holdsLimit + '" aria-labelledby="i-hold-l" aria-describedby="i-hold-d"><span class="knob"></span></button></div>' +
      '</div><div class="inst-preview" id="i-preview" aria-live="polite"></div>' + sheetActions(t(e ? 'common.saveChanges' : found ? 'inst.track' : 'inst.add')) + '</form>';
    showSheet(t(e ? 'inst.edit' : found ? 'inst.trackTitle' : 'inst.new'), html, '#i-name', fromEl);
    syncInstPreview();
  }
  function instFormBilled() { var f = $('#i-billed'); return f ? numv('#i-billed') : Number($('#instform').dataset.billed); }
  function syncInstPreview() {
    var box = $('#i-preview'); if (!box) return;
    var amount = numv('#i-amt'), tenor = numv('#i-tenor'), billed = instFormBilled(), left = tenor - billed, next = val('#i-next'), e = instOf(Number($('#instform').dataset.id));
    if (!(amount > 0 && tenor >= 2 && tenor <= MAX_TENOR && tenor % 1 === 0 && billed >= 0 && billed % 1 === 0 && left >= 0 && next >= '2000')) { box.innerHTML = '<p class="hint">' + t('inst.previewHint') + '</p>'; return; }
    var day = e && e.nextDate === next ? e.billDay : Number(next.slice(8)), due = 0;
    while (due < left && addMonths(next, due, day) <= todayISO()) due++;
    box.innerHTML = factsHtml([[t('inst.monthsLeft'), left], [t('inst.held'), rp($('#i-hold').getAttribute('aria-checked') === 'true' ? amount * left : 0)], [t('inst.lastMonth'), left ? dpart(addMonths(next, left - 1, day), { month: 'long', year: 'numeric' }) : '—']]) +
      (due ? '<p class="hint">' + t('inst.dueNow', { count: due }) + '</p>' : '');
  }
  function saveInst(f) {
    var id = Number(f.dataset.id) || null, tenor = numv('#i-tenor'), billed = instFormBilled();
    if (!id && billed >= tenor) { toast(t('inst.errBilled')); $('#i-billed').focus(); return; }
    var body = { name: val('#i-name'), cardId: Number(val('#i-card')), amount: numv('#i-amt'), tenor: tenor, billed: billed, nextDate: val('#i-next'), cat: val('#i-cat'), holdsLimit: $('#i-hold').getAttribute('aria-checked') === 'true' };
    if (f.dataset.links) body.transactionIds = f.dataset.links.split(',').map(Number);
    act(function () { return instSaved(api(id ? 'PUT' : 'POST', '/api/installments' + (id ? '/' + id : ''), body)); }, t(id ? 'inst.updated' : 'inst.added'));
  }
  // The plan was removed, paid off or billed elsewhere: what the sheet shows is out of date, so close it and show the current plans.
  function instSaved(req) {
    return req.catch(function (e) {
      if (e.status !== 404 && e.status !== 409) throw e;
      closeSheet(true);
      return reload().catch(function () {}).then(function () { throw e; });
    }).then(function () { closeSheet(); return reload(); });
  }
  function openPayoffSheet(x, fromEl) {
    var html = '<div class="paysum"><span>' + esc(x.name) + '</span><span class="muted small">' + t('inst.notBilled', { count: x.tenor - x.billed }) + '</span><b class="num" id="po-rem">' + rp(instLeft(x)) + '</b></div>' +
      '<form id="payoffform" data-id="' + x.id + '" data-billed="' + x.billed + '"><div class="fields">' +
      '<div><label for="po-amt">' + t('inst.payoffAmount') + '</label><input id="po-amt" type="number" min="0" max="10000000000000" step="1" inputmode="numeric" required value="' + instLeft(x) + '"></div>' +
      '<div><label for="po-date">' + t('col.date') + '</label><input id="po-date" type="date" required value="' + todayISO() + '"></div>' +
      '</div><p class="hint mt">' + t('inst.payoffHint') + '</p>' + sheetActions(t('inst.payoff')) + '</form>';
    showSheet(t('inst.payoffTitle'), html, '#po-amt', fromEl);
  }

  /* ---------- Render & routing ---------- */
  function greeting() {
    var hr = new Date().getHours();
    // Indonesian splits the afternoon into siang (until 15:00) and sore.
    if (I18N.lang === 'id') return t(hr < 5 ? 'greet.evening' : hr < 11 ? 'greet.morning' : hr < 15 ? 'greet.midday' : hr < 18 ? 'greet.afternoon' : 'greet.evening');
    return t(hr < 5 ? 'greet.evening' : hr < 12 ? 'greet.morning' : hr < 18 ? 'greet.afternoon' : 'greet.evening');
  }
  function pageHead() {
    var tt = totals(), sub = '', action = '';
    if (tab === 'dashboard') {
      sub = greeting() + ' · ' + new Date().toLocaleDateString(I18N.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      if (state.cards.length) action = '<button class="btn ghost" type="button" data-act="newbill">' + t('act.addStatement') + '</button><button class="btn primary" type="button" data-act="newtx">' + icon('plus') + t('act.addTransaction') + '</button>';
    }
    else if (tab === 'transactions') { sub = t('count.transactions', { count: state.transactions.length }); if (state.cards.length) action = '<button class="btn primary" type="button" data-act="newtx">' + icon('plus') + '<span class="btn-l">' + t('act.addTransaction') + '</span></button>'; }
    else if (tab === 'cards') { sub = t('count.cards', { count: state.cards.length }) + ' · ' + t('head.totalLimit', { amount: rp(tt.limit) }); action = (state.cards.length > 1 ? '<button class="btn ghost" type="button" data-act="newgroup">' + icon('link') + t('limit.share') + '</button>' : '') + '<button class="btn primary" type="button" data-act="newcard">' + icon('plus') + t('act.addCard') + '</button>'; }
    else if (tab === 'installments') { sub = t('count.installments', { count: state.installments.filter(instActive).length }) + ' · ' + t('head.held', { amount: rp(tt.held) }); if (state.cards.length) action = '<button class="btn primary" type="button" data-act="newinst">' + icon('plus') + '<span class="btn-l">' + t('inst.add') + '</span></button>'; }
    else if (tab === 'billing') { sub = t('count.statements', { count: state.statements.length }) + ' · ' + t('head.stillOwed', { amount: rp(tt.owed) }); if (state.cards.length) action = '<button class="btn primary" type="button" data-act="newbill">' + icon('plus') + '<span class="btn-l">' + t('act.addStatement') + '</span></button>'; }
    else sub = t('head.settingsSub');
    // One action: on phones it becomes a round button next to the title (app.css).
    return '<header class="pagehead' + (tab === 'transactions' || tab === 'installments' || tab === 'billing' ? ' solo' : '') + '"><div><p class="sub">' + sub + '</p><h1>' + t('nav.' + tab) + '</h1></div>' + (action ? '<div class="head-actions">' + action + '</div>' : '') + '</header>';
  }
  function render() {
    var root = $('#app');
    function focusFirst(sel) { var f = $(sel); if (f) f.focus(); }
    if (!state) { root.innerHTML = vLogin(); focusFirst('#a-cur, #a-pin'); return; }
    if (state.user.needsPin) { root.innerHTML = vSetPin(); focusFirst('#pin-cur'); return; }
    root.innerHTML = shellHtml();
    if (tab === 'transactions' && !phoneMq.matches) { var cb = $('#selpage'); if (cb) cb.indeterminate = txPart().some; }
  }
  // Re-render the page but keep the open sheet (its DOM, typing and focus) and the way back to the button that opened it.
  function renderBehindSheet() {
    var layer = $('#layer'), f = document.activeElement, from = opener && opener.dataset;
    render();
    if (!layer || !layer.firstChild || !$('#layer')) return;
    Array.prototype.forEach.call(layer.querySelectorAll('.scrim, .sheet'), function (x) { x.style.animation = 'none'; });
    $('#layer').replaceWith(layer);
    if (layer.contains(f)) f.focus();
    if (from && from.act) opener = $('.content [data-act="' + from.act + '"]' + (from.id ? '[data-id="' + from.id + '"]' : ''));
  }
  function shellHtml() {
    var openCount = state.statements.filter(function (b) { return billInfo(b).rem > 0; }).length;
    var navItems = [['dashboard', null], ['transactions', state.transactions.length], ['cards', state.cards.length], ['installments', state.installments.filter(instActive).length || null], ['billing', openCount || null], ['settings', null]];
    var link = function (x) { return '<a href="#' + x[0] + '"' + (x[0] === tab ? ' aria-current="page"' : '') + '>' + icon(x[0]) + '<span class="nl">' + t('nav.' + x[0]) + '</span>' + (x[1] != null ? '<span class="n">' + x[1] + '</span>' : '') + '</a>'; };
    var body = tab === 'dashboard' ? vDashboard() : tab === 'transactions' ? vTransactions() : tab === 'cards' ? vCards() : tab === 'installments' ? vInstallments() : tab === 'billing' ? vBilling() : vSettings();
    return '<div class="shell">' +
      '<aside class="side"><a class="brand-link" href="#dashboard" aria-label="' + t('nav.homeAria') + '">' + brand() + '</a>' +
      '<nav class="navlist" aria-label="' + t('nav.sections') + '">' + navItems.map(link).join('') + '</nav>' +
      '<div class="tools">' + hubLink() + themeBtn('compact') + langBtn() + privacyBtn() + '<button class="iconbtn compact" type="button" data-act="logout" aria-label="' + t('lock.aria') + '" title="' + t('lock.title') + '">' + icon('lock') + '</button></div></aside>' +
      '<div class="content">' + pageHead() + '<main class="view">' + body + '</main></div>' +
      '<nav class="bottom" aria-label="' + t('nav.sections') + '">' + navItems.map(link).join('') + '</nav>' +
      '<div id="layer"></div></div>';
  }

  function route() {
    tab = parseTab();
    confirmDel = null; pendingImport = null;
    if (picking) { picking = false; sel.clear(); }
    closeSheet(true);
    render();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);
  // Language switched here or in another tab/app: re-render the current screen in place.
  I18N.onChange(function () {
    var wasLang = document.activeElement && document.activeElement.hasAttribute && document.activeElement.hasAttribute('data-lang-toggle');
    closeSheet(true); render();
    if (wasLang) { var b = $('[data-lang-toggle]'); if (b) b.focus(); }
  });

  /* ---------- Events ---------- */
  var val = function (id) { return $(id).value; };
  var numv = function (id) { return Number($(id).value) || 0; };

  document.addEventListener('submit', function (ev) {
    var f = ev.target; ev.preventDefault();
    if (f.id === 'authform') {
      if (authStatus === 'pin') {
        act(function () { return api('POST', '/api/auth/login', { pin: val('#a-pin') }).then(reload); }).then(function () { var p = $('#a-pin'); if (p && !state) { p.value = ''; p.focus(); } });
      } else {
        if (val('#a-pin') !== val('#a-pin2')) { toast(t('auth.pinMismatch')); return; }
        var sb = { pin: val('#a-pin') }; if (authStatus === 'migrate') sb.current = val('#a-cur');
        act(function () { return api('POST', '/api/auth/setup', sb).then(function () { authStatus = 'pin'; return reload(); }); }, t('auth.pinSaved'));
      }
    } else if (f.id === 'txform') {
      var body = {
        date: val('#tx-date'), cardId: Number(val('#tx-card')), desc: val('#tx-desc'), cat: val('#tx-cat'), type: val('#tx-type'), amount: numv('#tx-amt'),
        labels: Array.prototype.map.call(document.querySelectorAll('#tx-labels [aria-pressed="true"]'), function (b) { return Number(b.dataset.id); })
      };
      var btn = f.querySelector('[type="submit"]'), id = btn && btn.dataset.editid ? Number(btn.dataset.editid) : null;
      act(function () { return api(id ? 'PUT' : 'POST', '/api/transactions' + (id ? '/' + id : ''), body).then(function (r) { closeSheet(); return reload().then(function () { revealTx(id || (r && r.id)); }); }); }, t(id ? 'toast.txUpdated' : 'toast.txAdded'));
    } else if (f.id === 'cardform') {
      var cb = { name: val('#c-name'), issuer: val('#c-issuer'), last4: val('#c-last4'), limit: numv('#c-limit'), closeDay: val('#c-close'), dueDay: val('#c-due'), fee: numv('#c-fee') };
      var cbtn = f.querySelector('[type="submit"]'), cid = cbtn && cbtn.dataset.editid ? Number(cbtn.dataset.editid) : null;
      var gs = $('#c-group'), now = cid && cardOf(cid);
      if (gs && gs.value) cb.limit = now ? now.limit : 0; // the own-limit input is hidden: keep the stored value
      // Sent only when changed, so a group set in another tab meanwhile is kept.
      if (gs && gs.value !== gs.dataset.was) cb.limitGroupId = gs.value ? Number(gs.value) : null;
      act(function () {
        return api(cid ? 'PUT' : 'POST', '/api/cards' + (cid ? '/' + cid : ''), cb).catch(function (e) {
          if (e.status !== 400 && e.status !== 404) throw e;
          // The chosen shared limit may be gone: refresh the choices and keep what was typed.
          return reload(true).then(function () {
            var c = cid && cardOf(cid); if (f.isConnected) fillLimitChoice(c ? c.limitGroupId : null, gs && gs.value ? Number(gs.value) : null);
          }).catch(function () {}).then(function () { throw e; });
        }).then(function () { closeSheet(); return reload(); });
      }, t(cid ? 'toast.cardUpdated' : 'toast.cardAdded'));
    } else if (f.id === 'groupform') {
      saveGroup(f);
    } else if (f.id === 'billform') {
      var bb = { cardId: Number(val('#b-card')), stmtDate: val('#b-stmt'), dueDate: val('#b-due'), stmtBal: numv('#b-bal'), minDue: numv('#b-min') };
      if (bb.dueDate < bb.stmtDate) { toast(t('sheet.dueBeforeStmt')); return; }
      act(function () { return api('POST', '/api/statements', bb).then(function () { closeSheet(); return reload(); }); }, t('toast.stmtAdded'));
    } else if (f.classList.contains('payform')) {
      var sid = f.dataset.bill, pb = { amount: numv('#p-amt'), date: val('#p-date') };
      act(function () { return api('POST', '/api/statements/' + sid + '/pay', pb).then(function () { closeSheet(); return reload(); }); }, t('toast.paymentRecorded'));
    } else if (f.id === 'instform') {
      saveInst(f);
    } else if (f.id === 'payoffform') {
      var pob = { amount: numv('#po-amt'), date: val('#po-date'), billed: Number(f.dataset.billed) };
      act(function () { return instSaved(api('POST', '/api/installments/' + f.dataset.id + '/payoff', pob)); }, t('inst.settled'));
    } else if (f.id === 'catform') {
      act(function () { return api('POST', '/api/categories', { name: val('#cat-name') }).then(reload); }, t('toast.categoryAdded'));
    } else if (f.id === 'lblform') {
      var chosen = f.querySelector('input[name=lblcolor]:checked');
      act(function () { return api('POST', '/api/labels', { name: val('#lbl-name'), color: chosen ? chosen.value : LABEL_COLORS[0][0] }).then(reload); }, t('toast.labelAdded'));
    } else if (f.id === 'pinform' && f.querySelector('.set-error')) {
      // Settings: validation and server errors stay inline in the form.
      var se = f.querySelector('.set-error'), pc = $('#pin-cur'), pn = $('#pin-new'), pn2 = $('#pin-new2'), pbtn = f.querySelector('[type="submit"]');
      se.textContent = '';
      if (!pc.value) { se.textContent = t('set.enterCurrent'); pc.focus(); return; }
      if (!/^\d{6}$/.test(pn.value)) { se.textContent = t('set.invalidNew'); pn.focus(); return; }
      if (pn.value !== pn2.value) { se.textContent = t('auth.newPinMismatch'); pn2.focus(); return; }
      if (busy) return;
      busy = true; pbtn.disabled = true;
      api('POST', '/api/auth/pin', { current: pc.value, next: pn.value })
        .then(function () { f.reset(); toast(t('auth.pinChanged'), true); }, function (e) { se.textContent = e.message; })
        .then(function () { busy = false; pbtn.disabled = false; });
    } else if (f.id === 'pinform') {
      if (val('#pin-new') !== val('#pin-new2')) { toast(t('auth.newPinMismatch')); return; }
      var first = state.user.needsPin;
      act(function () { return api('POST', '/api/auth/pin', { current: val('#pin-cur'), next: val('#pin-new') }).then(function () { f.reset(); if (first) return reload(); }); }, t(first ? 'auth.pinSaved' : 'auth.pinChanged'));
    }
  });

  document.addEventListener('input', function (ev) { if (ev.target.id === 'f-q') { filt.q = ev.target.value; pg.tx.page = 1; applyPage('tx'); } });
  document.addEventListener('input', function (ev) {
    var i = ev.target;
    if (i.id === 'g-name') i.removeAttribute('data-auto'); // typed by the user: stop suggesting
    if ((i.id === 'g-name' || i.id === 'g-limit') && i.hasAttribute('aria-invalid')) { i.removeAttribute('aria-invalid'); $('#' + i.id + '-err').textContent = ''; }
  });
  document.addEventListener('input', function (ev) { if (ev.target.closest('#instform')) syncInstPreview(); });
  // Unlock as soon as six digits are typed, matching the companion app.
  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (t.id === 'a-pin' && authStatus === 'pin' && !busy && /^\d{6}$/.test(t.value) && t.form) t.form.requestSubmit();
  });
  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (t.id === 'restore-file') pickBackup(t.files && t.files[0]);
    else if (t.id === 'c-group') syncLimitChoice();
    else if (t.closest('#g-cards')) {
      var ids = pickedCards(), gn = $('#g-name');
      if (ids.length > 1) groupErr('cards', '');
      if (gn.hasAttribute('data-auto')) gn.value = ids.length ? suggestedName(ids) : '';
    }
    else if (t.id === 'f-card') { filt.card = t.value; pg.tx.page = 1; applyPage('tx'); }
    else if (t.id === 'bill-sort') setSort('bill', t.value);
    else if (t.id === 'f-pay') { filt.pay = t.value; pg.tx.page = 1; applyPage('tx'); }
    else if (t.dataset && t.dataset.flbl) {
      var fv = t.dataset.flbl === 'none' ? 'none' : Number(t.dataset.flbl);
      filt.labels = filt.labels.filter(function (x) { return x !== fv; }); if (t.checked) filt.labels.push(fv);
      lfSync();
    }
    else if (t.dataset && t.dataset.sel) {
      var rid = Number(t.dataset.sel); if (t.checked) sel.add(rid); else sel.delete(rid);
      var tr = t.closest('tr, .txr'); if (tr) tr.classList.toggle('selected', t.checked);
      $('#txsel').innerHTML = phoneMq.matches ? txPickBar() : selHtml();
      var pc = $('#selpage'); if (pc) { var allOn = txView.pageIds.every(function (x) { return sel.has(x); }); pc.checked = allOn; pc.indeterminate = !allOn && txView.pageIds.some(function (x) { return sel.has(x); }); }
    }
    else if (t.id === 'selpage') {
      txView.pageIds.forEach(function (x) { if (t.checked) sel.add(x); else sel.delete(x); });
      applyTx(); var pc2 = $('#selpage'); if (pc2) pc2.focus();
    }
    else if (t.dataset && t.dataset.bulk) {
      var lid = Number(t.value), mode = t.dataset.bulk; t.value = '';
      if (!lid || !sel.size) return;
      var payload = { ids: Array.from(sel) }; payload[mode] = [lid];
      act(function () {
        return api('POST', '/api/transactions/labels', payload).then(function (r) {
          return reload().then(function () {
            var msg = I18N.t(mode === 'add' ? 'tx.labelAdded' : 'tx.labelRemoved', { count: r.updated });
            if (r.skipped) msg += I18N.t('tx.skipped', { count: r.skipped, max: MAX_TX_LABELS });
            toast(msg, !r.skipped);
          });
        });
      });
    }
    else if (t.dataset && t.dataset.pgsize) { var k = t.dataset.pgsize; pg[k].size = Number(t.value) || 25; pg[k].page = 1; saveSize(k, pg[k].size); applyPage(k); }
  });

  function twoStep(key, fn, okMsg) {
    if (confirmDel === key) { confirmDel = null; act(fn, okMsg); } else { confirmDel = key; render(); }
  }
  document.addEventListener('click', function (ev) {
    var lfPop = $('#lf-pop');
    if (lfPop && !lfPop.hidden && !ev.target.closest('#lf')) lfOpen(false);
    var el = ev.target.closest('[data-act]'); if (!el) return;
    var a = el.dataset.act, id = Number(el.dataset.id);
    if (a === 'lftoggle') { lfOpen($('#lf-pop').hidden); return; }
    if (a === 'lfdone') { lfOpen(false, true); return; }
    if (a === 'lfclear') { filt.labels = []; filt.match = 'any'; lfSync(); return; }
    if (a === 'lfmatch') { filt.match = el.dataset.m; lfSync(); return; }
    if (['deltx', 'delcard', 'delbill', 'dellbl', 'reset', 'resetgo', 'privacy', 'delgroup', 'delinst'].indexOf(a) < 0 && confirmDel) { var wasDel = confirmDel; confirmDel = null; }
    if (a === 'closesheet') closeSheet();
    else if (a === 'theme') { SuiteTheme.cycle(); var tb = $('[data-act="theme"]'); if (tb) tb.focus(); }
    else if (a === 'privacy') SuitePrivacy.toggle();
    else if (a === 'settheme') SuiteTheme.set(el.dataset.v);
    else if (a === 'setlang') { var lv = el.dataset.v; I18N.set(lv); var lb = $('[data-act="setlang"][data-v="' + lv + '"]'); if (lb) lb.focus(); }
    else if (a === 'newtx') openTxSheet(null, el);
    else if (a === 'edittx') openTxSheet(id, el);
    else if (a === 'newcard') openCardSheet(null, el);
    else if (a === 'editcard') openCardSheet(id, el);
    else if (a === 'newbill') openBillSheet(el);
    else if (a === 'payopen') openPaySheet(id, el);
    else if (a === 'pgprev' || a === 'pgnext' || a === 'pgfirst' || a === 'pgend') {
      var k = el.dataset.k, p = pg[k];
      p.page = a === 'pgfirst' ? 1 : a === 'pgend' ? 1e9 : p.page + (a === 'pgnext' ? 1 : -1);
      applyPage(k);
      var tbl = phoneMq.matches ? $('.pagehead') : $(k === 'tx' ? '#txbody' : '#billbody').closest('.scroll'); if (tbl) tbl.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    else if (a === 'sort') {
      var sk = el.dataset.k, col = el.dataset.col, st = sortSt[sk];
      if (st.key === col) st.dir = st.dir === 'asc' ? 'desc' : 'asc'; else { st.key = col; st.dir = DESC_FIRST[col] ? 'desc' : 'asc'; }
      pg[sk].page = 1; applyPage(sk);
      var sb = $('#' + sk + 'head [data-col="' + col + '"]'); if (sb) sb.focus();
    }
    else if (a === 'txopen') openTxDetail(id, el);
    else if (a === 'txedit') openTxSheet(id, opener);
    else if (a === 'txdel' || a === 'txdelno') { $('#txd-acts').innerHTML = txDetailActs(id, a === 'txdel'); $('#txd-acts .btn').focus(); }
    else if (a === 'txdelgo') act(function () { return api('DELETE', '/api/transactions/' + id).then(function () { closeSheet(true); return reload(); }); }, t('toast.txDeleted'));
    else if (a === 'pickon') setPicking(true);
    else if (a === 'pickoff') setPicking(false);
    else if (a === 'filters') openFilterSheet(el);
    else if (a === 'fcard') { filt.card = el.dataset.v; pg.tx.page = 1; applyPage('tx'); }
    else if (a === 'fsort') setSort('tx', el.dataset.v);
    else if (a === 'flbl') {
      var lv2 = el.dataset.v === 'none' ? 'none' : Number(el.dataset.v), at = filt.labels.indexOf(lv2);
      if (at >= 0) filt.labels.splice(at, 1); else filt.labels.push(lv2);
      pg.tx.page = 1; applyPage('tx');
    }
    else if (a === 'freset') { filt = freshFilt(); var fq = $('#f-q'); if (fq) fq.value = ''; setSort('tx', 'date:desc'); }
    else if (a === 'togglelbl') { el.setAttribute('aria-pressed', el.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'); syncPick(); }
    else if (a === 'selmatch') { txView.matchIds.forEach(function (x) { sel.add(x); }); applyTx(); }
    else if (a === 'selclear') { sel.clear(); applyTx(); }
    else if (a === 'exportpdf') exportPdf();
    else if (a === 'exportcsv') act(function () { return download('GET', '/api/export.csv?lang=' + I18N.lang, undefined, 'transaksi-kartu-kredit.csv'); });
    else if (a === 'backup') downloadBackup();
    else if (a === 'restore') { var rf = $('#restore-file'); rf.value = ''; rf.click(); }
    else if (a === 'importgo') runImport();
    else if (a === 'importcancel') cancelImport();
    else if (a === 'dellbl') twoStep('lbl' + id, function () { return api('DELETE', '/api/labels/' + id).then(reload); }, t('toast.labelDeleted'));
    else if (a === 'cancelconfirm') {
      render();
      var gb = wasDel && wasDel.indexOf('grp') === 0 && $('[data-act="delgroup"][data-id="' + wasDel.slice(3) + '"]'); if (gb) gb.focus();
    }
    else if (a === 'newinst') openInstSheet(null, null, el);
    else if (a === 'editinst') openInstSheet(instOf(id), null, el);
    else if (a === 'payoff') openPayoffSheet(instOf(id), el);
    else if (a === 'instmonths') openInstMonths(instOf(id), el);
    else if (a === 'insthold') { el.setAttribute('aria-checked', String(el.getAttribute('aria-checked') !== 'true')); syncInstPreview(); }
    else if (a === 'foundtrack') openInstSheet(null, foundPlans().find(function (p) { return p.id === id; }), el);
    else if (a === 'foundhide') { setHiddenFound(hiddenFound().concat(foundPlans().filter(function (p) { return p.id === id; }).map(function (p) { return p.key; }))); render(); }
    else if (a === 'foundshow') { setHiddenFound([]); render(); }
    else if (a === 'delinst') twoStep('ins' + id, function () { return api('DELETE', '/api/installments/' + id).then(reload); }, t('inst.deleted'));
    else if (a === 'newgroup') openGroupSheet(null, el);
    else if (a === 'editgroup') openGroupSheet(id, el);
    else if (a === 'delgroup') {
      twoStep('grp' + id, function () {
        // Already gone (removed in another tab) is fine: the result is the same.
        return api('DELETE', '/api/limit-groups/' + id).catch(function (e) { if (e.status !== 404) throw e; }).then(reload)
          .then(function () { var nb = $('[data-act="newgroup"]'); if (nb) nb.focus(); });
      }, t('toast.limitStopped'));
      var db = $('.groups .btn.danger[data-id="' + id + '"]'); if (confirmDel && db) db.focus();
    }
    else if (a === 'logout') { act(function () { return api('POST', '/api/auth/logout').then(function () { authStatus = 'pin'; signedOut(); }); }); }
    else if (a === 'demo') act(function () { return api('POST', '/api/demo').then(reload); }, t('toast.sampleLoaded'));
    else if (a === 'deltx') twoStep('tx' + id, function () { return api('DELETE', '/api/transactions/' + id).then(reload); }, t('toast.txDeleted'));
    else if (a === 'delcard') twoStep('card' + id, function () { return api('DELETE', '/api/cards/' + id).then(reload); }, t('toast.cardDeleted'));
    else if (a === 'delbill') twoStep('bill' + id, function () { return api('DELETE', '/api/statements/' + id).then(reload); }, t('toast.stmtDeleted'));
    else if (a === 'delcat') act(function () { return api('DELETE', '/api/categories/' + id).then(reload); }, t('toast.categoryRemoved'));
    else if (a === 'reset') { confirmDel = 'reset'; render(); var rc = $('#reset-confirm'); if (rc) rc.focus(); }
    else if (a === 'resetgo') {
      el.disabled = true;
      act(function () { return api('POST', '/api/reset').then(function () { confirmDel = null; return reload(); }); }, t('toast.allDeleted'))
        .then(function () { var rb = $('#reset-confirm'); if (rb) rb.disabled = false; });
    }
    else if (a === 'resetcancel') { render(); var rt = $('[data-act="reset"]'); if (rt) rt.focus(); }
  });

  document.addEventListener('keydown', function (e) {
    var pop = $('#lf-pop');
    if (e.key === 'Escape' && pop && !pop.hidden) { e.stopPropagation(); lfOpen(false, true); }
    // Escape in a Settings confirm strip cancels it and returns focus to the trigger.
    else if (e.key === 'Escape' && confirmDel === 'reset' && e.target.closest && e.target.closest('.set-confirm')) {
      e.preventDefault(); confirmDel = null; render(); var rt = $('[data-act="reset"]'); if (rt) rt.focus();
    }
    else if (e.key === 'Escape' && pendingImport && !busy && e.target.closest && e.target.closest('#set-data .set-confirm')) { e.preventDefault(); cancelImport(); }
  });

  fetch(apiUrl('/api/config')).then(function (r) { return r.json(); }).then(function (c) { authStatus = c.auth || 'pin'; hubUrl = c.hubUrl || ''; }).catch(function () {})
    .then(function () { return api('GET', '/api/data'); })
    .then(function (d) { state = d; route(); })
    .catch(function () { if (!state) render(); });
})();
