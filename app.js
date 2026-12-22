(() => {
  'use strict';

  const STORAGE_KEY = 'overtimeTrackerIosDataV1';
  const BACKUP_KEY = STORAGE_KEY + ':bak';
  const SNAPSHOT_KEY = STORAGE_KEY + ':snapshots';
  const LAST_BACKUP_KEY = STORAGE_KEY + ':lastBackupAt';
  const BACKUP_REMINDER_KEY = STORAGE_KEY + ':lastBackupReminderAt';
  const APP_VERSION = '2.0.0';
  const BATCH_LIMIT = 100;
  const BACKUP_REMINDER_DAYS = 30;
  const TYPE_NAMES = ['工作日', '休息日', '节假日'];
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  let state;
  let ui;
  let stateNotice = null;
  let toastTimer = null;
  let confirmState = null;
  let tickCount = 0;

  function freshRecordSheet() {
    return { open: false, mode: 'new', editingId: null, selectedType: 0, endDayOffset: 0 };
  }
  let recordSheet = freshRecordSheet();
  let batchSheet = { selectedType: 0 };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ESC_MAP[char]);
  const pad = (value) => String(value).padStart(2, '0');

  // ---------------------------------------------------------------------------
  // Dates, numbers, formatting
  // ---------------------------------------------------------------------------

  function isoLocal(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function parseLocal(value) {
    if (typeof value !== 'string') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6] || 0);
    const d = new Date(year, month - 1, day, hour, minute, second, 0);
    if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day || d.getHours() !== hour || d.getMinutes() !== minute) return null;
    return d;
  }

  function dateInputValue(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function parseDateInput(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const date = new Date(y, mo - 1, d, 0, 0, 0, 0);
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
    return date;
  }

  function parseTimeInput(value) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim().replace('：', ':'));
    if (!m) return null;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h > 23 || mi > 59) return null;
    return { h, m: mi };
  }

  function timeInputValue(date) {
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function timeLabel(date) {
    return timeInputValue(date);
  }

  function daysBetween(start, end) {
    const a = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
    const b = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
    return Math.round((b - a) / 86400000);
  }

  function makeDate(year, month, day, hour, minute) {
    return new Date(year, month - 1, day, hour || 0, minute || 0, 0, 0);
  }

  function uid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID().replace(/-/g, '');
    return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function formatNumber(value, decimals = 2) {
    const text = Number(value).toFixed(decimals).replace(/\.?0+$/, '');
    return text === '' ? '0' : text;
  }

  function formatMoney(value) {
    return '¥' + Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function formatCompactHours(minutes) {
    if (!minutes || minutes <= 0) return '0';
    const raw = minutes / 60;
    if (raw < 0.05) return '<0.1';
    return formatNumber(Math.round((raw + Number.EPSILON) * 10) / 10, 1);
  }

  function formatHoursShort(minutes) {
    if (!minutes || minutes <= 0) return '0h';
    if (minutes < 60) return minutes + ' 分钟';
    return formatCompactHours(minutes) + 'h';
  }

  function formatDuration(minutes) {
    if (!minutes || minutes <= 0) return '0 分钟';
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return rest + ' 分钟';
    if (rest === 0) return hours + ' 小时';
    return hours + ' 小时 ' + rest + ' 分';
  }

  function weekdayName(date) {
    return WEEKDAYS[date.getDay()];
  }

  function formatDateLong(date) {
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${weekdayName(date)}`;
  }

  function formatTopDate(date) {
    const hour = date.getHours();
    let greeting = '晚上好';
    if (hour < 5) greeting = '夜深了';
    else if (hour < 9) greeting = '早上好';
    else if (hour < 12) greeting = '上午好';
    else if (hour < 14) greeting = '中午好';
    else if (hour < 18) greeting = '下午好';
    return `${greeting} · ${date.getMonth() + 1}月${date.getDate()}日 ${weekdayName(date)} ${timeLabel(date)}`;
  }

  function formatSnapshotTime(iso) {
    const date = iso ? new Date(iso) : null;
    if (!date || isNaN(date.getTime())) return '未知时间';
    return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function fileStamp(date) {
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  }

  function readLocalTimestamp(key) {
    try {
      const value = Number(localStorage.getItem(key));
      return Number.isFinite(value) && value > 0 ? value : 0;
    } catch (error) { return 0; }
  }

  function writeLocalTimestamp(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (error) { /* reminder metadata is optional */ }
  }

  function formatBackupAge(now = Date.now()) {
    const last = readLocalTimestamp(LAST_BACKUP_KEY);
    if (!last) return '从未备份';
    const days = Math.floor(Math.max(0, now - last) / 86400000);
    return days <= 0 ? '今天' : `${days} 天前`;
  }

  function isBackupOverdue(now = Date.now()) {
    const last = readLocalTimestamp(LAST_BACKUP_KEY);
    return !last || now - last > BACKUP_REMINDER_DAYS * 86400000;
  }

  function shouldRemindBackup(now = Date.now()) {
    if (!state || state.records.length === 0 || !isBackupOverdue(now)) return false;
    const remindedAt = readLocalTimestamp(BACKUP_REMINDER_KEY);
    return !remindedAt || now - remindedAt >= BACKUP_REMINDER_DAYS * 86400000;
  }

  function markBackupReminderShown(now = Date.now()) {
    writeLocalTimestamp(BACKUP_REMINDER_KEY, now);
  }

  function recordBackupSuccess(now = Date.now()) {
    writeLocalTimestamp(LAST_BACKUP_KEY, now);
    writeLocalTimestamp(BACKUP_REMINDER_KEY, now);
  }

  function clearBackupMeta() {
    try {
      localStorage.removeItem(LAST_BACKUP_KEY);
      localStorage.removeItem(BACKUP_REMINDER_KEY);
    } catch (error) { /* ignore optional metadata */ }
  }

  function niceMaxMinutes(maxMinutes) {
    const hours = maxMinutes / 60;
    const steps = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 30, 40, 50, 60, 80, 100, 120, 160, 200, 300, 400, 500];
    let step = steps[steps.length - 1];
    for (let i = 0; i < steps.length; i++) {
      if (steps[i] * 3 >= hours) { step = steps[i]; break; }
    }
    let ceiling = Math.ceil(hours / step) * step;
    if (ceiling < step) ceiling = step;
    return Math.ceil(ceiling * 60);
  }

  // ---------------------------------------------------------------------------
  // Domain rules (kept independent of the DOM so they can be unit-checked)
  // ---------------------------------------------------------------------------

  function typeName(type) {
    return TYPE_NAMES[type] || TYPE_NAMES[0];
  }

  function recommendedType(date) {
    const day = date.getDay();
    return day === 0 || day === 6 ? 1 : 0;
  }

  function defaultSettings() {
    return { hourlyRate: 0, workdayMultiplier: 1.5, restDayMultiplier: 2, holidayMultiplier: 3, discardUnderHalfHour: false };
  }

  function defaultState() {
    return { version: 1, settings: defaultSettings(), records: [] };
  }

  function field(obj, lower, upper) {
    if (obj[lower] !== undefined && obj[lower] !== null) return obj[lower];
    return obj[upper];
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const settingsRaw = raw.settings || raw.Settings;
    const recordsRaw = raw.records || raw.Records;
    if (!settingsRaw || typeof settingsRaw !== 'object' || Array.isArray(settingsRaw) || !Array.isArray(recordsRaw)) return null;

    const out = defaultState();
    const bounded = (value, fallback, min, max) => {
      const n = Number(value);
      if (!isFinite(n)) return fallback;
      return Math.min(max, Math.max(min, n));
    };
    out.settings.hourlyRate = bounded(field(settingsRaw, 'hourlyRate', 'HourlyRate'), 0, 0, 1000000);
    out.settings.workdayMultiplier = bounded(field(settingsRaw, 'workdayMultiplier', 'WorkdayMultiplier'), 1.5, 0, 20);
    out.settings.restDayMultiplier = bounded(field(settingsRaw, 'restDayMultiplier', 'RestDayMultiplier'), 2, 0, 20);
    out.settings.holidayMultiplier = bounded(field(settingsRaw, 'holidayMultiplier', 'HolidayMultiplier'), 3, 0, 20);
    const discardFlag = field(settingsRaw, 'discardUnderHalfHour', 'DiscardUnderHalfHour');
    out.settings.discardUnderHalfHour = discardFlag === true || discardFlag === 'true' || discardFlag === 1 || discardFlag === '1';

    const ids = new Set();
    for (const r of recordsRaw) {
      if (!r || typeof r !== 'object') continue;
      const s = parseLocal(field(r, 'start', 'Start'));
      const e = parseLocal(field(r, 'end', 'End'));
      if (!s || !e || e <= s) continue;
      const rawMinutes = Math.round((e - s) / 60000);
      const breakMinutes = Math.floor(Number(field(r, 'breakMinutes', 'BreakMinutes')) || 0);
      if (breakMinutes < 0 || breakMinutes >= rawMinutes) continue;
      const type = Number(field(r, 'type', 'Type'));
      if (type !== 0 && type !== 1 && type !== 2) continue;
      let id = String(field(r, 'id', 'Id') || '').trim();
      if (!id || ids.has(id)) id = uid();
      ids.add(id);
      const titleRaw = field(r, 'title', 'Title');
      const noteRaw = field(r, 'note', 'Note');
      const created = parseLocal(field(r, 'createdAt', 'CreatedAt'));
      const updated = parseLocal(field(r, 'updatedAt', 'UpdatedAt'));
      out.records.push({
        id,
        start: isoLocal(s),
        end: isoLocal(e),
        breakMinutes,
        type,
        title: titleRaw == null ? '' : String(titleRaw).slice(0, 80),
        note: noteRaw == null ? '' : String(noteRaw).slice(0, 500),
        createdAt: created ? isoLocal(created) : isoLocal(s),
        updatedAt: updated ? isoLocal(updated) : isoLocal(created || s)
      });
    }
    return out;
  }

  function recordMinutes(record) {
    const s = parseLocal(record.start);
    const e = parseLocal(record.end);
    if (!s || !e) return 0;
    return Math.max(0, Math.round((e - s) / 60000) - (record.breakMinutes || 0));
  }

  // "不足半小时部分舍去" applies to each record after the break is deducted:
  // 20 → 0, 45 → 30, 80 → 60, 130 → 120 minutes. When off, countedMinutes === recordMinutes.
  function countedMinutes(record, settings = state.settings) {
    const actual = recordMinutes(record);
    if (!settings || !settings.discardUnderHalfHour) return actual;
    return Math.floor(actual / 30) * 30;
  }

  function multiplierFor(settings, type) {
    if (type === 1) return settings.restDayMultiplier;
    if (type === 2) return settings.holidayMultiplier;
    return settings.workdayMultiplier;
  }

  function calcPay(record, settings = state.settings) {
    if (!settings || !(settings.hourlyRate > 0)) return 0;
    return round2(settings.hourlyRate * (countedMinutes(record, settings) / 60) * multiplierFor(settings, record.type));
  }

  function sortNewest(records) {
    return records.slice().sort((a, b) => {
      const byStart = parseLocal(b.start) - parseLocal(a.start);
      if (byStart !== 0) return byStart;
      return (b.id || '').localeCompare(a.id || '');
    });
  }

  function summarizeMonth(year, month) {
    const result = { year, month, count: 0, totalMinutes: 0, workdayMinutes: 0, restDayMinutes: 0, holidayMinutes: 0, totalPay: 0, workdayPay: 0, restDayPay: 0, holidayPay: 0, longest: null, averageMinutes: 0, records: [] };
    for (const record of state.records) {
      const s = parseLocal(record.start);
      if (!s || s.getFullYear() !== year || s.getMonth() + 1 !== month) continue;
      result.records.push(record);
      result.count++;
      const minutes = countedMinutes(record, state.settings);
      const pay = calcPay(record);
      result.totalMinutes += minutes;
      result.totalPay = round2(result.totalPay + pay);
      if (record.type === 1) { result.restDayMinutes += minutes; result.restDayPay = round2(result.restDayPay + pay); }
      else if (record.type === 2) { result.holidayMinutes += minutes; result.holidayPay = round2(result.holidayPay + pay); }
      else { result.workdayMinutes += minutes; result.workdayPay = round2(result.workdayPay + pay); }
      if (!result.longest || minutes > countedMinutes(result.longest, state.settings)) result.longest = record;
    }
    result.averageMinutes = result.count ? result.totalMinutes / result.count : 0;
    result.records = sortNewest(result.records);
    return result;
  }

  function summarizeYearPay(year) {
    const summary = { year, totalCount: 0, totalMinutes: 0, workdayMinutes: 0, restDayMinutes: 0, holidayMinutes: 0, workdayPay: 0, restDayPay: 0, holidayPay: 0, totalPay: 0, months: [] };
    const buckets = {};
    for (const record of state.records) {
      const s = parseLocal(record.start);
      if (!s || s.getFullYear() !== year) continue;
      const month = s.getMonth() + 1;
      if (!buckets[month]) buckets[month] = { year, month, count: 0, totalMinutes: 0, workdayMinutes: 0, restDayMinutes: 0, holidayMinutes: 0, workdayPay: 0, restDayPay: 0, holidayPay: 0, totalPay: 0 };
      const bucket = buckets[month];
      const minutes = countedMinutes(record, state.settings);
      const pay = calcPay(record);
      bucket.count++;
      bucket.totalMinutes += minutes;
      bucket.totalPay = round2(bucket.totalPay + pay);
      summary.totalCount++;
      summary.totalMinutes += minutes;
      summary.totalPay = round2(summary.totalPay + pay);
      if (record.type === 1) {
        bucket.restDayMinutes += minutes; summary.restDayMinutes += minutes;
        bucket.restDayPay = round2(bucket.restDayPay + pay); summary.restDayPay = round2(summary.restDayPay + pay);
      } else if (record.type === 2) {
        bucket.holidayMinutes += minutes; summary.holidayMinutes += minutes;
        bucket.holidayPay = round2(bucket.holidayPay + pay); summary.holidayPay = round2(summary.holidayPay + pay);
      } else {
        bucket.workdayMinutes += minutes; summary.workdayMinutes += minutes;
        bucket.workdayPay = round2(bucket.workdayPay + pay); summary.workdayPay = round2(summary.workdayPay + pay);
      }
    }
    for (let m = 1; m <= 12; m++) if (buckets[m]) summary.months.push(buckets[m]);
    return summary;
  }

  function getYearBounds() {
    const current = new Date().getFullYear();
    let minYear = current;
    let maxYear = current;
    for (const record of state.records) {
      const s = parseLocal(record.start);
      if (!s) continue;
      if (s.getFullYear() < minYear) minYear = s.getFullYear();
      if (s.getFullYear() > maxYear) maxYear = s.getFullYear();
    }
    return { minYear, maxYear };
  }

  function getFilteredRecords() {
    let list = sortNewest(state.records);
    if (ui.records.month !== 'all') {
      const [y, m] = ui.records.month.split('-').map(Number);
      list = list.filter((record) => {
        const s = parseLocal(record.start);
        return s && s.getFullYear() === y && s.getMonth() + 1 === m;
      });
    }
    if (ui.records.type !== 'all') list = list.filter((record) => String(record.type) === ui.records.type);
    const query = ui.records.search.trim().toLowerCase();
    if (query) list = list.filter((record) => ((record.title || '') + '\n' + (record.note || '')).toLowerCase().includes(query));
    return list;
  }

  function recordRangeLabel(record) {
    const s = parseLocal(record.start);
    const e = parseLocal(record.end);
    if (!s || !e) return '';
    const span = daysBetween(s, e);
    const prefix = span === 1 ? '次日' : (span > 1 ? `第${span + 1}天` : '');
    return `${timeLabel(s)} – ${prefix}${timeInputValue(e)}`;
  }

  function dateBadgeHtml(date) {
    return `<span class="date-badge"><span class="date-top"><span class="day">${pad(date.getDate())}</span><span class="weekday">${weekdayName(date)}</span></span><span class="month">${date.getMonth() + 1}月</span></span>`;
  }

  function monthCalendar(year, month, records) {
    const daysInMonth = new Date(year, month, 0).getDate();
    const firstWeekday = new Date(year, month - 1, 1).getDay();
    const leading = (firstWeekday + 6) % 7; // Monday-first grid
    const marks = new Map();
    for (const record of records) {
      const s = parseLocal(record.start);
      if (!s || s.getFullYear() !== year || s.getMonth() + 1 !== month) continue;
      const day = s.getDate();
      if (!marks.has(day)) marks.set(day, new Set());
      marks.get(day).add(record.type);
    }
    const today = new Date();
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const parts = [];
    for (let i = 0; i < leading; i++) parts.push('<span class="cal-blank" aria-hidden="true"></span>');
    let markedDays = 0;
    for (let day = 1; day <= daysInMonth; day++) {
      const date = new Date(year, month - 1, day);
      const types = marks.get(day);
      const hasRecord = !!types && types.size > 0;
      if (hasRecord) markedDays++;
      const isToday = date.getTime() === todayStart.getTime();
      const isFuture = date.getTime() > todayStart.getTime();
      const dots = hasRecord ? [0, 1, 2].filter((type) => types.has(type)).map((type) => `<span class="cal-dot t-${type}"></span>`).join('') : '';
      parts.push(`<span class="cal-day${hasRecord ? ' has-record' : ''}${isToday ? ' is-today' : ''}${isFuture ? ' is-future' : ''}" role="img" data-day="${day}"${hasRecord ? ' data-has-record="true"' : ''} aria-label="${month}月${day}日 ${weekdayName(date)}${hasRecord ? '，有加班记录' : ''}"><span class="cal-num">${day}</span><span class="cal-dots" aria-hidden="true">${dots}</span></span>`);
    }
    while (parts.length % 7 !== 0) parts.push('<span class="cal-blank" aria-hidden="true"></span>');
    return { html: parts.join(''), markedDays };
  }

  // ---------------------------------------------------------------------------
  // Persistence: primary, previous-state backup and manual/auto snapshots
  // ---------------------------------------------------------------------------

  function loadState() {
    stateNotice = null;
    let primary = null;
    try { primary = localStorage.getItem(STORAGE_KEY); }
    catch (error) { stateNotice = '浏览器禁用了本地存储，记录可能无法保存。'; return defaultState(); }
    const readBackup = () => {
      try {
        const raw = localStorage.getItem(BACKUP_KEY);
        if (!raw) return null;
        const parsed = normalizeState(JSON.parse(raw));
        return parsed || null;
      } catch (error) { return null; }
    };
    if (primary) {
      try {
        const parsed = normalizeState(JSON.parse(primary));
        if (parsed) return parsed;
      } catch (error) { /* fall through to backup */ }
      const backup = readBackup();
      if (backup) {
        stateNotice = '主数据无法读取，已从上次自动备份恢复。';
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(backup)); } catch (error) {}
        return backup;
      }
      stateNotice = '数据无法读取，已使用空白数据启动；旧数据仍保留在浏览器存储中。';
      return defaultState();
    }
    const backup = readBackup();
    if (backup) {
      stateNotice = '没有找到主数据，已从上次自动备份恢复。';
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(backup)); } catch (error) {}
      return backup;
    }
    return defaultState();
  }

  function saveState() {
    try {
      const old = localStorage.getItem(STORAGE_KEY);
      if (old) localStorage.setItem(BACKUP_KEY, old);
      else localStorage.removeItem(BACKUP_KEY);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (error) {
      showToast('保存失败：设备存储空间可能已满');
      return false;
    }
  }

  function readSnapshots() {
    try {
      const list = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || '[]');
      if (!Array.isArray(list)) return [];
      return list.filter((item) => item && item.data).slice(-4);
    } catch (error) { return []; }
  }

  function makeSnapshot(reason) {
    try {
      const list = readSnapshots();
      list.push({ at: new Date().toISOString(), reason: reason || '自动备份', data: JSON.parse(JSON.stringify(state)) });
      while (list.length > 4) list.shift();
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(list));
    } catch (error) { /* a missing snapshot must never break the main action */ }
  }

  // ---------------------------------------------------------------------------
  // Rendering: overview
  // ---------------------------------------------------------------------------

  function statValueClass(text) {
    if (text.length > 12) return ' is-tiny';
    if (text.length > 9) return ' is-small';
    return '';
  }

  function miniRecordHtml(record) {
    const s = parseLocal(record.start);
    const title = (record.title || '').trim();
    return `<button class="mini-record" type="button" data-action="edit-record" data-id="${esc(record.id)}" aria-label="编辑 ${esc(title || '未填写事项')}">
      ${dateBadgeHtml(s)}
      <span class="mini-main"><span class="mini-title ${title ? '' : 'is-empty'}">${esc(title || '未填写事项')}</span><span class="mini-meta">${typeName(record.type)} · ${esc(recordRangeLabel(record))}</span></span>
      <span class="mini-hours">${formatHoursShort(countedMinutes(record))}</span>
    </button>`;
  }

  function renderOverview() {
    const now = new Date();
    const year = ui.overview.year;
    const month = ui.overview.month;
    const summary = summarizeMonth(year, month);
    const settings = state.settings;
    const hasRate = settings.hourlyRate > 0;
    const selectedKey = year * 12 + (month - 1);
    const currentKey = now.getFullYear() * 12 + now.getMonth();
    const isCurrent = selectedKey === currentKey;
    const payText = hasRate ? formatMoney(summary.totalPay) : '—';
    const payValueClass = hasRate ? statValueClass(payText) : '';
    const totalText = formatCompactHours(summary.totalMinutes);
    const longestText = summary.longest ? formatCompactHours(countedMinutes(summary.longest)) : '0';
    const longestSub = summary.longest ? `${parseLocal(summary.longest.start).getMonth() + 1}月${parseLocal(summary.longest.start).getDate()}日 · ${typeName(summary.longest.type)}` : '记录后自动统计';
    const countSub = summary.count === 0 ? '还没有加班记录' : `平均每次 ${formatNumber(summary.averageMinutes / 60, 1)} 小时`;
    const paySub = hasRate ? `按小时基数 ¥${formatNumber(settings.hourlyRate)} 估算` : '设置时薪后自动估算';
    const sub = summary.count === 0 ? (isCurrent ? '这个月还没有记录，现在开始也不迟。' : '这个月没有留下加班记录，挺好。') : '每一笔记录，都是认真生活的证明。';

    const recent = summary.records.slice(0, 3);
    const recentHtml = recent.length
      ? `<div class="mini-list">${recent.map(miniRecordHtml).join('')}</div>`
      : `<div class="mini-empty"><span class="mini-empty-icon">${icon('clock')}</span><span class="mini-empty-title">这个月还没有记录</span><span class="mini-empty-text">点右上角「记一笔」开始记录</span></div>`;
    const calendar = monthCalendar(year, month, summary.records);
    const lastBackup = readLocalTimestamp(LAST_BACKUP_KEY);
    const backupReminder = shouldRemindBackup(now.getTime());
    const backupBannerHtml = backupReminder
      ? `<button class="backup-banner" type="button" data-action="go-backup">
          <span class="backup-banner-icon">${icon('cloud')}</span>
          <span class="backup-banner-copy"><span class="backup-banner-title">${lastBackup ? '距离上次备份已超过 30 天' : '还没有备份过数据'}</span><span class="backup-banner-sub">${lastBackup ? '建议现在重新导出 JSON 备份，保护好你的记录。' : '换手机或清理浏览器数据会丢失记录，建议现在备份。'}</span></span>
          <span class="backup-banner-cta">去备份</span>
        </button>`
      : '';

    const trendMonths = [];
    let trendTotal = 0;
    let maxMinutes = 0;
    for (let i = 5; i >= 0; i--) {
      const cursor = new Date(year, month - 1 - i, 1);
      const monthSummary = summarizeMonth(cursor.getFullYear(), cursor.getMonth() + 1);
      trendMonths.push({ label: (cursor.getMonth() + 1) + '月', minutes: monthSummary.totalMinutes });
      trendTotal += monthSummary.totalMinutes;
      maxMinutes = Math.max(maxMinutes, monthSummary.totalMinutes);
    }
    let trendHtml;
    if (trendTotal === 0) {
      trendHtml = `<div class="chart-empty"><div class="chart-empty-title">还没有加班数据</div><div class="chart-empty-sub">记录之后，这里会生长出你的月度趋势</div></div>`;
    } else {
      const niceMax = niceMaxMinutes(maxMinutes);
      trendHtml = `<div class="trend-chart" role="img" aria-label="近 6 个月加班时长趋势">` + trendMonths.map((item, index) => {
        const bar = item.minutes > 0
          ? `<div class="trend-bar" style="height:${Math.max(4, Math.min(100, Math.round(item.minutes / niceMax * 100)))}%"><span class="trend-val">${formatCompactHours(item.minutes)}</span></div>`
          : `<span class="trend-zero"></span>`;
        return `<div class="trend-col ${index === 5 ? 'is-current' : ''}"><div class="trend-track">${bar}</div><span class="trend-label">${item.label}</span></div>`;
      }).join('') + `</div>`;
    }

    const distRows = [
      { name: '工作日', cls: 'c-work', minutes: summary.workdayMinutes },
      { name: '休息日', cls: 'c-rest', minutes: summary.restDayMinutes },
      { name: '节假日', cls: 'c-holiday', minutes: summary.holidayMinutes }
    ].map((item) => {
      const percent = summary.totalMinutes > 0 ? Math.round(item.minutes * 100 / summary.totalMinutes) : 0;
      return `<div class="dist-row"><span class="dist-label">${item.name}</span><span class="dist-track"><span class="dist-fill ${item.cls}" style="display:block;width:${percent}%"></span></span><span class="dist-share">${percent}%</span><span class="dist-value ${item.minutes === 0 ? 'is-zero' : ''}">${formatHoursShort(item.minutes)}</span></div>`;
    }).join('');

    $('#view-overview').innerHTML = `<div class="view-inner">
      <div class="hero">
        <p class="eyebrow">月度总览</p>
        <h1>${month}月加班概览</h1>
        <p class="page-sub">${sub}</p>
      </div>
      <div class="month-toolbar">
        <div class="month-switch">
          <button class="switch-btn" type="button" data-action="overview-prev-month" aria-label="上个月">‹</button>
          <span class="month-label">${year}年${month}月</span>
          <button class="switch-btn" type="button" data-action="overview-next-month" aria-label="下个月" ${selectedKey >= currentKey ? 'disabled' : ''}>›</button>
        </div>
        <button class="btn btn-primary btn-add" type="button" data-action="add-record">${icon('plus')}记一笔</button>
      </div>
      ${isCurrent ? '' : `<div class="return-row"><button class="link-btn" type="button" data-action="overview-today">回到本月</button></div>`}
      ${backupBannerHtml}
      <div class="stat-grid">
        <div class="stat-card"><div class="stat-label">本月加班时长</div><div class="stat-value-row"><span class="stat-value${statValueClass(totalText)}">${totalText}</span><span class="stat-unit">小时</span></div><div class="stat-sub">共 ${summary.count} 笔加班记录</div><span class="stat-badge is-time">时</span></div>
        <div class="stat-card"><div class="stat-label">加班次数</div><div class="stat-value-row"><span class="stat-value">${summary.count}</span><span class="stat-unit">次</span></div><div class="stat-sub">${countSub}</div><span class="stat-badge is-count">次</span></div>
        <div class="stat-card"><div class="stat-label">最长单次</div><div class="stat-value-row"><span class="stat-value${statValueClass(longestText)}">${longestText}</span><span class="stat-unit">小时</span></div><div class="stat-sub">${longestSub}</div><span class="stat-badge is-longest">最</span></div>
        <button class="stat-card is-pay-link" type="button" data-action="go-pay" aria-label="查看月度加班费汇总"><div class="stat-label">预计加班费</div><div class="stat-value-row"><span class="stat-value${payValueClass}">${payText}</span></div><div class="stat-sub">${paySub}</div><span class="stat-badge is-pay">薪</span></button>
      </div>
      <div class="card calendar-card">
        <div class="card-head calendar-head">
          <div><p class="card-title">加班日历</p><p class="card-note">${calendar.markedDays ? `本月 ${calendar.markedDays} 天有加班记录` : '本月暂无加班记录'}</p></div>
          <button class="link-btn" type="button" data-action="open-batch-sheet">${icon('plus')}批量补记</button>
        </div>
        <div class="calendar-weekdays" aria-hidden="true"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>
        <div class="calendar-grid" role="group" aria-label="${year}年${month}月加班日历">${calendar.html}</div>
        <div class="calendar-legend" aria-hidden="true"><span><span class="cal-dot t-0"></span>工作日</span><span><span class="cal-dot t-1"></span>休息日</span><span><span class="cal-dot t-2"></span>节假日</span></div>
      </div>
      <div class="card">
        <div class="card-head" style="margin-bottom:2px">
          <div><p class="card-title">最近记录</p><p class="card-note">${isCurrent ? '本月最新的几笔' : `${month}月最新的几笔`}</p></div>
          <button class="link-btn" type="button" data-action="go-records-month" data-year="${year}" data-month="${month}">全部记录 ${icon('right')}</button>
        </div>
        ${recentHtml}
      </div>
      <div class="card">
        <div class="card-head"><div><p class="card-title">近 6 个月趋势</p><p class="card-note">每月加班时长 · 单位：小时</p></div><span class="card-side-note">6 个月合计 ${formatCompactHours(trendTotal)} 小时</span></div>
        ${trendHtml}
      </div>
      <div class="card">
        <div class="card-head"><div><p class="card-title">类型构成</p><p class="card-note">按加班类型统计这个月的时长</p></div><span class="card-side-note">${summary.totalMinutes === 0 ? '暂无数据' : '合计 ' + formatCompactHours(summary.totalMinutes) + ' 小时'}</span></div>
        <div class="dist-list">${distRows}</div>
      </div>
    </div>`;
    if (backupReminder) markBackupReminderShown(now.getTime());
  }

  // ---------------------------------------------------------------------------
  // Rendering: records
  // ---------------------------------------------------------------------------

  function monthOptionsHtml() {
    const months = new Map();
    const now = new Date();
    months.set(`${now.getFullYear()}-${pad(now.getMonth() + 1)}`, { year: now.getFullYear(), month: now.getMonth() + 1 });
    for (const record of state.records) {
      const s = parseLocal(record.start);
      if (s) months.set(`${s.getFullYear()}-${pad(s.getMonth() + 1)}`, { year: s.getFullYear(), month: s.getMonth() + 1 });
    }
    if (ui.records.month !== 'all') {
      const [y, m] = ui.records.month.split('-').map(Number);
      if (y && m) months.set(ui.records.month, { year: y, month: m });
    }
    const sorted = Array.from(months.values()).sort((a, b) => (b.year - a.year) || (b.month - a.month));
    return `<option value="all" ${ui.records.month === 'all' ? 'selected' : ''}>全部月份</option>` + sorted.map((item) => {
      const value = `${item.year}-${pad(item.month)}`;
      return `<option value="${value}" ${ui.records.month === value ? 'selected' : ''}>${item.year}年${item.month}月</option>`;
    }).join('');
  }

  function typeFilterOptionsHtml() {
    const options = [['all', '全部类型'], ['0', '工作日'], ['1', '休息日'], ['2', '节假日']];
    return options.map(([value, label]) => `<option value="${value}" ${ui.records.type === value ? 'selected' : ''}>${label}</option>`).join('');
  }

  function recordCardHtml(record) {
    const s = parseLocal(record.start);
    const title = (record.title || '').trim();
    const actualMinutes = recordMinutes(record);
    const minutes = countedMinutes(record);
    const rounded = minutes !== actualMinutes;
    const payHtml = state.settings.hourlyRate > 0 ? `<span class="record-pay">≈ ${formatMoney(calcPay(record))}</span>` : '';
    const note = (record.note || '').trim();
    const roundedNote = rounded ? `<span class="record-rule">实际 ${formatDuration(actualMinutes)} · 舍去 ${formatDuration(actualMinutes - minutes)}</span>` : '';
    return `<article class="record-card">
      <button class="record-open" type="button" data-action="edit-record" data-id="${esc(record.id)}" aria-label="编辑记录：${esc(title || '未填写事项')}">
        ${dateBadgeHtml(s)}
        <span class="record-info">
          <span class="record-title ${title ? '' : 'is-empty'}">${esc(title || '未填写事项')}</span>
          <span class="record-meta">${typeName(record.type)} · ${esc(recordRangeLabel(record))}</span>
          <span class="record-subline">${rounded ? '计入 ' : ''}${formatDuration(minutes)}${payHtml}</span>
          ${roundedNote}
          ${note ? `<span class="record-note">${esc(note.replace(/\s+/g, ' '))}</span>` : ''}
        </span>
      </button>
      <span class="record-actions">
        <button class="icon-btn" type="button" data-action="edit-record" data-id="${esc(record.id)}" aria-label="编辑这条记录">${icon('edit')}</button>
        <button class="icon-btn is-danger" type="button" data-action="delete-record" data-id="${esc(record.id)}" aria-label="删除这条记录">${icon('trash')}</button>
      </span>
    </article>`;
  }

  function updateRecordsList() {
    const filtered = getFilteredRecords();
    const totalMinutes = filtered.reduce((sum, record) => sum + countedMinutes(record), 0);
    const hasFilter = ui.records.month !== 'all' || ui.records.type !== 'all' || ui.records.search.trim() !== '';
    const summary = $('#recordsSummary');
    if (summary) {
      summary.textContent = filtered.length === 0
        ? (hasFilter ? '没有找到符合条件的记录' : '还没有加班记录，从第一笔开始吧')
        : (hasFilter ? '筛选到 ' : '共 ') + filtered.length + ' 笔记录 · 累计 ' + formatDuration(totalMinutes);
    }
    const list = $('#recordsList');
    const empty = $('#recordsEmpty');
    if (!list || !empty) return;
    if (filtered.length > 0) {
      list.innerHTML = filtered.map(recordCardHtml).join('');
      empty.innerHTML = '';
    } else {
      list.innerHTML = '';
      const any = state.records.length > 0;
      empty.innerHTML = `<div class="empty-state">
        <span class="empty-icon">${icon(any ? 'search' : 'clock')}</span>
        <h2 class="empty-title">${any ? '没有符合条件的记录' : '还没有加班记录'}</h2>
      <p class="empty-text">${any ? '换个筛选条件试试，或者清除全部筛选。' : '点右上角的「记一笔」手动记录。'}</p>
        ${any
          ? `<button class="btn btn-secondary" type="button" data-action="clear-record-filters">清除筛选</button>`
          : `<button class="btn btn-primary" type="button" data-action="add-record">${icon('plus')}记下第一笔</button>`}
      </div>`;
    }
    const exportBtn = $('#view-records [data-action="export-records"]');
    if (exportBtn) exportBtn.disabled = filtered.length === 0;
  }

  function renderRecords() {
    $('#view-records').innerHTML = `<div class="view-inner">
      <div class="hero-row">
        <div class="hero"><p class="eyebrow">工作记录</p><h1>加班记录</h1><p class="page-sub" id="recordsSummary"></p></div>
        <button class="btn btn-secondary btn-sm hero-action" type="button" data-action="export-records" aria-label="导出当前记录 CSV">${icon('download')}导出</button>
      </div>
      <button class="batch-entry-btn" type="button" data-action="open-batch-sheet" aria-label="批量补记多天加班">
        <span class="batch-entry-icon">${icon('calendar')}</span>
        <span class="batch-entry-copy"><span class="batch-entry-title">批量补记</span><span class="batch-entry-sub">一次为多个日期补记相同的加班时间</span></span>
        <span class="batch-entry-arrow">${icon('right')}</span>
      </button>
      <div class="records-tools">
        <div class="filter-row">
          <div class="select-wrap"><select id="filterMonth" class="select" aria-label="按月份筛选">${monthOptionsHtml()}</select></div>
          <div class="select-wrap"><select id="filterType" class="select" aria-label="按加班类型筛选">${typeFilterOptionsHtml()}</select></div>
        </div>
        <div class="search-wrap"><span class="search-icon" aria-hidden="true">${icon('search')}</span><input id="recordSearch" class="input search-input" type="search" placeholder="搜索事项或备注" aria-label="搜索事项或备注" value="${esc(ui.records.search)}" autocomplete="off"></div>
      </div>
      <div id="recordsList" class="record-list"></div>
      <div id="recordsEmpty"></div>
    </div>`;
    updateRecordsList();
  }

  // ---------------------------------------------------------------------------
  // Rendering: monthly pay
  // ---------------------------------------------------------------------------

  function monthPayCardHtml(monthSummary, year, hasRate) {
    const money = (value) => hasRate ? formatMoney(value) : '—';
    const zero = (value) => value === 0;
    const hours = (minutes) => `${formatCompactHours(minutes)}<span class="breakdown-unit">小时</span>`;
    const hoursClass = (minutes) => `breakdown-hours${zero(minutes) ? ' is-zero' : ''}`;
    return `<button class="month-card" type="button" data-action="pay-month-detail" data-month="${monthSummary.month}" aria-label="查看 ${monthSummary.month} 月加班明细">
      <span class="month-card-top"><span class="month-name">${monthSummary.month}月<span class="month-year">${year}年</span></span><span class="month-total ${hasRate ? '' : 'is-none'}">${money(monthSummary.totalPay)}</span></span>
      <span class="month-metrics">${formatCompactHours(monthSummary.totalMinutes)} 小时 · ${monthSummary.count} 次</span>
      <span class="month-breakdown">
        <span class="breakdown-item" data-kind="workday"><span class="breakdown-label">工作日</span><span class="${hoursClass(monthSummary.workdayMinutes)}">${hours(monthSummary.workdayMinutes)}</span><span class="breakdown-value c-work ${zero(monthSummary.workdayPay) ? 'is-zero' : ''}">${money(monthSummary.workdayPay)}</span></span>
        <span class="breakdown-item" data-kind="restday"><span class="breakdown-label">休息日</span><span class="${hoursClass(monthSummary.restDayMinutes)}">${hours(monthSummary.restDayMinutes)}</span><span class="breakdown-value c-rest ${zero(monthSummary.restDayPay) ? 'is-zero' : ''}">${money(monthSummary.restDayPay)}</span></span>
        <span class="breakdown-item" data-kind="holiday"><span class="breakdown-label">节假日</span><span class="${hoursClass(monthSummary.holidayMinutes)}">${hours(monthSummary.holidayMinutes)}</span><span class="breakdown-value c-holiday ${zero(monthSummary.holidayPay) ? 'is-zero' : ''}">${money(monthSummary.holidayPay)}</span></span>
      </span>
      <span class="month-footer">查看 ${monthSummary.month} 月明细 ${icon('right')}</span>
    </button>`;
  }

  function renderPay() {
    const now = new Date();
    const bounds = getYearBounds();
    if (ui.payYear < bounds.minYear) ui.payYear = bounds.minYear;
    if (ui.payYear > bounds.maxYear) ui.payYear = bounds.maxYear;
    const year = ui.payYear;
    const summary = summarizeYearPay(year);
    const settings = state.settings;
    const hasRate = settings.hourlyRate > 0;
    const payText = hasRate ? formatMoney(summary.totalPay) : '—';
    const payClass = hasRate ? statValueClass(payText) : '';
    const currentYear = now.getFullYear();

    const roundNote = settings.discardUnderHalfHour ? ' · 不足半小时部分舍去' : '';
    const rateHtml = hasRate
      ? `<div class="rate-strip"><span class="rate-icon">¥</span><span class="rate-text">当前计薪 · 小时基数 ¥${formatNumber(settings.hourlyRate)} / 小时 · 工作日 ×${formatNumber(settings.workdayMultiplier)} · 休息日 ×${formatNumber(settings.restDayMultiplier)} · 节假日 ×${formatNumber(settings.holidayMultiplier)}${roundNote}</span><button class="btn-link" type="button" data-action="go-settings">修改计薪设置</button></div>`
      : `<div class="rate-strip is-warn"><span class="rate-icon">¥</span><span class="rate-text">尚未设置小时工资基数，填写后才能汇总每月加班费。</span><button class="btn btn-primary btn-sm" type="button" data-action="go-settings">去设置时薪</button></div>`;

    let bodyHtml;
    if (summary.months.length === 0) {
      bodyHtml = `<div class="empty-state">
        <span class="empty-icon is-gold">¥</span>
        <h2 class="empty-title">${year} 年还没有加班记录</h2>
        <p class="empty-text">记一笔加班后，这里会自动按月汇总加班费。</p>
        <button class="btn btn-primary" type="button" data-action="add-record">${icon('plus')}记一笔</button>
      </div>`;
    } else {
      const descending = summary.months.slice().reverse();
      const cards = descending.map((monthSummary) => monthPayCardHtml(monthSummary, year, hasRate)).join('');
      const totalHtml = `<div class="pay-total-card">
        <div><div class="pay-total-kicker">${year} 年 · ${summary.months.length} 个月有记录</div><div class="pay-total-label">全年合计</div><div class="pay-total-meta">${formatCompactHours(summary.totalMinutes)} 小时 · ${summary.totalCount} 次</div></div>
        <div class="pay-total-value ${hasRate ? '' : 'is-none'}">${hasRate ? formatMoney(summary.totalPay) : '—'}</div>
      </div>`;
      bodyHtml = `<div class="monthly-list">${cards}</div>${totalHtml}`;
    }

    $('#view-pay').innerHTML = `<div class="view-inner">
      <div class="hero"><p class="eyebrow">按年汇总</p><h1>月度加班费</h1><p class="page-sub">每一笔都看得清楚，每一个月都有据可循。</p></div>
      <div class="month-toolbar">
        <div class="month-switch">
          <button class="switch-btn" type="button" data-action="pay-prev-year" aria-label="上一年" ${year <= bounds.minYear ? 'disabled' : ''}>‹</button>
          <span class="month-label">${year}年</span>
          <button class="switch-btn" type="button" data-action="pay-next-year" aria-label="下一年" ${year >= bounds.maxYear ? 'disabled' : ''}>›</button>
        </div>
        <button class="btn btn-secondary btn-add" type="button" data-action="export-pay" ${summary.months.length === 0 ? 'disabled' : ''} aria-label="导出本年度月度加班费汇总 CSV">${icon('download')}导出汇总</button>
      </div>
      ${year === currentYear ? '' : `<div class="return-row"><button class="link-btn" type="button" data-action="pay-today">回到今年</button></div>`}
      <div class="pay-main-card"><span class="pay-badge">薪</span><div class="stat-label">年度预计加班费</div><div class="pay-main-value ${payClass}">${payText}</div><div class="stat-sub">${hasRate ? '按当前计薪设置估算' : '设置时薪后自动估算'}</div></div>
      <div class="stat-grid stat-grid-2">
        <div class="stat-card"><div class="stat-label">年度加班时长</div><div class="stat-value-row"><span class="stat-value">${formatCompactHours(summary.totalMinutes)}</span><span class="stat-unit">小时</span></div><div class="stat-sub">${summary.months.length === 0 ? '还没有加班记录' : '共 ' + summary.months.length + ' 个月有记录'}</div><span class="stat-badge is-time">时</span></div>
        <div class="stat-card"><div class="stat-label">年度加班次数</div><div class="stat-value-row"><span class="stat-value">${summary.totalCount}</span><span class="stat-unit">次</span></div><div class="stat-sub">${summary.totalCount === 0 ? '还没有加班记录' : '平均每次 ' + formatNumber((summary.totalCount ? summary.totalMinutes / summary.totalCount : 0) / 60, 1) + ' 小时'}</div><span class="stat-badge is-count">次</span></div>
      </div>
      ${rateHtml}
      ${bodyHtml}
    </div>`;
  }

  // ---------------------------------------------------------------------------
  // Rendering: settings
  // ---------------------------------------------------------------------------

  function settingsCardHtml() {
    const s = state.settings;
    const rateValue = s.hourlyRate > 0 ? formatNumber(s.hourlyRate) : '';
    return `<div class="card settings-card">
      <div class="card-head"><div><p class="card-title">计薪设置</p><p class="card-note">填写小时工资基数与倍率，总览和月度页面会自动估算加班费。结果仅供参考。</p></div></div>
      <form id="settingsForm" novalidate autocomplete="off">
        <div class="form-grid">
          <div class="field span-2"><label class="field-label" for="setHourlyRate">小时工资基数（元/小时）</label><input id="setHourlyRate" class="input" type="text" inputmode="decimal" placeholder="例如 45.00" value="${esc(rateValue)}" autocomplete="off"></div>
          <div class="mult-grid">
            <div class="field"><label class="field-label" for="setWorkday">工作日倍率</label><input id="setWorkday" class="input" type="text" inputmode="decimal" value="${esc(formatNumber(s.workdayMultiplier))}" autocomplete="off"></div>
            <div class="field"><label class="field-label" for="setRest">休息日倍率</label><input id="setRest" class="input" type="text" inputmode="decimal" value="${esc(formatNumber(s.restDayMultiplier))}" autocomplete="off"></div>
            <div class="field"><label class="field-label" for="setHoliday">节假日倍率</label><input id="setHoliday" class="input" type="text" inputmode="decimal" value="${esc(formatNumber(s.holidayMultiplier))}" autocomplete="off"></div>
          </div>
        </div>
        <label class="switch-row" for="setRoundDown">
          <span class="switch-copy">
            <span class="switch-title">不足半小时部分舍去</span>
            <span class="switch-desc">开启后，每条记录按整半小时计入加班：2 小时 20 分计 2 小时，45 分钟计 30 分钟，不足 30 分钟计 0。关闭则按实际分钟计算。</span>
          </span>
          <span class="switch-wrap">
            <input id="setRoundDown" class="switch-input" type="checkbox" ${s.discardUnderHalfHour ? 'checked' : ''}>
            <span class="switch" aria-hidden="true"></span>
          </span>
        </label>
        <p class="settings-preview" id="settingsPreview"></p>
        <p class="form-error" id="settingsError" role="alert"></p>
        <button class="btn btn-primary btn-block settings-save" type="submit">${icon('check')}保存设置</button>
      </form>
    </div>`;
  }

  function renderSettings() {
    const snapshots = readSnapshots();
    const latest = snapshots.length ? snapshots[snapshots.length - 1] : null;
    const snapshotSub = latest ? `最近：${formatSnapshotTime(latest.at)} · ${esc(latest.reason || '自动备份')}` : '暂无自动快照';
    const backupAge = formatBackupAge();
    const hasBackup = !!readLocalTimestamp(LAST_BACKUP_KEY);
    const hasRecords = state.records.length > 0;
    const backupOverdue = hasRecords && isBackupOverdue();
    const backupNote = !hasRecords ? '暂无加班记录' : (!hasBackup ? '还没有备份记录，建议现在备份' : (backupOverdue ? '已超过 30 天，建议重新备份' : '建议每 30 天备份一次'));
    $('#view-settings').innerHTML = `<div class="view-inner">
      <div class="hero"><p class="eyebrow">偏好与数据</p><h1>设置</h1><p class="page-sub">调整计薪方式，管理只属于你的本地数据。</p></div>
      ${settingsCardHtml()}
      <div class="card">
        <div class="card-head"><div><p class="card-title">数据与隐私</p><p class="card-note">不需要账号，也不会连接网络。所有记录只保存在这台设备的浏览器 / App 沙盒里。</p></div></div>
        <div class="backup-status ${backupOverdue ? 'is-due' : ''}">
          <span class="backup-status-dot" aria-hidden="true"></span>
          <span class="backup-status-text" id="backupStatus">上次备份：${backupAge}</span>
          <span class="backup-status-note">${backupNote}</span>
        </div>
        <div class="action-list">
          <button class="action-row" type="button" data-action="export-all-records"><span class="action-icon">${icon('download')}</span><span class="action-text"><span class="action-title">导出全部记录 CSV</span><span class="action-sub">把全部加班记录保存为表格</span></span><span class="action-chevron">${icon('right')}</span></button>
          <button class="action-row" id="backupAction" type="button" data-action="backup-data"><span class="action-icon">${icon('share')}</span><span class="action-text"><span class="action-title">备份数据</span><span class="action-sub">保存为 JSON 文件，可用于换机迁移</span></span><span class="action-chevron">${icon('right')}</span></button>
          <button class="action-row" type="button" data-action="import-backup"><span class="action-icon">${icon('upload')}</span><span class="action-text"><span class="action-title">导入备份</span><span class="action-sub">支持加班记 iOS / Windows 版备份</span></span><span class="action-chevron">${icon('right')}</span></button>
          <button class="action-row" type="button" data-action="restore-snapshot" ${latest ? '' : 'disabled'}><span class="action-icon">${icon('clock')}</span><span class="action-text"><span class="action-title">恢复最近快照</span><span class="action-sub">${snapshotSub}</span></span><span class="action-chevron">${icon('right')}</span></button>
          <button class="action-row is-danger" type="button" data-action="clear-all"><span class="action-icon">${icon('trash')}</span><span class="action-text"><span class="action-title">清空所有数据</span><span class="action-sub">清空前会自动保留一份快照</span></span><span class="action-chevron">${icon('right')}</span></button>
        </div>
        <p class="privacy-note">${icon('lock')}清理 Safari 网站数据会清空网页版记录；重要数据请定期「备份数据」。安装成 App 后数据保存在独立沙盒中。</p>
      </div>
      <div class="card install-card">
        <p class="install-title">${icon('share')}安装到 iPhone 主屏幕</p>
        <ol class="install-steps">
          <li>用 iPhone 的 Safari 打开本页面</li>
          <li>点底部工具栏的「共享」按钮</li>
          <li>向下滑，选择「添加到主屏幕」，再点「添加」</li>
        </ol>
      </div>
      <div class="card about-card">
        <span class="about-mark">${icon('clock')}</span>
        <div><div class="about-name">加班记</div><div class="about-sub">轻量、离线、专注于你的每一小时。</div></div>
        <span class="about-spacer"></span>
        <span class="about-version">v${APP_VERSION} · iOS</span>
      </div>
    </div>`;
    updateSettingsPreview();
  }

  // ---------------------------------------------------------------------------
  // Top-level rendering and navigation
  // ---------------------------------------------------------------------------

  function renderCurrent() {
    if (ui.tab === 'overview') renderOverview();
    else if (ui.tab === 'records') renderRecords();
    else if (ui.tab === 'pay') renderPay();
    else if (ui.tab === 'settings') renderSettings();
  }

  function switchTab(tab) {
    if (!['overview', 'records', 'pay', 'settings'].includes(tab)) return;
    const same = ui.tab === tab;
    ui.tab = tab;
    $$('#main .view').forEach((section) => { section.hidden = section.id !== 'view-' + tab; });
    $$('.tabbar .tab').forEach((button) => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    });
    renderCurrent();
    if (!same) window.scrollTo(0, 0);
  }

  function updateTopDate() {
    const label = $('#todayLabel');
    if (label) label.textContent = formatTopDate(new Date());
  }

  // ---------------------------------------------------------------------------
  // Record editor sheet
  // ---------------------------------------------------------------------------

  function setSheetType(type) {
    recordSheet.selectedType = type;
    $$('#recordTypeGroup .segment').forEach((button) => {
      const active = Number(button.dataset.type) === type;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    updateRecordSummary();
  }

  function readRecordForm() {
    const date = parseDateInput($('#recordDate').value);
    if (!date) return { valid: false, error: '请选择日期' };
    const startTime = parseTimeInput($('#recordStart').value);
    if (!startTime) return { valid: false, error: '开始时间格式应为 24 小时制，例如 18:30' };
    const endTime = parseTimeInput($('#recordEnd').value);
    if (!endTime) return { valid: false, error: '结束时间格式应为 24 小时制，例如 20:30' };
    let start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), startTime.h, startTime.m, 0, 0);
    let end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), endTime.h, endTime.m, 0, 0);
    end.setDate(end.getDate() + recordSheet.endDayOffset);
    let guard = 0;
    while (end <= start && guard < 366) { end.setDate(end.getDate() + 1); guard++; }
    if (end <= start) return { valid: false, error: '结束时间必须晚于开始时间' };
    const rawMinutes = Math.round((end - start) / 60000);
    let breakText = ($('#recordBreak').value || '').trim();
    if (breakText === '') breakText = '0';
    if (!/^\d+$/.test(breakText)) return { valid: false, error: '休息时长请输入整数分钟，例如 30' };
    const breakMinutes = parseInt(breakText, 10);
    if (breakMinutes < 0 || breakMinutes >= rawMinutes) return { valid: false, error: `休息时长必须小于本次加班的 ${rawMinutes} 分钟` };
    return { valid: true, start, end, rawMinutes, breakMinutes, netMinutes: rawMinutes - breakMinutes, daySpan: daysBetween(start, end) };
  }

  function updateRecordSummary() {
    const bar = $('#recordSummaryBar');
    const summary = $('#recordSummary');
    const save = $('#recordSaveBtn');
    const use = $('#recordSummaryIcon use');
    if (!bar || !summary) return;
    const result = readRecordForm();
    if (!result.valid) {
      bar.classList.add('is-error');
      summary.textContent = result.error;
      if (use) use.setAttribute('href', '#i-alert');
      if (save) save.disabled = true;
      return;
    }
    bar.classList.remove('is-error');
    let text = `本次加班 ${formatDuration(result.netMinutes)}`;
    const counted = state.settings.discardUnderHalfHour ? Math.floor(result.netMinutes / 30) * 30 : result.netMinutes;
    if (counted !== result.netMinutes) text += ` · 计入 ${formatDuration(counted)}`;
    if (result.daySpan === 1) text += ' · 次日结束';
    else if (result.daySpan > 1) text += ` · 跨 ${result.daySpan + 1} 天`;
    summary.textContent = text;
    if (use) use.setAttribute('href', '#i-clock');
    if (save) save.disabled = false;
  }

  function openRecordSheet(record) {
    hideToast();
    const now = new Date();
    let s;
    let e;
    if (record) {
      s = parseLocal(record.start);
      e = parseLocal(record.end);
      if (!s || !e) return;
      recordSheet = { open: true, mode: 'edit', editingId: record.id, selectedType: record.type, endDayOffset: Math.max(0, daysBetween(s, e)) };
      $('#recordSheetEyebrow').textContent = '编辑记录';
      $('#recordSheetTitle').textContent = '编辑加班记录';
      $('#recordDate').value = dateInputValue(s);
      $('#recordStart').value = timeInputValue(s);
      $('#recordEnd').value = timeInputValue(e);
      $('#recordBreak').value = String(record.breakMinutes || 0);
      $('#recordTitle').value = record.title || '';
      $('#recordNote').value = record.note || '';
      $('#recordDate').removeAttribute('max');
    } else {
      s = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 30, 0, 0);
      e = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 30, 0, 0);
      recordSheet = { open: true, mode: 'new', editingId: null, selectedType: recommendedType(s), endDayOffset: 0 };
      $('#recordSheetEyebrow').textContent = '添加加班';
      $('#recordSheetTitle').textContent = '记一笔加班';
      $('#recordDate').value = dateInputValue(s);
      $('#recordStart').value = timeInputValue(s);
      $('#recordEnd').value = timeInputValue(e);
      $('#recordBreak').value = '0';
      $('#recordTitle').value = '';
      $('#recordNote').value = '';
      $('#recordDate').max = dateInputValue(now);
    }
    const dateHint = $('#recordDateWeekday');
    if (dateHint) dateHint.textContent = weekdayName(s);
    $$('#recordTypeGroup .segment').forEach((button) => {
      const active = Number(button.dataset.type) === recordSheet.selectedType;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    const overlay = $('#recordOverlay');
    overlay.hidden = false;
    syncModalState();
    const scroller = overlay.querySelector('.sheet-scroll');
    if (scroller) scroller.scrollTop = 0;
    updateRecordSummary();
    const sheet = overlay.querySelector('.sheet');
    if (sheet) sheet.focus({ preventScroll: true });
  }

  function hideRecordOverlay() {
    const overlay = $('#recordOverlay');
    overlay.hidden = true;
    recordSheet = freshRecordSheet();
    syncModalState();
  }

  function closeRecordSheet() {
    hideRecordOverlay();
  }

  function saveRecordSheet() {
    const result = readRecordForm();
    if (!result.valid) { updateRecordSummary(); return; }
    const now = new Date();
    const wasEdit = recordSheet.mode === 'edit';
    const index = wasEdit ? state.records.findIndex((item) => item.id === recordSheet.editingId) : -1;
    if (wasEdit && index < 0) {
      hideRecordOverlay();
      renderCurrent();
      showToast('这条记录已经不存在');
      return;
    }
    const existing = wasEdit ? state.records[index] : null;
    const record = {
      id: wasEdit ? existing.id : uid(),
      start: isoLocal(result.start),
      end: isoLocal(result.end),
      breakMinutes: result.breakMinutes,
      type: recordSheet.selectedType,
      title: ($('#recordTitle').value || '').trim(),
      note: ($('#recordNote').value || '').trim(),
      createdAt: wasEdit ? existing.createdAt : isoLocal(now),
      updatedAt: isoLocal(now)
    };
    const oldRecords = state.records.slice();
    if (wasEdit) state.records[index] = record; else state.records.push(record);
    if (!saveState()) {
      state.records = oldRecords;
      return;
    }
    hideRecordOverlay();
    ui.overview.year = result.start.getFullYear();
    ui.overview.month = result.start.getMonth() + 1;
    ui.payYear = result.start.getFullYear();
    renderCurrent();
    showToast(wasEdit ? '已更新加班记录' : '已保存加班记录');
  }

  // ---------------------------------------------------------------------------
  // Batch add sheet
  // ---------------------------------------------------------------------------

  function closeBatchSheet() {
    const overlay = $('#batchOverlay');
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    syncModalState();
  }

  function openBatchSheet() {
    hideToast();
    const now = new Date();
    batchSheet = { selectedType: 0 };
    $('#batchStartDate').value = dateInputValue(now);
    $('#batchEndDate').value = dateInputValue(now);
    $('#batchStartDate').max = dateInputValue(now);
    $('#batchEndDate').max = dateInputValue(now);
    $('#batchStart').value = '18:30';
    $('#batchEnd').value = '20:30';
    $('#batchBreak').value = '0';
    $('#batchTitle').value = '';
    $('#batchNote').value = '';
    $$('#batchWeekdays .weekday-chip').forEach((button) => {
      button.classList.add('is-active');
      button.setAttribute('aria-pressed', 'true');
    });
    $$('#batchTypeGroup .segment').forEach((button) => {
      const active = Number(button.dataset.type) === 0;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    updateBatchSummary();
    const overlay = $('#batchOverlay');
    overlay.hidden = false;
    syncModalState();
    const scroller = overlay.querySelector('.sheet-scroll');
    if (scroller) scroller.scrollTop = 0;
    const sheet = overlay.querySelector('.sheet');
    if (sheet) sheet.focus({ preventScroll: true });
  }

  function setBatchType(type) {
    if (![0, 1, 2].includes(type)) return;
    batchSheet.selectedType = type;
    $$('#batchTypeGroup .segment').forEach((button) => {
      const active = Number(button.dataset.type) === type;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    updateBatchSummary();
  }

  function toggleBatchWeekday(button) {
    const active = !button.classList.contains('is-active');
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    updateBatchSummary();
  }

  function setBatchWeekdays(preset) {
    const presets = { workdays: [1, 2, 3, 4, 5], weekend: [0, 6], all: [0, 1, 2, 3, 4, 5, 6] };
    const selected = new Set(presets[preset] || []);
    $$('#batchWeekdays .weekday-chip').forEach((button) => {
      const active = selected.has(Number(button.dataset.weekday));
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    updateBatchSummary();
  }

  function readBatchForm() {
    const startDate = parseDateInput($('#batchStartDate').value);
    const endDate = parseDateInput($('#batchEndDate').value);
    if (!startDate) return { valid: false, error: '请选择开始日期' };
    if (!endDate) return { valid: false, error: '请选择结束日期' };
    if (endDate < startDate) return { valid: false, error: '结束日期不能早于开始日期' };
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (endDate > today) return { valid: false, error: '只能补记今天及以前的日期' };
    const weekdays = new Set($$('#batchWeekdays .weekday-chip.is-active').map((button) => Number(button.dataset.weekday)));
    if (weekdays.size === 0) return { valid: false, error: '请至少选择一个星期' };
    const startTime = parseTimeInput($('#batchStart').value);
    if (!startTime) return { valid: false, error: '开始时间格式应为 24 小时制，例如 18:30' };
    const endTime = parseTimeInput($('#batchEnd').value);
    if (!endTime) return { valid: false, error: '结束时间格式应为 24 小时制，例如 20:30' };
    const startClock = startTime.h * 60 + startTime.m;
    const endClock = endTime.h * 60 + endTime.m;
    if (startClock === endClock) return { valid: false, error: '开始时间和结束时间不能相同' };
    const rawMinutes = endClock > startClock ? endClock - startClock : endClock + 1440 - startClock;
    let breakText = ($('#batchBreak').value || '').trim();
    if (breakText === '') breakText = '0';
    if (!/^\d+$/.test(breakText)) return { valid: false, error: '休息时长请输入整数分钟，例如 30' };
    const breakMinutes = parseInt(breakText, 10);
    if (breakMinutes >= rawMinutes) return { valid: false, error: `休息时长必须小于每条加班的 ${rawMinutes} 分钟` };
    const rows = [];
    const cursor = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
    const last = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    while (cursor <= last) {
      if (weekdays.has(cursor.getDay())) {
        if (rows.length >= BATCH_LIMIT) return { valid: false, error: `一次最多补记 ${BATCH_LIMIT} 条，请缩短日期范围或减少星期` };
        const day = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate());
        const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), startTime.h, startTime.m, 0, 0);
        let end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), endTime.h, endTime.m, 0, 0);
        if (end <= start) end.setDate(end.getDate() + 1);
        rows.push({ start, end });
      }
      cursor.setDate(cursor.getDate() + 1);
    }
    if (rows.length === 0) return { valid: false, error: '日期范围内没有符合所选星期的日期' };
    return { valid: true, rows, breakMinutes, rawMinutes, netMinutes: rawMinutes - breakMinutes };
  }

  function updateBatchSummary() {
    const bar = $('#batchSummaryBar');
    const text = $('#batchSummary');
    const save = $('#batchSaveBtn');
    const iconUse = $('#batchSummaryIcon use');
    if (!bar || !text || !save) return;
    const result = readBatchForm();
    if (!result.valid) {
      bar.classList.add('is-error');
      text.textContent = result.error;
      if (iconUse) iconUse.setAttribute('href', '#i-alert');
      save.disabled = true;
      save.textContent = '保存记录';
      return;
    }
    bar.classList.remove('is-error');
    const counted = state.settings.discardUnderHalfHour ? Math.floor(result.netMinutes / 30) * 30 : result.netMinutes;
    text.textContent = counted !== result.netMinutes
      ? `将新增 ${result.rows.length} 条 · 每条计入 ${formatDuration(counted)}`
      : `将新增 ${result.rows.length} 条 · 每条 ${formatDuration(result.netMinutes)}`;
    if (iconUse) iconUse.setAttribute('href', '#i-clock');
    save.disabled = false;
    save.textContent = `保存 ${result.rows.length} 条`;
  }

  function saveBatchRecords() {
    const result = readBatchForm();
    if (!result.valid) { updateBatchSummary(); return; }
    const now = new Date();
    const title = ($('#batchTitle').value || '').trim();
    const note = ($('#batchNote').value || '').trim();
    const created = result.rows.map((row) => ({
      id: uid(),
      start: isoLocal(row.start),
      end: isoLocal(row.end),
      breakMinutes: result.breakMinutes,
      type: batchSheet.selectedType,
      title,
      note,
      createdAt: isoLocal(now),
      updatedAt: isoLocal(now)
    }));
    const oldRecords = state.records.slice();
    makeSnapshot('批量补记前');
    state.records.push(...created);
    if (!saveState()) { state.records = oldRecords; return; }
    closeBatchSheet();
    const first = result.rows[0].start;
    ui.overview.year = first.getFullYear();
    ui.overview.month = first.getMonth() + 1;
    ui.payYear = first.getFullYear();
    renderCurrent();
    showToast(`已补记 ${created.length} 条加班记录`);
  }

  // ---------------------------------------------------------------------------
  // Confirmation dialog / toast / modal helpers
  // ---------------------------------------------------------------------------

  function anyOverlayOpen() {
    return $$('.overlay').some((overlay) => !overlay.hidden);
  }

  function syncModalState() {
    document.body.classList.toggle('modal-open', anyOverlayOpen());
  }

  function askDialog(options) {
    return new Promise((resolve) => {
      const opts = options || {};
      hideToast();
      const overlay = $('#confirmOverlay');
      $('#confirmTitle').textContent = opts.title || '请确认';
      $('#confirmMessage').textContent = opts.message || '';
      const iconWrap = $('#confirmIcon');
      iconWrap.classList.toggle('is-info', !opts.danger);
      iconWrap.innerHTML = icon(opts.danger ? 'alert' : 'info');
      const ok = $('#confirmOk');
      ok.textContent = opts.confirmText || '确定';
      ok.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
      const cancel = $('#confirmCancel');
      const actions = overlay.querySelector('.dialog-actions');
      if (opts.cancelText == null) {
        cancel.hidden = true;
        actions.classList.add('single');
      } else {
        cancel.hidden = false;
        cancel.textContent = opts.cancelText;
        actions.classList.remove('single');
      }
      overlay.hidden = false;
      syncModalState();
      confirmState = { resolve, info: opts.cancelText == null };
      setTimeout(() => { try { ok.focus({ preventScroll: true }); } catch (error) {} }, 30);
    });
  }

  function resolveConfirm(value) {
    const overlay = $('#confirmOverlay');
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    const current = confirmState;
    confirmState = null;
    syncModalState();
    if (current) current.resolve(value);
  }

  function showToast(message) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2500);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    const el = $('#toast');
    if (el) el.classList.remove('is-visible');
  }

  // ---------------------------------------------------------------------------
  // CSV, backup and import
  // ---------------------------------------------------------------------------

  function csvCell(value) {
    let text = value == null ? '' : String(value);
    if (text.length > 0 && ['=', '+', '-', '@', '\t', '\r'].includes(text[0])) text = "'" + text;
    if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  function csvLine(cells) {
    return cells.map(csvCell).join(',') + '\r\n';
  }

  function buildRecordsCsv(records, settings) {
    let out = '\uFEFF' + csvLine(['日期', '星期', '开始时间', '结束时间', '实际时长(小时)', '计入时长(小时)', '休息(分钟)', '类型', '事项', '备注', '小时工资基数(元/小时)', '倍率', '折算加班费(元)']);
    const ordered = records.slice().sort((a, b) => (parseLocal(a.start) - parseLocal(b.start)) || (a.createdAt || '').localeCompare(b.createdAt || ''));
    for (const record of ordered) {
      const s = parseLocal(record.start);
      const e = parseLocal(record.end);
      const span = daysBetween(s, e);
      let endLabel = timeInputValue(e);
      if (span === 1) endLabel = '次日 ' + endLabel;
      else if (span > 1) endLabel = `第${span + 1}天 ` + endLabel;
      out += csvLine([
        dateInputValue(s), weekdayName(s), timeInputValue(s), endLabel,
        (recordMinutes(record) / 60).toFixed(2), (countedMinutes(record, settings) / 60).toFixed(2),
        String(record.breakMinutes || 0), typeName(record.type),
        record.title || '', record.note || '',
        formatNumber(settings.hourlyRate), formatNumber(multiplierFor(settings, record.type)), calcPay(record, settings).toFixed(2)
      ]);
    }
    return out;
  }

  function buildPayCsv(summary, settings) {
    let out = '\uFEFF' + csvLine(['年份', '月份', '加班次数', '加班时长(小时)', '工作日加班时长(小时)', '休息日加班时长(小时)', '节假日加班时长(小时)', '工作日加班费(元)', '休息日加班费(元)', '节假日加班费(元)', '预计加班费合计(元)', '小时工资基数(元/小时)']);
    const year = String(summary.year);
    const rate = formatNumber(settings.hourlyRate);
    for (const month of summary.months) {
      out += csvLine([year, month.month + '月', String(month.count), (month.totalMinutes / 60).toFixed(2), (month.workdayMinutes / 60).toFixed(2), (month.restDayMinutes / 60).toFixed(2), (month.holidayMinutes / 60).toFixed(2), month.workdayPay.toFixed(2), month.restDayPay.toFixed(2), month.holidayPay.toFixed(2), month.totalPay.toFixed(2), rate]);
    }
    out += csvLine([year, '年度合计', String(summary.totalCount), (summary.totalMinutes / 60).toFixed(2), (summary.workdayMinutes / 60).toFixed(2), (summary.restDayMinutes / 60).toFixed(2), (summary.holidayMinutes / 60).toFixed(2), summary.workdayPay.toFixed(2), summary.restDayPay.toFixed(2), summary.holidayPay.toFixed(2), summary.totalPay.toFixed(2), rate]);
    return out;
  }

  async function deliverFile(filename, content, mime) {
    // In the Capacitor iOS shell, WKWebView does not reliably support Blob downloads.
    // Write the file into the app cache and open the native iOS share sheet instead.
    if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) {
      try {
        const plugins = window.Capacitor.Plugins || {};
        const Filesystem = plugins.Filesystem || (window.Capacitor.registerPlugin ? window.Capacitor.registerPlugin('Filesystem') : null);
        const Share = plugins.Share || (window.Capacitor.registerPlugin ? window.Capacitor.registerPlugin('Share') : null);
        if (Filesystem && Share) {
          const written = await Filesystem.writeFile({
            path: filename,
            data: content,
            directory: 'CACHE',
            encoding: 'utf8'
          });
          await Share.share({ title: filename, dialogTitle: filename, files: [written.uri] });
          return 'shared';
        }
      } catch (error) {
        if (error && (error.name === 'AbortError' || /cancel/i.test(String(error.message || '')))) return 'cancelled';
        // If the native share sheet is unavailable, fall through to the browser path.
      }
    }
    const blob = new Blob([content], { type: mime });
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (isIos && navigator.canShare) {
      try {
        const file = new File([blob], filename, { type: mime });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: filename });
          return 'shared';
        }
      } catch (error) {
        if (error && error.name === 'AbortError') return 'cancelled';
      }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return 'downloaded';
  }

  async function exportRecordsCsv() {
    const filtered = getFilteredRecords();
    if (filtered.length === 0) { showToast('当前没有可以导出的记录'); return; }
    const now = new Date();
    const base = ui.records.month !== 'all' ? '加班记录_' + ui.records.month : '加班记录_全部_' + fileStamp(now);
    const stateResult = await deliverFile(base + '.csv', buildRecordsCsv(filtered, state.settings), 'text/csv;charset=utf-8');
    if (stateResult !== 'cancelled') showToast('已导出 ' + filtered.length + ' 笔记录');
  }

  async function exportAllRecordsCsv() {
    if (state.records.length === 0) { showToast('还没有可以导出的加班记录'); return; }
    const result = await deliverFile('加班记录_全部_' + fileStamp(new Date()) + '.csv', buildRecordsCsv(state.records, state.settings), 'text/csv;charset=utf-8');
    if (result !== 'cancelled') showToast('已导出全部 ' + state.records.length + ' 笔记录');
  }

  async function exportPayCsv() {
    const summary = summarizeYearPay(ui.payYear);
    if (summary.months.length === 0) { showToast('这一年还没有可以导出的汇总'); return; }
    const result = await deliverFile('加班费汇总_' + ui.payYear + '年.csv', buildPayCsv(summary, state.settings), 'text/csv;charset=utf-8');
    if (result !== 'cancelled') showToast(`已导出 ${ui.payYear} 年月度加班费汇总`);
  }

  async function backupData() {
    const content = JSON.stringify(state, null, 2);
    const now = new Date();
    const stamp = fileStamp(now) + '_' + pad(now.getHours()) + pad(now.getMinutes());
    const result = await deliverFile('加班记_备份_' + stamp + '.json', content, 'application/json;charset=utf-8');
    if (result !== 'cancelled') {
      recordBackupSuccess(now.getTime());
      const statusEl = $('#backupStatus');
      if (statusEl) {
        statusEl.textContent = `上次备份：${formatBackupAge()}`;
        const row = statusEl.closest('.backup-status');
        if (row) {
          row.classList.remove('is-due');
          const note = row.querySelector('.backup-status-note');
          if (note) note.textContent = '建议每 30 天备份一次';
        }
      } else if (ui.tab === 'overview') {
        renderCurrent();
      }
      showToast('数据备份已保存');
    }
  }

  function resetUiAfterRestore() {
    const now = new Date();
    ui.overview.year = now.getFullYear();
    ui.overview.month = now.getMonth() + 1;
    ui.payYear = now.getFullYear();
    ui.records.month = 'all';
    ui.records.type = 'all';
    ui.records.search = '';
  }

  async function handleImportFile(file) {
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) {
      await askDialog({ title: '无法读取备份', message: '这个文件太大了，不像是加班记的备份文件。当前数据没有变化。', confirmText: '知道了', cancelText: null, danger: false });
      return;
    }
    let imported = null;
    try { imported = normalizeState(JSON.parse(await file.text())); } catch (error) { imported = null; }
    if (!imported) {
      await askDialog({ title: '无法读取备份', message: '这个文件不是有效的加班记备份，当前数据没有变化。', confirmText: '知道了', cancelText: null, danger: false });
      return;
    }
    const ok = await askDialog({
      title: '导入备份',
      message: `将用备份中的 ${imported.records.length} 笔记录替换当前数据（当前 ${state.records.length} 笔）。\n\n导入前会自动保留一份当前快照。`,
      confirmText: '导入备份',
      cancelText: '取消',
      danger: false
    });
    if (!ok) return;
    makeSnapshot('导入备份前');
    state = imported;
    if (!saveState()) return;
    resetUiAfterRestore();
    renderCurrent();
    showToast('已从备份恢复数据');
  }

  async function restoreLatestSnapshot() {
    const snapshots = readSnapshots();
    if (snapshots.length === 0) { showToast('还没有可用的自动快照'); return; }
    const latest = snapshots[snapshots.length - 1];
    const restored = normalizeState(latest.data);
    if (!restored) { await askDialog({ title: '无法恢复快照', message: '这份快照已经损坏，当前数据没有变化。', confirmText: '知道了', cancelText: null, danger: false }); return; }
    const ok = await askDialog({
      title: '恢复最近快照',
      message: `将恢复 ${formatSnapshotTime(latest.at)} 的自动快照（${latest.reason || '自动备份'}），当前数据会被替换。\n\n恢复前会先为当前数据保留一份快照。`,
      confirmText: '恢复快照',
      cancelText: '取消',
      danger: false
    });
    if (!ok) return;
    makeSnapshot('恢复快照前');
    state = restored;
    if (!saveState()) return;
    resetUiAfterRestore();
    renderCurrent();
    showToast('已从自动快照恢复数据');
  }

  async function clearAllData() {
    const ok = await askDialog({
      title: '清空所有数据',
      message: '将清空全部加班记录和计薪设置，并恢复为初始状态。\n\n清空前，程序会自动把当前数据保留为一份快照，可在「恢复最近快照」中找回。',
      confirmText: '清空所有数据',
      cancelText: '取消',
      danger: true
    });
    if (!ok) return;
    makeSnapshot('清空前');
    state = defaultState();
    if (!saveState()) return;
    clearBackupMeta();
    resetUiAfterRestore();
    renderCurrent();
    showToast('已清空所有数据，旧数据已保留为快照');
  }

  async function deleteRecordById(id) {
    const index = state.records.findIndex((record) => record.id === id);
    if (index < 0) return;
    const record = state.records[index];
    const s = parseLocal(record.start);
    const title = (record.title || '').trim();
    const ok = await askDialog({
      title: '删除加班记录',
      message: `确定删除这条加班记录吗？\n\n${s.getMonth() + 1}月${s.getDate()}日 ${recordRangeLabel(record)}\n${formatDuration(recordMinutes(record))}${title ? ' · ' + title : ''}\n\n删除前会保留一份快照，可在「设置 → 恢复最近快照」中找回。`,
      confirmText: '删除',
      cancelText: '再想想',
      danger: true
    });
    if (!ok) return;
    makeSnapshot('删除记录前');
    const oldRecords = state.records.slice();
    state.records.splice(index, 1);
    if (!saveState()) { state.records = oldRecords; return; }
    renderCurrent();
    showToast('已删除记录');
  }

  // ---------------------------------------------------------------------------
  // Settings form
  // ---------------------------------------------------------------------------

  function parseDecimal(text) {
    const cleaned = String(text || '').replace(/[\s,，]/g, '');
    if (cleaned === '') return null;
    const n = Number(cleaned);
    return isFinite(n) ? n : NaN;
  }

  function readSettingsForm() {
    const rateText = $('#setHourlyRate').value.trim();
    const rate = rateText === '' ? 0 : parseDecimal(rateText);
    if (rate === null || Number.isNaN(rate)) return { valid: false, error: '小时工资基数请输入数字，例如 45.00。', field: 'setHourlyRate' };
    if (rate < 0 || rate > 1000000) return { valid: false, error: '小时工资基数应在 0 到 1,000,000 之间。', field: 'setHourlyRate' };
    const fields = [['setWorkday', '工作日倍率'], ['setRest', '休息日倍率'], ['setHoliday', '节假日倍率']];
    const values = {};
    for (const [id, label] of fields) {
      const text = $('#' + id).value.trim();
      const value = parseDecimal(text);
      if (text === '' || value === null || Number.isNaN(value)) return { valid: false, error: `${label}请输入数字，例如 1.5。`, field: id };
      if (value < 0 || value > 20) return { valid: false, error: `${label}应在 0 到 20 之间。`, field: id };
      values[id] = value;
    }
    return {
      valid: true,
      settings: {
        hourlyRate: rate,
        workdayMultiplier: values.setWorkday,
        restDayMultiplier: values.setRest,
        holidayMultiplier: values.setHoliday,
        discardUnderHalfHour: $('#setRoundDown').checked
      }
    };
  }

  function updateSettingsPreview() {
    const preview = $('#settingsPreview');
    if (!preview) return;
    const result = readSettingsForm();
    if (!result.valid) { preview.textContent = '填写完成后可在这里预览小时加班费'; return; }
    const s = result.settings;
    let text;
    if (s.hourlyRate <= 0) text = '填写小时工资基数后，将自动估算加班费';
    else if (s.workdayMultiplier <= 0) text = '工作日倍率为 0，不计入工作日加班费';
    else text = `工作日加班 1 小时，预计 ${formatMoney(s.hourlyRate * s.workdayMultiplier)}`;
    if (s.discardUnderHalfHour) text += ' · 已开启不足半小时部分舍去';
    preview.textContent = text;
  }

  function saveSettingsForm() {
    const result = readSettingsForm();
    const errorEl = $('#settingsError');
    if (!result.valid) {
      errorEl.textContent = '• ' + result.error;
      errorEl.classList.add('is-visible');
      const field = $('#' + result.field);
      if (field) { try { field.focus(); field.select(); } catch (error) {} }
      return;
    }
    const oldSettings = state.settings;
    state.settings = result.settings;
    if (!saveState()) { state.settings = oldSettings; errorEl.textContent = '• 保存失败，请检查浏览器存储空间。'; errorEl.classList.add('is-visible'); return; }
    renderCurrent();
    showToast('计薪设置已保存');
  }

  // ---------------------------------------------------------------------------
  // Month / year navigation
  // ---------------------------------------------------------------------------

  function changeOverviewMonth(delta) {
    const target = new Date(ui.overview.year, ui.overview.month - 1 + delta, 1);
    const now = new Date();
    if (target.getFullYear() > now.getFullYear() || (target.getFullYear() === now.getFullYear() && target.getMonth() > now.getMonth())) return;
    if (target.getFullYear() < 2000) return;
    ui.overview.year = target.getFullYear();
    ui.overview.month = target.getMonth() + 1;
    renderCurrent();
    window.scrollTo(0, 0);
  }

  function goOverviewToday() {
    const now = new Date();
    ui.overview.year = now.getFullYear();
    ui.overview.month = now.getMonth() + 1;
    renderCurrent();
    window.scrollTo(0, 0);
  }

  function changePayYear(delta) {
    const bounds = getYearBounds();
    const target = Math.min(bounds.maxYear, Math.max(bounds.minYear, ui.payYear + delta));
    if (target === ui.payYear) return;
    ui.payYear = target;
    renderCurrent();
    window.scrollTo(0, 0);
  }

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------

  async function handleAction(action, el) {
    switch (action) {
      case 'overview-prev-month': changeOverviewMonth(-1); break;
      case 'overview-next-month': changeOverviewMonth(1); break;
      case 'overview-today': goOverviewToday(); break;
      case 'pay-prev-year': changePayYear(-1); break;
      case 'pay-next-year': changePayYear(1); break;
      case 'pay-today': ui.payYear = new Date().getFullYear(); renderCurrent(); window.scrollTo(0, 0); break;
      case 'add-record': openRecordSheet(null); break;
      case 'open-batch-sheet': openBatchSheet(); break;
      case 'close-batch-sheet': closeBatchSheet(); break;
      case 'set-batch-type': setBatchType(Number(el.dataset.type)); break;
      case 'toggle-batch-weekday': toggleBatchWeekday(el); break;
      case 'batch-weekday-preset': setBatchWeekdays(el.dataset.preset); break;
      case 'edit-record': { const record = state.records.find((item) => item.id === el.dataset.id); if (record) openRecordSheet(record); break; }
      case 'delete-record': await deleteRecordById(el.dataset.id); break;
      case 'go-pay': switchTab('pay'); break;
      case 'go-backup': switchTab('settings'); setTimeout(() => { const action = $('#backupAction'); if (action) action.scrollIntoView({ block: 'center' }); }, 80); break;
      case 'go-records-month': ui.records.month = `${el.dataset.year}-${pad(Number(el.dataset.month))}`; ui.records.type = 'all'; ui.records.search = ''; switchTab('records'); break;
      case 'pay-month-detail': ui.records.month = `${ui.payYear}-${pad(Number(el.dataset.month))}`; ui.records.type = 'all'; ui.records.search = ''; switchTab('records'); break;
      case 'go-settings': switchTab('settings'); break;
      case 'close-record-sheet': closeRecordSheet(); break;
      case 'set-record-type': setSheetType(Number(el.dataset.type)); break;
      case 'export-records': await exportRecordsCsv(); break;
      case 'export-pay': await exportPayCsv(); break;
      case 'export-all-records': await exportAllRecordsCsv(); break;
      case 'backup-data': await backupData(); break;
      case 'import-backup': $('#importFile').click(); break;
      case 'restore-snapshot': await restoreLatestSnapshot(); break;
      case 'clear-all': await clearAllData(); break;
      case 'clear-record-filters': ui.records.month = 'all'; ui.records.type = 'all'; ui.records.search = ''; renderRecords(); break;
      default: break;
    }
  }

  function bindEvents() {
    document.addEventListener('click', (event) => {
      const tabButton = event.target.closest('.tab[data-tab]');
      if (tabButton) { switchTab(tabButton.dataset.tab); return; }
      const el = event.target.closest('[data-action]');
      if (!el || el.disabled) return;
      handleAction(el.dataset.action, el).catch((error) => { console.error(error); showToast('操作没有完成，请重试'); });
    });

    document.addEventListener('change', (event) => {
      const target = event.target;
      if (target.id === 'filterMonth') { ui.records.month = target.value; updateRecordsList(); }
      else if (target.id === 'filterType') { ui.records.type = target.value; updateRecordsList(); }
      else if (['batchStartDate', 'batchEndDate'].includes(target.id)) updateBatchSummary();
      else if (target.id === 'recordDate') {
        const d = parseDateInput(target.value);
        const hint = $('#recordDateWeekday');
        if (hint) hint.textContent = d ? weekdayName(d) : '';
        if (d) setSheetType(recommendedType(d));
      }
      else if (target.id === 'setRoundDown') updateSettingsPreview();
    });

    document.addEventListener('input', (event) => {
      const target = event.target;
      if (target.id === 'recordSearch') { ui.records.search = target.value; updateRecordsList(); }
      else if (['batchStart', 'batchEnd', 'batchBreak'].includes(target.id)) updateBatchSummary();
      else if (['recordStart', 'recordEnd', 'recordBreak'].includes(target.id)) updateRecordSummary();
      else if (['setHourlyRate', 'setWorkday', 'setRest', 'setHoliday', 'setRoundDown'].includes(target.id)) updateSettingsPreview();
    });

    document.addEventListener('search', (event) => {
      if (event.target && event.target.id === 'recordSearch') { ui.records.search = event.target.value; updateRecordsList(); }
    });

    document.addEventListener('submit', (event) => {
      if (event.target.id === 'recordForm') { event.preventDefault(); saveRecordSheet(); }
      else if (event.target.id === 'batchForm') { event.preventDefault(); saveBatchRecords(); }
      else if (event.target.id === 'settingsForm') { event.preventDefault(); saveSettingsForm(); }
    });

    $('#confirmOk').addEventListener('click', () => resolveConfirm(true));
    $('#confirmCancel').addEventListener('click', () => resolveConfirm(false));
    $('#confirmOverlay').addEventListener('click', (event) => {
      if (event.target === $('#confirmOverlay')) resolveConfirm(confirmState ? confirmState.info : false);
    });
    $('#batchOverlay').addEventListener('click', (event) => { if (event.target === $('#batchOverlay')) closeBatchSheet(); });
    $('#importFile').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      await handleImportFile(file);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!$('#confirmOverlay').hidden) { resolveConfirm(confirmState ? confirmState.info : false); return; }
      if (!$('#batchOverlay').hidden) { closeBatchSheet(); return; }
      if (!$('#recordOverlay').hidden) { closeRecordSheet(); return; }
    });
  }

  // ---------------------------------------------------------------------------
  // Service worker / boot
  // ---------------------------------------------------------------------------

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Service worker 注册失败：', error));
    });
  }

  function markStandalone() {
    const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    document.body.classList.toggle('is-standalone', !!standalone);
  }

  function tick() {
    tickCount++;
    if (tickCount % 20 === 0) updateTopDate();
  }

  function init() {
    state = loadState();
    const now = new Date();
    ui = {
      tab: 'overview',
      overview: { year: now.getFullYear(), month: now.getMonth() + 1 },
      payYear: now.getFullYear(),
      records: { month: 'all', type: 'all', search: '' }
    };
    markStandalone();
    updateTopDate();
    bindEvents();
    registerServiceWorker();
    switchTab('overview');
    setInterval(tick, 500);
    if (stateNotice) setTimeout(() => showToast(stateNotice), 500);
  }

  // Expose a tiny test surface only when explicitly requested; the production UI is untouched.
  if (typeof window !== 'undefined' && window.__OVERTIME_TEST__) {
    window.__overtimeTest = { normalizeState, summarizeMonth, summarizeYearPay, recordMinutes, countedMinutes, calcPay, niceMaxMinutes, buildRecordsCsv, buildPayCsv, getState: () => state, setState: (next) => { state = next; } };
  }

  init();
})();
