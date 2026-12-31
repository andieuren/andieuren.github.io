(() => {
  const THEME_KEY = 'zg_theme_v1';
  const LS_KEY = 'income_log_v1';
  const LS_STAFF = 'income_log_staff_v1';
  const LS_PRESETS = 'zg_staff_presets_v1';
  const LS_APP = 'zg_app_v2';
  const LS_CASH = 'zg_cash_counts_v1';
  const DENOMS = [10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5];

  const nf = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
  const df = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
  const dfLong = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
  const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });

  /** @type {{id:string, date:string, amount:number, denom?:number, at?:number}[]} */
  let entries = [];
  /** @type {{id:string, name:string, hours:number}[]} */
  let staff = [];
  /** @type {Record<string, {id:string, name:string, hours:number}[]>} */
  let staffByMonth = {};
  let splitMonth = '';
  /** @type {string[]} */
  let presets = [];

  let amountRaw = '';
  let inputMode = 'keypad';
  /** @type {Record<string, number>} */
  let cashCounts = {};
  let editAmountRaw = '';
  let editingId = null;
  let editingStaffId = null;
  let undoState = null;
  let undoTimer = 0;
  let deferredInstall = null;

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

  function allocateWhole(totalUnits, list) {
    const totalH = list.reduce((a, b) => a + (Number(b.hours) || 0), 0);
    if (totalH <= 0 || !list.length) return list.map(() => 0);
    const raw = list.map((s) => ((Number(s.hours) || 0) / totalH) * totalUnits);
    const floors = raw.map((x) => Math.floor(x));
    let remainder = totalUnits - floors.reduce((a, b) => a + b, 0);
    const order = raw
      .map((x, i) => ({ i, frac: x - Math.floor(x) }))
      .sort((a, b) => b.frac - a.frac || a.i - b.i);
    const extra = new Array(list.length).fill(0);
    for (let k = 0; k < remainder; k++) extra[order[k % order.length].i]++;
    return floors.map((n, i) => n + extra[i]);
  }

  function computeEuroShares(list = staff, income = entries) {
    const exact = computeShares(list, income);
    const totalCents = Math.round(exact.total * 100);
    const euroTotal = Math.floor(totalCents / 100);
    const leftover = (totalCents - euroTotal * 100) / 100;
    const euros = allocateWhole(euroTotal, list);
    const rows = exact.rows.map((r, i) => ({ ...r, euros: euros[i] || 0, exact: r.amount }));
    return { ...exact, euroTotal, leftover, rows };
  }

  const euroNf = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

  function emptyCounts() {
    return Object.fromEntries(DENOMS.map((d) => [String(d), 0]));
  }

  function cleanCounts(input) {
    const out = emptyCounts();
    if (!input || typeof input !== 'object') return out;
    for (const d of DENOMS) {
      const n = Number(input[String(d)]);
      out[String(d)] = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    }
    return out;
  }

  function countsTotal(counts) {
    return DENOMS.reduce((sum, d) => sum + d * (Number(counts[String(d)]) || 0), 0) / 100;
  }

  function denomLabel(cents) {
    if (cents >= 100) return `${cents / 100} €`;
    return `${cents} ct`;
  }

  function formatCashLines(counts) {
    const parts = DENOMS
      .filter((d) => (counts[String(d)] || 0) > 0)
      .map((d) => `${counts[String(d)]}× ${denomLabel(d)}`);
    return parts.join(', ');
  }

  function greedyCounts(amount) {
    let left = Math.round(amount * 100);
    const out = emptyCounts();
    for (const d of DENOMS) {
      const n = Math.floor(left / d);
      out[String(d)] = n;
      left -= n * d;
    }
    return out;
  }

  function allocateInventory(rows, inventory) {
    const stock = cleanCounts(inventory);
    return rows.map((row) => {
      let need = Math.round((row.euros || 0) * 100);
      const got = emptyCounts();
      for (const d of DENOMS) {
        if (d > need) continue;
        const take = Math.min(stock[String(d)] || 0, Math.floor(need / d));
        got[String(d)] = take;
        stock[String(d)] -= take;
        need -= take * d;
      }
      return { ...row, cash: got, shortfall: need / 100 };
    });
  }

  function monthKey(iso = todayISO()) {
    return String(iso).slice(0, 7);
  }

  function monthEntries(ym = splitMonth) {
    return entries.filter((e) => e.date.startsWith(ym));
  }

  function cashCountsForMonth(ym = splitMonth) {
    const month = monthEntries(ym);
    const fromBills = emptyCounts();
    for (const e of month) {
      if (e.denom) fromBills[String(e.denom)] += 1;
    }
    const monthTotal = month.reduce((a, e) => a + e.amount, 0);
    if (countsTotal(fromBills) > 0 && Math.abs(countsTotal(fromBills) - monthTotal) < 0.001) return fromBills;
    const allInMonth = entries.length > 0 && entries.every((e) => e.date.startsWith(ym));
    if (allInMonth && Math.abs(countsTotal(cashCounts) - monthTotal) < 0.001) return cleanCounts(cashCounts);
    return emptyCounts();
  }

  function payoutRows(ym = splitMonth, list = staff) {
    const income = monthEntries(ym);
    const split = computeEuroShares(list, income);
    const stock = cashCountsForMonth(ym);
    const counted = countsTotal(stock);
    const useStock = counted > 0 && Math.abs(counted - split.total) < 0.001;
    const rows = useStock
      ? allocateInventory(split.rows, stock)
      : split.rows.map((row) => ({ ...row, cash: greedyCounts(row.euros || 0), shortfall: 0 }));
    const leftCash = useStock ? leftoverCounts(rows, stock) : emptyCounts();
    return { ...split, rows, useStock, counted, leftCash, month: ym };
  }

  function leftoverCounts(rows, inventory) {
    const left = cleanCounts(inventory);
    for (const row of rows) {
      for (const d of DENOMS) {
        left[String(d)] = Math.max(0, (left[String(d)] || 0) - (row.cash?.[String(d)] || 0));
      }
    }
    return left;
  }

  function cashLine(row) {
    const given = formatCashLines(row.cash || {});
    if (row.shortfall > 0) return `${given || 'No notes'} · still needs ${nf.format(row.shortfall)}`;
    return given;
  }

  function cashChips(row) {
    const counts = row.cash || {};
    const chips = DENOMS
      .filter((d) => (counts[String(d)] || 0) > 0)
      .map((d) => `<span class="bill-chip"><span>${counts[String(d)]} ×</span> ${denomLabel(d)}</span>`);
    if (!chips.length) chips.push('<span class="bill-chip"><span>No notes</span></span>');
    if (row.shortfall > 0) chips.push(`<span class="bill-chip note-short">Still needs ${nf.format(row.shortfall)}</span>`);
    return `<div class="bill-chips">${chips.join('')}</div>`;
  }

  function cashShareLines(row) {
    const counts = row.cash || {};
    const lines = DENOMS
      .filter((d) => (counts[String(d)] || 0) > 0)
      .map((d) => `  ${counts[String(d)]} × ${denomLabel(d)}`);
    if (!lines.length) lines.push('  No notes');
    if (row.shortfall > 0) lines.push(`  Still needs ${nf.format(row.shortfall)}`);
    return lines;
  }

  function monthLabel(ym) {
    return monthFmt.format(new Date(ym + '-01T00:00:00'));
  }

  function availableMonths() {
    const months = new Set([monthKey(), splitMonth].filter(Boolean));
    for (const e of entries) months.add(monthKey(e.date));
    for (const ym of Object.keys(staffByMonth)) {
      if (staffByMonth[ym] && staffByMonth[ym].length) months.add(ym);
    }
    return [...months].sort((a, b) => b.localeCompare(a));
  }

  function rememberMonthStaff() {
    if (!splitMonth) splitMonth = monthKey();
    staffByMonth[splitMonth] = staff.map((s) => ({ ...s }));
  }

  function setSplitMonth(ym) {
    rememberMonthStaff();
    splitMonth = ym;
    staff = validateStaff(staffByMonth[ym] || []);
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
        const item = { id: e.id || uid(), date, amount: roundMoney(amount) };
        const denom = Number(e.denom);
        if (DENOMS.includes(denom) && Math.round(item.amount * 100) === denom) item.denom = denom;
        const at = Number(e.at);
        if (Number.isFinite(at) && at > 0) item.at = at;
        out.push(item);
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

  function persist() {
    rememberMonthStaff();
    const payload = {
      version: 3,
      savedAt: new Date().toISOString(),
      entries,
      staff,
      staffByMonth,
      splitMonth,
      presets,
      cashCounts,
    };
    localStorage.setItem(LS_APP, JSON.stringify(payload));
    localStorage.setItem(LS_KEY, JSON.stringify(entries));
    localStorage.setItem(LS_STAFF, JSON.stringify(staff));
    localStorage.setItem(LS_PRESETS, JSON.stringify(presets));
    localStorage.setItem(LS_CASH, JSON.stringify(cashCounts));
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
      if (!entries.length && legacyEntries.length) entries = legacyEntries;
      if (!staff.length && legacyStaff.length) staff = legacyStaff;
    } else {
      entries = legacyEntries;
      staff = legacyStaff;
      presets = legacyPresets.filter((n) => typeof n === 'string' && n.trim());
    }

    splitMonth = v2 && typeof v2.splitMonth === 'string' && /^\d{4}-\d{2}$/.test(v2.splitMonth)
      ? v2.splitMonth
      : monthKey();
    staffByMonth = {};
    if (v2 && v2.staffByMonth && typeof v2.staffByMonth === 'object') {
      for (const [ym, list] of Object.entries(v2.staffByMonth)) {
        if (/^\d{4}-\d{2}$/.test(ym)) staffByMonth[ym] = validateStaff(list);
      }
    }
    if (!Object.keys(staffByMonth).length && staff.length) staffByMonth[splitMonth] = staff.map((s) => ({ ...s }));
    staff = validateStaff(staffByMonth[splitMonth] || staff);

    cashCounts = cleanCounts((v2 && v2.cashCounts) || readJSON(LS_CASH, {}));
    syncCashCounts();
    for (const list of Object.values(staffByMonth)) {
      for (const s of list) rememberPreset(s.name);
    }
    persist();
  }

  function countsFromEntries() {
    const out = emptyCounts();
    for (const e of entries) {
      if (e.denom) out[String(e.denom)] += 1;
    }
    return out;
  }

  function bumpCash(denom, delta) {
    if (!denom) return;
    const key = String(denom);
    cashCounts[key] = Math.max(0, (Number(cashCounts[key]) || 0) + delta);
  }

  function syncCashCounts() {
    if (!entries.length) {
      cashCounts = emptyCounts();
      return;
    }
    if (entries.every((e) => e.denom)) cashCounts = countsFromEntries();
    else cashCounts = cleanCounts(cashCounts);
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

  function entryLabel(e) {
    return e.denom ? denomLabel(e.denom) : nf.format(e.amount);
  }

  function dayTitle(iso) {
    if (iso === todayISO()) return 'Today';
    if (iso === todayISO(-1)) return 'Yesterday';
    return df.format(new Date(iso + 'T00:00:00'));
  }

  function renderEntries() {
    const list = $('entryList');
    list.innerHTML = '';
    const sorted = [...entries].sort((a, b) => b.date.localeCompare(a.date) || (b.at || 0) - (a.at || 0) || b.id.localeCompare(a.id));
    $('entryEmpty').classList.toggle('hidden', sorted.length > 0);
    const groups = [];
    for (const e of sorted) {
      const last = groups[groups.length - 1];
      if (!last || last.date !== e.date) groups.push({ date: e.date, items: [e] });
      else last.items.push(e);
    }
    let currentMonth = '';
    let monthSection = null;
    for (const g of groups) {
      const ym = monthKey(g.date);
      if (ym !== currentMonth) {
        currentMonth = ym;
        const monthItems = entries.filter((e) => e.date.startsWith(ym));
        const monthTotal = monthItems.reduce((a, e) => a + e.amount, 0);
        monthSection = document.createElement('section');
        monthSection.className = 'month-block';
        monthSection.innerHTML = `
          <header class="month-head">
            <strong>${monthLabel(ym)}</strong>
            <div class="amt">${nf.format(monthTotal)}</div>
          </header>`;
        list.appendChild(monthSection);
      }
      const total = g.items.reduce((a, e) => a + e.amount, 0);
      const section = document.createElement('section');
      section.className = 'day-group';
      section.innerHTML = `
        <header class="day-head">
          <div>
            <div class="day-name">${dayTitle(g.date)}</div>
            <div class="meta">${dfLong.format(new Date(g.date + 'T00:00:00'))} · ${g.items.length} ${g.items.length === 1 ? 'entry' : 'entries'}</div>
          </div>
          <div class="amt">${nf.format(total)}</div>
        </header>
        ${g.items.map((e) => `
          <div class="row">
            <button type="button" data-edit="${e.id}" style="border:0;background:transparent;padding:0;text-align:left;color:inherit">
              <div>${escapeHtml(entryLabel(e))}</div>
              <div class="meta">${e.denom ? 'Cash' : 'Amount'} · tap to edit</div>
            </button>
            <div class="row-actions">
              <div class="amt">${nf.format(e.amount)}</div>
              <button class="row-btn" type="button" data-del="${e.id}" aria-label="Delete ${escapeHtml(entryLabel(e))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
            </div>
          </div>`).join('')}`;
      monthSection.appendChild(section);
    }
  }

  function renderMonthRow() {
    const row = $('monthRow');
    if (!row) return;
    row.innerHTML = availableMonths().map((ym) => {
      const active = ym === splitMonth;
      return `<button class="chip${active ? ' active' : ''}" type="button" data-month="${ym}" aria-pressed="${active ? 'true' : 'false'}">${monthLabel(ym)}</button>`;
    }).join('');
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
    renderMonthRow();
    const { rows, totalH, total } = payoutRows();
    const list = $('staffList');
    list.innerHTML = '';
    $('staffEmpty').classList.toggle('hidden', staff.length > 0);
    $('staffCount').textContent = `${staff.length} ${staff.length === 1 ? 'person' : 'people'}`;
    $('staffHoursTotal').textContent = `${monthLabel(splitMonth)} · ${formatHM(totalH)} · ${nf.format(total)}`;
    const shareById = new Map(rows.map((r) => [r.id, r]));
    for (const s of staff) {
      const share = shareById.get(s.id) || { euros: 0, exact: 0, cash: {}, shortfall: 0 };
      const el = document.createElement('div');
      el.className = 'staff-row';
      el.innerHTML = `
        <button type="button" data-edit-staff="${s.id}" style="border:0;background:transparent;padding:0;text-align:left;color:inherit">
          <div class="name">${escapeHtml(s.name)}</div>
          <div class="sub">${formatHM(s.hours)} · exact ${nf.format(share.exact || 0)}</div>
          ${cashChips(share)}
        </button>
        <div class="right">
          <div class="share">${euroNf.format(share.euros || 0)}</div>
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

  function renderBillpad() {
    const pad = $('billpad');
    if (!pad) return;
    const notes = DENOMS.filter((d) => d >= 500);
    const coins = DENOMS.filter((d) => d < 500);
    const noteBtn = (d) => `<button class="bill note" type="button" data-bill="${d}" aria-label="Add ${denomLabel(d)}"><span>${denomLabel(d)}</span></button>`;
    const coinBtn = (d) => `<button class="bill coin" type="button" data-bill="${d}" aria-label="Add ${denomLabel(d)}">${denomLabel(d)}</button>`;
    pad.innerHTML = `
      <div>
        <p class="bill-label">Notes</p>
        <div class="note-grid">${notes.map(noteBtn).join('')}</div>
      </div>
      <div>
        <p class="bill-label">Coins</p>
        <div class="coin-grid">${coins.map(coinBtn).join('')}</div>
      </div>`;
  }

  function setInputMode(mode) {
    inputMode = mode === 'bills' ? 'bills' : 'keypad';
    $('modeKeypad').classList.toggle('active', inputMode === 'keypad');
    $('modeBills').classList.toggle('active', inputMode === 'bills');
    $('modeKeypad').setAttribute('aria-pressed', inputMode === 'keypad' ? 'true' : 'false');
    $('modeBills').setAttribute('aria-pressed', inputMode === 'bills' ? 'true' : 'false');
    $('keypadBlock').classList.toggle('hidden', inputMode !== 'keypad');
    $('billpad').classList.toggle('hidden', inputMode !== 'bills');
    $('addLead').textContent = inputMode === 'bills'
      ? 'Tap a note or coin to add it to the selected day.'
      : 'Type the amount. Today is filled in.';
    renderAmount();
  }

  function renderAmount() {
    $('amountValue').textContent = formatAmountRaw(amountRaw);
    $('amountDisplay').classList.toggle('empty', !amountRaw);
    $('editAmountValue').textContent = formatAmountRaw(editAmountRaw);
    renderBillpad();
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
    rememberMonthStaff();
    return {
      entries: entries.map((e) => ({ ...e })),
      staff: staff.map((s) => ({ ...s })),
      staffByMonth: Object.fromEntries(Object.entries(staffByMonth).map(([ym, list]) => [ym, list.map((s) => ({ ...s }))])),
      splitMonth,
      presets: [...presets],
      cashCounts: { ...cashCounts },
    };
  }

  function restore(state) {
    entries = state.entries;
    staff = state.staff;
    staffByMonth = state.staffByMonth || {};
    splitMonth = state.splitMonth || monthKey();
    presets = state.presets;
    cashCounts = cleanCounts(state.cashCounts);
    syncCashCounts();
    persist();
    render();
  }

  function addIncome() {
    const date = $('dateInput').value;
    const amount = parseAmount(amountRaw.replace(',', '.'));
    if (!date || !Number.isFinite(amount) || amount <= 0) {
      showToast('Enter a valid amount');
      return;
    }
    entries.push({ id: uid(), date, amount: roundMoney(amount), at: Date.now() });
    persist();
    amountRaw = '';
    render();
    showToast('Cash added');
  }

  function addBill(denom) {
    const date = $('dateInput').value || todayISO();
    if (!DENOMS.includes(denom) || !date) return;
    entries.push({ id: uid(), date, amount: denom / 100, denom, at: Date.now() });
    bumpCash(denom, 1);
    syncCashCounts();
    persist();
    render();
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
    const gone = entries.find((e) => e.id === id);
    entries = entries.filter((e) => e.id !== id);
    if (gone) bumpCash(gone.denom, -1);
    syncCashCounts();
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
    const { total, totalH, rows, euroTotal, leftover, useStock, leftCash } = payoutRows();
    const lines = [
      `Zur Glocke — Trinkgeld Split`,
      monthLabel(splitMonth),
      `Cash: ${nf.format(total)}`,
      `Hours: ${formatHM(totalH)}`,
      '',
      ...rows.flatMap((r) => [
        `${r.name}: ${formatHM(r.hours)} → ${euroNf.format(r.euros)}`,
        ...cashShareLines(r),
      ]),
      '',
      `Cash shares: ${euroNf.format(euroTotal)}`,
    ];
    if (leftover > 0) lines.push(`Coins left over: ${nf.format(leftover)}`);
    if (useStock && formatCashLines(leftCash) && Math.abs(countsTotal(leftCash) - leftover) > 0.001) {
      lines.push(`Cash left: ${formatCashLines(leftCash)}`);
    }
    if (!useStock) lines.push('Note counts are a suggestion. Count the cash with Bills to use the notes you actually have.');
    return lines.join('\n');
  }

  function openSplit() {
    const { total, totalH, rows, euroTotal, leftover, useStock, leftCash } = payoutRows();
    $('splitTitle').textContent = monthLabel(splitMonth);
    if (!rows.length) {
      $('splitBody').innerHTML = `<p class="note">Add staff with hours for ${escapeHtml(monthLabel(splitMonth))} to calculate shares.</p>`;
    } else {
      const sum = rows.reduce((a, r) => a + r.euros, 0);
      const leftLine = useStock && formatCashLines(leftCash) && Math.abs(countsTotal(leftCash) - leftover) > 0.001
        ? ` Cash left: ${formatCashLines(leftCash)}.`
        : '';
      $('splitBody').innerHTML = `
        <div class="kpi-grid">
          <div class="kpi"><span>Cash</span><strong>${nf.format(total)}</strong></div>
          <div class="kpi"><span>Total hours</span><strong>${formatHM(totalH)}</strong></div>
        </div>
        <div class="list" style="margin-top:12px">
          ${rows.map((r) => `<div class="staff-row"><div><div class="name">${escapeHtml(r.name)}</div><div class="sub">${formatHM(r.hours)} · exact ${nf.format(r.exact)}</div>${cashChips(r)}</div><div class="share">${euroNf.format(r.euros)}</div></div>`).join('')}
        </div>
        <p class="note" style="margin-top:10px">Whole-euro shares add up to ${euroNf.format(sum)}.${leftover ? ` Coins left over: ${nf.format(leftover)}.` : ''}${leftLine} ${useStock ? 'Notes come from the cash you counted.' : 'Note counts are a suggestion until the cash is counted with Bills.'}</p>`;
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
    rememberMonthStaff();
    const lines = ['type,date,amount,name,hours,denom,month'];
    for (const e of [...entries].sort((a, b) => a.date.localeCompare(b.date) || (a.at || 0) - (b.at || 0))) {
      lines.push(['income', e.date, e.amount.toFixed(2), '', '', e.denom || '', ''].map(csvEscape).join(','));
    }
    for (const [ym, list] of Object.entries(staffByMonth)) {
      for (const s of list) {
        lines.push(['staff', '', '', s.name, String(s.hours), '', ym].map(csvEscape).join(','));
      }
    }
    download(`zg-trinkgeld-${todayISO()}.csv`, lines.join('\n'), 'text/csv');
  }

  function exportJson() {
    download(
      `zg-income-backup-${todayISO()}.json`,
      JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), entries, staff, staffByMonth, splitMonth, presets, cashCounts }, null, 2),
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
        const month = hasHeader ? String(r[idx('month', 6)] || '') : '';
        nextStaff.push({ name, hours: parseHours(hours), month });
      } else {
        const date = r[idx('date', hasHeader ? 1 : 0)];
        const amount = r[idx('amount', hasHeader ? 2 : 1)];
        const denom = hasHeader ? Number(r[idx('denom', 5)]) : NaN;
        nextEntries.push({ date, amount: parseAmount(amount), denom });
      }
    }
    return { entries: validateEntries(nextEntries), staff: nextStaff };
  }

  function applyImport(nextEntries, nextStaff, nextPresets, nextCash) {
    if (!nextEntries.length && !nextStaff.length) {
      alert('Import failed: no valid entries or staff found.');
      return;
    }
    const prev = snapshot();
    entries = nextEntries;
    staffByMonth = {};
    for (const s of nextStaff) {
      const ym = typeof s.month === 'string' && /^\d{4}-\d{2}$/.test(s.month) ? s.month : splitMonth || monthKey();
      const person = validateStaff([s])[0];
      if (!person) continue;
      staffByMonth[ym] = staffByMonth[ym] || [];
      staffByMonth[ym].push(person);
    }
    staff = validateStaff(staffByMonth[splitMonth] || []);
    cashCounts = nextCash ? cleanCounts(nextCash) : emptyCounts();
    syncCashCounts();
    if (Array.isArray(nextPresets)) presets = nextPresets.filter((n) => typeof n === 'string');
    for (const list of Object.values(staffByMonth)) {
      for (const s of list) rememberPreset(s.name);
    }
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
            const importedStaff = obj.staffByMonth && typeof obj.staffByMonth === 'object'
              ? Object.entries(obj.staffByMonth).flatMap(([ym, list]) => validateStaff(list).map((s) => ({ ...s, month: ym })))
              : validateStaff(obj.staff).map((s) => ({ ...s, month: obj.splitMonth || monthKey() }));
            applyImport(validateEntries(obj.entries), importedStaff, obj.presets, obj.cashCounts);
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

    $('modeKeypad').addEventListener('click', () => setInputMode('keypad'));
    $('modeBills').addEventListener('click', () => setInputMode('bills'));
    $('billpad').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-bill]');
      if (!btn) return;
      addBill(Number(btn.dataset.bill));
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
      if (ev.key === 'Enter' && logActive && !editing && inputMode === 'keypad') addIncome();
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
      if (e.denom && Math.round(e.amount * 100) !== e.denom) {
        bumpCash(e.denom, -1);
        delete e.denom;
      }
      syncCashCounts();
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

    $('monthRow').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-month]');
      if (!btn) return;
      setSplitMonth(btn.dataset.month);
      persist();
      render();
    });

    $('btnClearStaff').addEventListener('click', () => {
      if (!staff.length) return;
      if (!confirm(`Clear staff for ${monthLabel(splitMonth)}?`)) return;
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
      cashCounts = emptyCounts();
      syncCashCounts();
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
    const euroSplit = computeEuroShares(
      [{ id: '1', name: 'A', hours: 8 }, { id: '2', name: 'B', hours: 6.5 }, { id: '3', name: 'C', hours: 5 }],
      [{ id: 'e1', date: '2026-12-31', amount: 42.5 }, { id: 'e2', date: '2026-12-31', amount: 38.2 }, { id: 'e3', date: '2026-12-31', amount: 51.75 }, { id: 'e4', date: '2026-12-31', amount: 47.1 }]
    );
    tests.push(['euro shares are whole', euroSplit.rows.every((r) => Number.isInteger(r.euros))]);
    tests.push(['euro shares plus coins equal bills', approx(euroSplit.rows.reduce((a, r) => a + r.euros, 0) + euroSplit.leftover, 179.55)]);
    const failed = tests.filter((t) => !t[1]);
    if (failed.length) console.warn('Self-tests failed', failed);
    else console.log('Self-tests passed', tests.length);
  }

  initTheme();
  $('dateInput').value = todayISO();
  splitMonth = monthKey();
  load();
  bind();
  setInputMode('keypad');
  render();
  runSelfTests();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  window.ZG = { parseAmount, parseHours, computeShares, computeEuroShares, payoutRows, greedyCounts, formatHM, load, persist };
})();
