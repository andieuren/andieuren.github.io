(() => {
  const THEME_KEY = 'zg_theme_v1';
  const LS_KEY = 'income_log_v1';
  const LS_STAFF = 'income_log_staff_v1';
  const LS_PRESETS = 'zg_staff_presets_v1';
  const LS_APP = 'zg_app_v2';

  const nf = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
  const df = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
  const dfLong = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
  const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });

  /** @type {{id:string, date:string, amount:number}[]} */
  let entries = [];
  /** @type {{id:string, name:string, hours:number}[]} */
  let staff = [];
  /** @type {string[]} */
  let presets = [];

  let amountRaw = '';
  let editAmountRaw = '';
  let editingId = null;
  let editingStaffId = null;
  let undoState = null;
  let undoTimer = 0;
  let deferredInstall = null;
  let syncEnabled = false;
  let syncTimer = 0;
  let savedAt = null;
  let applyingRemote = false;

  const $ = (id) => document.getElementById(id);

  function uid() {
    return crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random());
  }

  function todayISO(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const t = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return t.toISOString().slice(0, 10);
  }

  function parseAmount(value) {
    if (value == null) return NaN;
    let s = String(value).trim().replace(/\s/g, '').replace('€', '');
    if (!s) return NaN;
    if (s.includes(',') && s.includes('.')) {
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (s.includes(',')) {
      s = s.replace(',', '.');
    }
    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? n : NaN;
  }

  function parseHours(value) {
    if (value == null) return NaN;
    const s = String(value).trim().replace(',', '.');
    if (!s) return NaN;
    const hm = s.match(/^(\d{1,3}):([0-5]?\d)$/);
    if (hm) return parseInt(hm[1], 10) + parseInt(hm[2], 10) / 60;
    if (/^\d{1,3}$/.test(s)) return parseInt(s, 10);
    if (/^\d{1,3}\.\d{1,2}$/.test(s)) return Number.parseFloat(s);
    return NaN;
  }

  function formatHM(dec) {
    const n = Number(dec) || 0;
    const minutes = Math.round(n * 60);
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h}:${String(m).padStart(2, '0')}`;
  }

  function roundMoney(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function computeShares(list = staff, income = entries) {
    const total = income.reduce((a, b) => a + (Number(b.amount) || 0), 0);
    const totalH = list.reduce((a, b) => a + (Number(b.hours) || 0), 0);
    if (totalH <= 0) return { total, totalH, rows: [] };
    const cents = Math.round(total * 100);
    const raw = list.map((s) => ({
      id: s.id,
      name: s.name,
      hours: Number(s.hours) || 0,
      share: ((Number(s.hours) || 0) / totalH) * cents,
    }));
    const floors = raw.map((r) => ({ ...r, c: Math.floor(r.share) }));
    const sumFloor = floors.reduce((a, b) => a + b.c, 0);
    let remainder = cents - sumFloor;
    const order = raw
      .map((r, i) => ({ i, frac: r.share - Math.floor(r.share) }))
      .sort((a, b) => b.frac - a.frac || a.i - b.i);
    const extra = new Array(floors.length).fill(0);
    for (let k = 0; k < remainder; k++) extra[order[k % order.length].i]++;
    const rows = floors.map((f, i) => ({
      id: f.id,
      name: f.name,
      hours: f.hours,
      amount: (f.c + extra[i]) / 100,
    }));
    return { total, totalH, rows };
  }

  function startOfISOWeek(date = new Date()) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - day);
    return d;
  }

  function isoFromDate(d) {
    const t = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return t.toISOString().slice(0, 10);
  }

  function inCurrentWeek(iso) {
    const start = isoFromDate(startOfISOWeek());
    const endDate = startOfISOWeek();
    endDate.setDate(endDate.getDate() + 6);
    const end = isoFromDate(endDate);
    return iso >= start && iso <= end;
  }

  function inCurrentMonth(iso) {
    return iso.slice(0, 7) === todayISO().slice(0, 7);
  }

  function sumWhere(pred) {
    return entries.reduce((a, e) => a + (pred(e) ? e.amount : 0), 0);
  }

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function validateEntries(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const e of arr) {
      if (!e) continue;
      const date = typeof e.date === 'string' ? e.date.slice(0, 10) : null;
      const amount = typeof e.amount === 'number' && Number.isFinite(e.amount) ? e.amount : parseAmount(e.amount);
      if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(amount) && amount >= 0) {
        out.push({ id: e.id || uid(), date, amount: roundMoney(amount) });
      }
    }
    return out;
  }

  function validateStaff(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const s of arr) {
      if (!s) continue;
      const name = typeof s.name === 'string' ? s.name.trim() : '';
      const hours = typeof s.hours === 'number' && Number.isFinite(s.hours) ? s.hours : parseHours(s.hours);
      if (name && Number.isFinite(hours) && hours >= 0) {
        out.push({ id: s.id || uid(), name, hours });
      }
    }
    return out;
  }

  function rememberPreset(name) {
    const clean = name.trim();
    if (!clean) return;
    presets = [clean, ...presets.filter((n) => n.toLowerCase() !== clean.toLowerCase())].slice(0, 12);
  }

  function currentPayload() {
    return {
      version: 2,
      savedAt: savedAt || new Date().toISOString(),
      entries,
      staff,
      presets,
    };
  }

  function persist(options = {}) {
    if (!applyingRemote && !options.keepTime) savedAt = new Date().toISOString();
    if (!savedAt) savedAt = new Date().toISOString();
    const payload = currentPayload();
    localStorage.setItem(LS_APP, JSON.stringify(payload));
    localStorage.setItem(LS_KEY, JSON.stringify(entries));
    localStorage.setItem(LS_STAFF, JSON.stringify(staff));
    localStorage.setItem(LS_PRESETS, JSON.stringify(presets));
    if (syncEnabled && !applyingRemote) scheduleSync();
  }

  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { pushRemote().catch(() => setSyncNote('Saved on this phone. Sync will retry.')); }, 400);
  }

  function setSyncNote(text) {
    const lead = document.getElementById('dataLead');
    if (lead) lead.textContent = text;
  }

  async function readSyncResponse(res) {
    const type = res.headers.get('content-type') || '';
    if (!res.ok || !type.includes('application/json')) return null;
    const data = await res.json();
    return data && data.sync === true ? data : null;
  }

  async function pushRemote() {
    if (!syncEnabled) return;
    const res = await fetch('./api/state', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(currentPayload()),
    });
    const data = await readSyncResponse(res);
    if (!data) throw new Error('sync failed');
    setSyncNote('Synced to your signed-in account.');
  }

  function applyRemote(remote) {
    applyingRemote = true;
    entries = validateEntries(remote.entries);
    staff = validateStaff(remote.staff);
    presets = Array.isArray(remote.presets) ? remote.presets.filter((n) => typeof n === 'string' && n.trim()) : [];
    savedAt = typeof remote.savedAt === 'string' ? remote.savedAt : new Date().toISOString();
    for (const s of staff) rememberPreset(s.name);
    persist();
    applyingRemote = false;
    render();
  }

  async function startSync() {
    try {
      const res = await fetch('./api/state', { cache: 'no-store' });
      const remote = await readSyncResponse(res);
      if (!remote) {
        setSyncNote('Entries and staff stay in this browser. Existing logs from the previous app are kept.');
        return;
      }
      syncEnabled = true;
      const remoteTime = remote.savedAt ? Date.parse(remote.savedAt) : 0;
      const localTime = savedAt ? Date.parse(savedAt) : 0;
      const remoteHasData = (remote.entries && remote.entries.length) || (remote.staff && remote.staff.length);
      const localHasData = entries.length || staff.length;
      if (remoteHasData && (!localHasData || remoteTime >= localTime)) applyRemote(remote);
      else await pushRemote();
      setSyncNote('Synced to your signed-in account. GitHub Pages on this phone keeps its own local copy.');
    } catch {
      setSyncNote('Entries and staff stay in this browser. Existing logs from the previous app are kept.');
    }
  }

  function load() {
    const v2 = readJSON(LS_APP, null);
    const legacyEntries = validateEntries(readJSON(LS_KEY, []));
    const legacyStaff = validateStaff(readJSON(LS_STAFF, []));
    const legacyPresets = Array.isArray(readJSON(LS_PRESETS, [])) ? readJSON(LS_PRESETS, []) : [];

    if (v2 && typeof v2 === 'object') {
      entries = validateEntries(v2.entries);
      staff = validateStaff(v2.staff);
      presets = Array.isArray(v2.presets) ? v2.presets.filter((n) => typeof n === 'string' && n.trim()) : [];
      savedAt = typeof v2.savedAt === 'string' ? v2.savedAt : null;
      if (!entries.length && legacyEntries.length) entries = legacyEntries;
      if (!staff.length && legacyStaff.length) staff = legacyStaff;
    } else {
      entries = legacyEntries;
      staff = legacyStaff;
      presets = legacyPresets.filter((n) => typeof n === 'string' && n.trim());
    }

    for (const s of staff) rememberPreset(s.name);
    persist({ keepTime: true });
  }

  function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(THEME_KEY, next);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'light' ? '#fafaf8' : '#111111');
  }

  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') applyTheme(saved);
    else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) applyTheme('light');
    else applyTheme('dark');
  }

  function formatAmountRaw(raw) {
    if (!raw) return '0,00';
    return raw;
  }

  function pushDigit(raw, key) {
    if (key === 'back') return raw.slice(0, -1);
    if (key === ',' || key === '.') {
      if (raw.includes(',')) return raw;
      return (raw || '0') + ',';
    }
    if (!/^\d$/.test(key)) return raw;
    if (raw.includes(',')) {
      const [, dec = ''] = raw.split(',');
      if (dec.length >= 2) return raw;
      return raw + key;
    }
    if (raw === '0') return key;
    if (raw.replace(',', '').length >= 7) return raw;
    return raw + key;
  }

  function rawFromAmount(amount) {
    return roundMoney(amount).toFixed(2).replace('.', ',');
  }

  function setDateChip(which) {
    const today = todayISO();
    const yesterday = todayISO(-1);
    $('chipToday').classList.toggle('active', which === 'today');
    $('chipYesterday').classList.toggle('active', which === 'yesterday');
    $('chipToday').setAttribute('aria-pressed', which === 'today' ? 'true' : 'false');
    $('chipYesterday').setAttribute('aria-pressed', which === 'yesterday' ? 'true' : 'false');
    if (which === 'today') $('dateInput').value = today;
    if (which === 'yesterday') $('dateInput').value = yesterday;
  }

  function renderHero() {
    const total = entries.reduce((a, e) => a + e.amount, 0);
    $('heroTotal').textContent = nf.format(total);
    $('heroCount').textContent = String(entries.length);
    $('heroWeek').textContent = nf.format(sumWhere((e) => inCurrentWeek(e.date)));
    $('heroMonth').textContent = nf.format(sumWhere((e) => inCurrentMonth(e.date)));
    if (entries.length) {
      const dates = entries.map((e) => e.date).sort();
      $('heroLabel').textContent = dates[0] === dates[dates.length - 1]
        ? dfLong.format(new Date(dates[0] + 'T00:00:00'))
        : `${df.format(new Date(dates[0] + 'T00:00:00'))} – ${df.format(new Date(dates[dates.length - 1] + 'T00:00:00'))}`;
    } else {
      $('heroLabel').textContent = 'All income';
    }
  }

  function renderEntries() {
    const list = $('entryList');
    list.innerHTML = '';
    const sorted = [...entries].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
    $('entryEmpty').classList.toggle('hidden', sorted.length > 0);
    for (const e of sorted) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = `
        <button type="button" data-edit="${e.id}" style="border:0;background:transparent;padding:0;text-align:left;color:inherit">
          <div>${dfLong.format(new Date(e.date + 'T00:00:00'))}</div>
          <div class="meta">Tap to edit</div>
        </button>
        <div class="row-actions">
          <div class="amt">${nf.format(e.amount)}</div>
          <button class="row-btn" type="button" data-del="${e.id}" aria-label="Delete entry"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
        </div>`;
      list.appendChild(row);
    }
  }

  function renderPresets() {
    const row = $('presetRow');
    row.innerHTML = '';
    if (!presets.length) {
      row.innerHTML = '<span class="note">Regular names appear here after you add them.</span>';
      return;
    }
    for (const name of presets) {
      const btn = document.createElement('button');
      btn.className = 'chip';
      btn.type = 'button';
      btn.textContent = name;
      btn.addEventListener('click', () => {
        $('staffName').value = name;
        $('staffHours').focus();
      });
      row.appendChild(btn);
    }
  }

  function renderStaff() {
    const { rows, totalH } = computeShares();
    const list = $('staffList');
    list.innerHTML = '';
    $('staffEmpty').classList.toggle('hidden', staff.length > 0);
    $('staffCount').textContent = `${staff.length} ${staff.length === 1 ? 'person' : 'people'}`;
    $('staffHoursTotal').textContent = `${formatHM(totalH)} total hours`;
    const shareById = new Map(rows.map((r) => [r.id, r.amount]));
    for (const s of staff) {
      const share = shareById.get(s.id) || 0;
      const el = document.createElement('div');
      el.className = 'staff-row';
      el.innerHTML = `
        <button type="button" data-edit-staff="${s.id}" style="border:0;background:transparent;padding:0;text-align:left;color:inherit">
          <div class="name">${escapeHtml(s.name)}</div>
          <div class="sub">${formatHM(s.hours)}</div>
        </button>
        <div class="right">
          <div class="share">${nf.format(share)}</div>
          <button class="row-btn" type="button" data-del-staff="${s.id}" aria-label="Delete ${escapeHtml(s.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
        </div>`;
      list.appendChild(el);
    }
    renderPresets();
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderStats() {
    const start = startOfISOWeek();
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const iso = isoFromDate(d);
      const sum = entries.filter((e) => e.date === iso).reduce((a, e) => a + e.amount, 0);
      days.push({ iso, sum, label: df.format(d).slice(0, 2) });
    }
    const max = Math.max(1, ...days.map((d) => d.sum));
    $('weekChart').innerHTML = days.map((d) => {
      const h = Math.max(4, Math.round((d.sum / max) * 110));
      return `<div class="bar-wrap"><div class="bar" style="height:${h}px" title="${nf.format(d.sum)}"></div><span>${d.label}</span></div>`;
    }).join('');

    const amounts = entries.map((e) => e.amount);
    const total = amounts.reduce((a, b) => a + b, 0);
    const avg = amounts.length ? total / amounts.length : 0;
    $('kpiGrid').innerHTML = `
      <div class="kpi"><span>This week</span><strong>${nf.format(sumWhere((e) => inCurrentWeek(e.date)))}</strong></div>
      <div class="kpi"><span>This month</span><strong>${nf.format(sumWhere((e) => inCurrentMonth(e.date)))}</strong></div>
      <div class="kpi"><span>All income</span><strong>${nf.format(total)}</strong></div>
      <div class="kpi"><span>Average entry</span><strong>${nf.format(avg)}</strong></div>`;

    const byMonth = new Map();
    for (const e of entries) {
      const k = e.date.slice(0, 7);
      byMonth.set(k, (byMonth.get(k) || 0) + e.amount);
    }
    const months = [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0]));
    $('monthEmpty').classList.toggle('hidden', months.length > 0);
    $('monthList').innerHTML = months.map(([k, sum]) => {
      const label = monthFmt.format(new Date(k + '-01T00:00:00'));
      return `<div class="month-row"><div>${label}</div><div class="amt">${nf.format(sum)}</div></div>`;
    }).join('');
  }

  function renderAmount() {
    $('amountValue').textContent = formatAmountRaw(amountRaw);
    $('amountDisplay').classList.toggle('empty', !amountRaw);
    $('editAmountValue').textContent = formatAmountRaw(editAmountRaw);
  }

  function render() {
    renderHero();
    renderEntries();
    renderStaff();
    renderStats();
    renderAmount();
  }

  function showToast(text, undo) {
    undoState = undo || null;
    $('toastText').textContent = text;
    $('toastUndo').classList.toggle('hidden', !undo);
    $('toast').classList.add('show');
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      $('toast').classList.remove('show');
      undoState = null;
    }, 4500);
  }

  function snapshot() {
    return {
      entries: entries.map((e) => ({ ...e })),
      staff: staff.map((s) => ({ ...s })),
      presets: [...presets],
    };
  }

  function restore(state) {
    entries = state.entries;
    staff = state.staff;
    presets = state.presets;
    persist();
    render();
  }

  function addIncome() {
    const date = $('dateInput').value;
    const amount = parseAmount(amountRaw.replace(',', '.'));
    if (!date || !Number.isFinite(amount) || amount < 0 || !amountRaw) {
      showToast('Enter a valid amount');
      return;
    }
    entries.push({ id: uid(), date, amount: roundMoney(amount) });
    persist();
    amountRaw = '';
    render();
    showToast('Income added');
  }

  function openEdit(id) {
    const e = entries.find((x) => x.id === id);
    if (!e) return;
    editingId = id;
    $('editDate').value = e.date;
    editAmountRaw = rawFromAmount(e.amount);
    renderAmount();
    $('editSheet').classList.add('open');
    $('editSheet').setAttribute('aria-hidden', 'false');
  }

  function closeSheets() {
    for (const id of ['editSheet', 'staffSheet', 'splitSheet']) {
      $(id).classList.remove('open');
      $(id).setAttribute('aria-hidden', 'true');
    }
  }

  function deleteEntry(id) {
    const prev = snapshot();
    entries = entries.filter((e) => e.id !== id);
    persist();
    render();
    closeSheets();
    showToast('Entry deleted', prev);
  }

  function deleteStaff(id) {
    const prev = snapshot();
    staff = staff.filter((s) => s.id !== id);
    persist();
    render();
    closeSheets();
    showToast('Person removed', prev);
  }

  function splitText() {
    const { total, totalH, rows } = computeShares();
    const lines = [
      'Zur Glocke — Trinkgeld Split',
      `Total: ${nf.format(total)}`,
      `Hours: ${formatHM(totalH)}`,
      '',
      ...rows.map((r) => `${r.name}: ${formatHM(r.hours)} → ${nf.format(r.amount)}`),
    ];
    return lines.join('\n');
  }

  function openSplit() {
    const { total, totalH, rows } = computeShares();
    if (!rows.length) {
      $('splitBody').innerHTML = '<p class="note">Add staff with hours to calculate shares.</p>';
    } else {
      const sum = rows.reduce((a, r) => a + r.amount, 0);
      $('splitBody').innerHTML = `
        <div class="kpi-grid">
          <div class="kpi"><span>Total income</span><strong>${nf.format(total)}</strong></div>
          <div class="kpi"><span>Total hours</span><strong>${formatHM(totalH)}</strong></div>
        </div>
        <div class="list" style="margin-top:12px">
          ${rows.map((r) => `<div class="staff-row"><div><div class="name">${escapeHtml(r.name)}</div><div class="sub">${formatHM(r.hours)}</div></div><div class="share">${nf.format(r.amount)}</div></div>`).join('')}
        </div>
        <p class="note" style="margin-top:10px">Shares add up to ${nf.format(sum)}.</p>`;
    }
    $('splitSheet').classList.add('open');
    $('splitSheet').setAttribute('aria-hidden', 'false');
  }

  async function shareSplit() {
    const text = splitText();
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Zur Glocke Trinkgeld', text });
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('Split copied');
    } catch {
      prompt('Copy this split:', text);
    }
  }

  function download(filename, text, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function csvEscape(v) {
    const s = String(v ?? '');
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function exportCsv() {
    const lines = ['type,date,amount,name,hours'];
    for (const e of [...entries].sort((a, b) => a.date.localeCompare(b.date))) {
      lines.push(['income', e.date, e.amount.toFixed(2), '', ''].map(csvEscape).join(','));
    }
    for (const s of staff) {
      lines.push(['staff', '', '', s.name, String(s.hours)].map(csvEscape).join(','));
    }
    download(`zg-trinkgeld-${todayISO()}.csv`, lines.join('\n'), 'text/csv');
  }

  function exportJson() {
    download(
      `zg-income-backup-${todayISO()}.json`,
      JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), entries, staff, presets }, null, 2),
      'application/json'
    );
  }

  function parseCsv(text) {
    const rows = [];
    let i = 0;
    let field = '';
    let row = [];
    let quoted = false;
    const src = text.replace(/^\uFEFF/, '');
    while (i < src.length) {
      const c = src[i];
      if (quoted) {
        if (c === '"' && src[i + 1] === '"') { field += '"'; i += 2; continue; }
        if (c === '"') { quoted = false; i++; continue; }
        field += c; i++; continue;
      }
      if (c === '"') { quoted = true; i++; continue; }
      if (c === ',' || c === ';') { row.push(field); field = ''; i++; continue; }
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      field += c; i++;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim()));
  }

  function importCsv(text) {
    const rows = parseCsv(text);
    if (!rows.length) throw new Error('empty');
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const hasHeader = header.includes('date') || header.includes('amount') || header.includes('type');
    const body = hasHeader ? rows.slice(1) : rows;
    const idx = (name, fallback) => {
      const i = header.indexOf(name);
      return i >= 0 ? i : fallback;
    };
    const nextEntries = [];
    const nextStaff = [];
    for (const r of body) {
      const type = hasHeader ? String(r[idx('type', 0)] || '').toLowerCase() : '';
      if (type === 'staff' || (!type && r.length >= 4 && !r[idx('date', 0)])) {
        const name = r[idx('name', 3)] || r[0];
        const hours = r[idx('hours', 4)] || r[1];
        nextStaff.push({ name, hours: parseHours(hours) });
      } else {
        const date = r[idx('date', hasHeader ? 1 : 0)];
        const amount = r[idx('amount', hasHeader ? 2 : 1)];
        nextEntries.push({ date, amount: parseAmount(amount) });
      }
    }
    return { entries: validateEntries(nextEntries), staff: validateStaff(nextStaff) };
  }

  function applyImport(nextEntries, nextStaff, nextPresets) {
    if (!nextEntries.length && !nextStaff.length) {
      alert('Import failed: no valid entries or staff found.');
      return;
    }
    const prev = snapshot();
    entries = nextEntries;
    staff = nextStaff;
    if (Array.isArray(nextPresets)) presets = nextPresets.filter((n) => typeof n === 'string');
    for (const s of staff) rememberPreset(s.name);
    persist();
    render();
    showToast('Import successful', prev);
  }

  function importFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,.json,text/csv,application/json';
    input.onchange = () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || '');
        try {
          if (file.name.toLowerCase().endsWith('.json') || text.trim().startsWith('{')) {
            const obj = JSON.parse(text);
            applyImport(validateEntries(obj.entries), validateStaff(obj.staff), obj.presets);
          } else {
            const parsed = importCsv(text);
            applyImport(parsed.entries, parsed.staff);
          }
        } catch (err) {
          console.error(err);
          alert('Import failed: could not read that file.');
        }
      };
      reader.readAsText(file);
    };
    input.click();
  }

  function showView(name) {
    document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.dataset.view === name));
    document.querySelectorAll('.nav-btn').forEach((el) => el.classList.toggle('active', el.dataset.nav === name));
    window.scrollTo(0, 0);
  }

  function bindKeypad(root, getRaw, setRaw) {
    root.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-key]');
      if (!btn) return;
      setRaw(pushDigit(getRaw(), btn.dataset.key));
      renderAmount();
    });
  }

  function bind() {
    $('btnTheme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'dark';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    $('chipToday').addEventListener('click', () => setDateChip('today'));
    $('chipYesterday').addEventListener('click', () => setDateChip('yesterday'));
    $('dateInput').addEventListener('change', () => {
      const v = $('dateInput').value;
      if (v === todayISO()) setDateChip('today');
      else if (v === todayISO(-1)) setDateChip('yesterday');
      else {
        $('chipToday').classList.remove('active');
        $('chipYesterday').classList.remove('active');
      }
    });

    bindKeypad($('keypad'), () => amountRaw, (v) => { amountRaw = v; });
    bindKeypad($('editKeypad'), () => editAmountRaw, (v) => { editAmountRaw = v; });

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') closeSheets();
      const editing = $('editSheet').classList.contains('open');
      const logActive = $('view-log').classList.contains('active');
      if (!editing && !logActive) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (/^\d$/.test(ev.key) || ev.key === ',' || ev.key === '.' || ev.key === 'Backspace') {
        ev.preventDefault();
        const key = ev.key === 'Backspace' ? 'back' : ev.key;
        if (editing) editAmountRaw = pushDigit(editAmountRaw, key);
        else amountRaw = pushDigit(amountRaw, key);
        renderAmount();
      }
      if (ev.key === 'Enter' && logActive && !editing) addIncome();
    });

    $('btnAddIncome').addEventListener('click', addIncome);

    $('entryList').addEventListener('click', (ev) => {
      const del = ev.target.closest('[data-del]');
      if (del) { deleteEntry(del.dataset.del); return; }
      const edit = ev.target.closest('[data-edit]');
      if (edit) openEdit(edit.dataset.edit);
    });

    $('closeEdit').addEventListener('click', closeSheets);
    $('btnSaveEdit').addEventListener('click', () => {
      const e = entries.find((x) => x.id === editingId);
      const amount = parseAmount(editAmountRaw);
      if (!e || !$('editDate').value || !Number.isFinite(amount) || amount < 0) {
        showToast('Enter a valid date and amount');
        return;
      }
      e.date = $('editDate').value;
      e.amount = roundMoney(amount);
      persist();
      render();
      closeSheets();
      showToast('Entry updated');
    });
    $('btnDeleteEdit').addEventListener('click', () => { if (editingId) deleteEntry(editingId); });

    $('hourChips').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-hours]');
      if (!btn) return;
      $('staffHours').value = btn.dataset.hours;
    });

    $('staffForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const name = $('staffName').value.trim();
      const hours = parseHours($('staffHours').value);
      if (!name) { showToast('Please enter a name'); return; }
      if (!Number.isFinite(hours) || hours < 0) { showToast('Enter hours as 5:30, 5.5 or 5,5'); return; }
      staff.push({ id: uid(), name, hours });
      rememberPreset(name);
      persist();
      $('staffName').value = '';
      $('staffHours').value = '';
      render();
    });

    $('staffList').addEventListener('click', (ev) => {
      const del = ev.target.closest('[data-del-staff]');
      if (del) { deleteStaff(del.dataset.delStaff); return; }
      const edit = ev.target.closest('[data-edit-staff]');
      if (!edit) return;
      const s = staff.find((x) => x.id === edit.dataset.editStaff);
      if (!s) return;
      editingStaffId = s.id;
      $('editStaffName').value = s.name;
      $('editStaffHours').value = formatHM(s.hours);
      $('staffSheet').classList.add('open');
      $('staffSheet').setAttribute('aria-hidden', 'false');
    });

    $('closeStaffEdit').addEventListener('click', closeSheets);
    $('btnSaveStaffEdit').addEventListener('click', () => {
      const s = staff.find((x) => x.id === editingStaffId);
      const name = $('editStaffName').value.trim();
      const hours = parseHours($('editStaffHours').value);
      if (!s || !name || !Number.isFinite(hours) || hours < 0) {
        showToast('Enter a name and hours as 5:30 or 5,5');
        return;
      }
      s.name = name;
      s.hours = hours;
      rememberPreset(name);
      persist();
      render();
      closeSheets();
    });
    $('btnDeleteStaffEdit').addEventListener('click', () => { if (editingStaffId) deleteStaff(editingStaffId); });

    $('btnDistribute').addEventListener('click', openSplit);
    $('closeSplit').addEventListener('click', closeSheets);
    $('btnShare').addEventListener('click', shareSplit);
    $('btnShareSplit').addEventListener('click', shareSplit);
    $('btnCopySplit').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(splitText());
        showToast('Split copied');
      } catch {
        prompt('Copy this split:', splitText());
      }
    });

    $('btnClearStaff').addEventListener('click', () => {
      if (!staff.length) return;
      if (!confirm('Clear all staff?')) return;
      const prev = snapshot();
      staff = [];
      persist();
      render();
      showToast('Staff cleared', prev);
    });

    $('btnClear').addEventListener('click', () => {
      if (!entries.length) return;
      if (!confirm('Delete all income entries?')) return;
      const prev = snapshot();
      entries = [];
      persist();
      render();
      showToast('Income cleared', prev);
    });

    $('btnExportCsv').addEventListener('click', exportCsv);
    $('btnExportJson').addEventListener('click', exportJson);
    $('btnImport').addEventListener('click', importFile);

    $('toastUndo').addEventListener('click', () => {
      if (!undoState) return;
      restore(undoState);
      undoState = null;
      $('toast').classList.remove('show');
      showToast('Restored');
    });

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => showView(btn.dataset.nav));
    });

    for (const id of ['editSheet', 'staffSheet', 'splitSheet']) {
      $(id).addEventListener('click', (ev) => { if (ev.target.id === id) closeSheets(); });
    }

    window.addEventListener('beforeinstallprompt', (ev) => {
      ev.preventDefault();
      deferredInstall = ev;
      $('btnInstall').classList.remove('hidden');
    });
    $('btnInstall').addEventListener('click', async () => {
      if (!deferredInstall) return;
      deferredInstall.prompt();
      await deferredInstall.userChoice;
      deferredInstall = null;
      $('btnInstall').classList.add('hidden');
    });
  }

  function runSelfTests() {
    const tests = [];
    const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
    tests.push(['parse 5:30', approx(parseHours('5:30'), 5.5)]);
    tests.push(['parse 5', approx(parseHours('5'), 5)]);
    tests.push(['parse 0:45', approx(parseHours('0:45'), 0.75)]);
    tests.push(['parse 5,5', approx(parseHours('5,5'), 5.5)]);
    tests.push(['parse 5.5', approx(parseHours('5.5'), 5.5)]);
    tests.push(['parse invalid', Number.isNaN(parseHours('xx'))]);
    tests.push(['amount 47,10', approx(parseAmount('47,10'), 47.1)]);
    tests.push(['amount 47.10', approx(parseAmount('47.10'), 47.1)]);
    const shares = computeShares(
      [{ id: '1', name: 'A', hours: 1 }, { id: '2', name: 'B', hours: 1 }, { id: '3', name: 'C', hours: 1 }],
      [{ id: 'e', date: '2026-12-31', amount: 10 }]
    );
    tests.push(['rounding sum equals total', approx(shares.rows.reduce((a, r) => a + r.amount, 0), 10)]);
    const shares2 = computeShares(
      [{ id: '1', name: 'A', hours: 2 }, { id: '2', name: 'B', hours: 3 }, { id: '3', name: 'C', hours: 5 }],
      [{ id: 'e', date: '2026-12-31', amount: 23.57 }]
    );
    tests.push(['sum equals total 23.57', approx(shares2.rows.reduce((a, r) => a + r.amount, 0), 23.57)]);
    const failed = tests.filter((t) => !t[1]);
    if (failed.length) console.warn('Self-tests failed', failed);
    else console.log('Self-tests passed', tests.length);
  }

  initTheme();
  $('dateInput').value = todayISO();
  load();
  bind();
  render();
  runSelfTests();
  startSync();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  window.ZG = { parseAmount, parseHours, computeShares, formatHM, load, persist };
})();
