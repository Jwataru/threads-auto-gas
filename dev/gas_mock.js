'use strict';
// GAS サービスのモック（開発者用・本番にはアップロードされない: .claspignore で除外）
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function makeSheet(name, ss) {
  const s = { name, grid: [[]], rows: 1000, cols: 26 };
  const ensure = (r, c) => { while (s.grid.length < r) s.grid.push([]); for (let i = 0; i < r; i++) while (s.grid[i].length < c) s.grid[i].push(''); };
  const range = (r, c, nr, nc) => {
    nr = nr || 1; nc = nc || 1;
    const o = {
      getValues: () => { ensure(r + nr - 1, c + nc - 1); return s.grid.slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc)); },
      getValue: () => { ensure(r, c); return s.grid[r - 1][c - 1]; },
      setValues: (v) => { ensure(r + v.length - 1, c + v[0].length - 1); v.forEach((row, i) => row.forEach((x, j) => { s.grid[r - 1 + i][c - 1 + j] = x; })); return o; },
      setValue: (x) => { ensure(r, c); s.grid[r - 1][c - 1] = x; return o; },
      clearContent: () => { ensure(r + nr - 1, c + nc - 1); for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) s.grid[r - 1 + i][c - 1 + j] = ''; return o; },
    };
    const px = new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => px) });
    return px;
  };
  const o = {
    getName: () => name,
    getRange: range,
    getLastRow: () => { let l = 0; s.grid.forEach((row, i) => { if (row.some(x => x !== '' && x != null)) l = i + 1; }); return l; },
    getLastColumn: () => { let l = 0; s.grid.forEach(row => row.forEach((x, j) => { if (x !== '' && x != null) l = Math.max(l, j + 1); })); return l; },
    getMaxRows: () => s.rows,
    getMaxColumns: () => s.cols,
    insertRowsAfter: (a, n) => { s.rows += n; },
    deleteRows: (a, n) => { s.grid.splice(a - 1, n); s.rows -= n; },
    clear: () => { s.grid = [[]]; },
    getParent: () => ss,
  };
  s.api = new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => s.api) });
  return s;
}

function createEnv(opts = {}) {
  const env = { props: {}, sheets: {}, fetchLog: [], handlers: opts.handlers || [], emails: [], triggers: [], slept: 0, uiAnswers: [] };
  const ss = {
    getSheetByName: (n) => (env.sheets[n] ? env.sheets[n].api : null),
    insertSheet: (n) => { env.sheets[n] = makeSheet(n, ss); return env.sheets[n].api; },
    getUrl: () => 'https://docs.google.com/spreadsheets/d/MOCK',
    getName: () => 'mock',
    copy: (n) => ({ getUrl: () => 'https://docs.google.com/spreadsheets/d/COPY', getName: () => n }),
    getSheets: () => Object.values(env.sheets).map(s => s.api),
    toast: () => {},
  };
  const chain = new Proxy({}, { get: (t, k) => (k === 'build' ? () => ({}) : () => chain) });
  const ctx = {
    Logger: { log: () => {} },
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss, openById: () => ss, newDataValidation: () => chain,
      getUi: () => ({
        ButtonSet: { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO' }, Button: { OK: 'OK', YES: 'YES', NO: 'NO', CANCEL: 'CANCEL' },
        alert: () => 'OK', prompt: () => ({ getSelectedButton: () => 'OK', getResponseText: () => '' }),
        createMenu: () => { const m = { addItem: () => m, addSeparator: () => m, addSubMenu: () => m, addToUi: () => m }; return m; },
      }),
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in env.props ? env.props[k] : null), setProperty: (k, v) => { env.props[k] = String(v); }, deleteProperty: (k) => { delete env.props[k]; }, getProperties: () => Object.assign({}, env.props) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    MailApp: { sendEmail: (...a) => env.emails.push(a) },
    Session: { getScriptTimeZone: () => 'Asia/Tokyo', getActiveUser: () => ({ getEmail: () => 'me@example.com' }), getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
    Utilities: {
      sleep: (ms) => { env.slept += ms; },
      formatDate: (d, tz, fmt) => {
        const j = new Date(d.getTime() + 9 * 3600e3); const p = (n, l = 2) => String(n).padStart(l, '0');
        return fmt.replace('yyyy', j.getUTCFullYear()).replace('MM', p(j.getUTCMonth() + 1)).replace('dd', p(j.getUTCDate())).replace('HH', p(j.getUTCHours())).replace('mm', p(j.getUTCMinutes())).replace('ss', p(j.getUTCSeconds()));
      },
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s).digest()).map(b => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' },
    },
    ScriptApp: {
      WeekDay: { MONDAY: 'MONDAY' },
      getProjectTriggers: () => env.triggers,
      deleteTrigger: (t) => { env.triggers = env.triggers.filter(x => x !== t); },
      newTrigger: (fn) => { const t = { fn, getHandlerFunction: () => fn }; const b = new Proxy({}, { get: (_, k) => (k === 'create' ? () => { env.triggers.push(t); return t; } : () => b) }); return b; },
    },
    UrlFetchApp: {
      fetch: (url, params) => {
        env.fetchLog.push({ url, params });
        for (const h of env.handlers) { const r = h(url, params || {}, env); if (r) return { getResponseCode: () => r.status || 200, getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) }; }
        return { getResponseCode: () => 404, getContentText: () => 'no mock for ' + url };
      },
    },
  };
  env.ctx = vm.createContext(ctx);
  env.sheetValues = (n) => env.sheets[n].api.getRange(1, 1, env.sheets[n].api.getLastRow(), env.sheets[n].api.getLastColumn()).getValues();
  return env;
}

function loadGs(env, order) {
  const dir = path.join(__dirname, '..');
  let files = fs.readdirSync(dir).filter(f => f.endsWith('.gs')).sort();
  if (order === 'reverse') files.reverse();
  files.forEach(f => vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), env.ctx, { filename: f }));
  return env;
}
module.exports = { createEnv, loadGs };
