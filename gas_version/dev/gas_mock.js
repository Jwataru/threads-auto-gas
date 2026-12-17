'use strict';
// GAS サービスのモック（開発者用・本番にはアップロードされない: .claspignore で除外）
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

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
      clearDataValidations: () => { if (s.checkboxCols) { for (let j = 0; j < nc; j++) delete s.checkboxCols[c - 1 + j]; } return o; },
      setDataValidation: (rule) => { if (rule && rule.checkbox) { ensure(r + nr - 1, c + nc - 1); for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) { (s.checkboxCols = s.checkboxCols || {})[c - 1 + j] = true; const v = s.grid[r - 1 + i][c - 1 + j]; if (v === '' || v == null) s.grid[r - 1 + i][c - 1 + j] = false; } } return o; },
      clearContent: () => { ensure(r + nr - 1, c + nc - 1); for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) s.grid[r - 1 + i][c - 1 + j] = (s.checkboxCols && s.checkboxCols[c - 1 + j] && r + i > 1) ? false : ''; return o; },
    };
    const px = new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => px) });
    return px;
  };
  const o = {
    getName: () => name,
    getIndex: () => ss._order.indexOf(name) + 1,
    getRange: range,
    getLastRow: () => { let l = 0; s.grid.forEach((row, i) => { if (row.some(x => x !== '' && x != null)) l = i + 1; }); return l; },
    getLastColumn: () => { let l = 0; s.grid.forEach(row => row.forEach((x, j) => { if (x !== '' && x != null) l = Math.max(l, j + 1); })); return l; },
    getMaxRows: () => s.rows,
    getMaxColumns: () => s.cols,
    insertRowsAfter: (a, n) => { s.rows += n; },
    deleteRow: (r) => { s.grid.splice(r - 1, 1); s.rows -= 1; },
    deleteRows: (a, n) => { s.grid.splice(a - 1, n); s.rows -= n; },
    deleteColumn: (c) => { s.grid.forEach(row => { if (row.length >= c) row.splice(c - 1, 1); }); if (s.checkboxCols) { const nx = {}; Object.keys(s.checkboxCols).forEach(k => { const i = Number(k); if (i < c - 1) nx[i] = true; else if (i > c - 1) nx[i - 1] = true; }); s.checkboxCols = nx; } },
    clear: () => { s.grid = [[]]; },
    getParent: () => ss,
  };
  s.api = new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => s.api) });
  return s;
}

function createEnv(opts = {}) {
  const env = { props: {}, sheets: {}, fetchLog: [], handlers: opts.handlers || [], emails: [], triggers: [], slept: 0, uiAnswers: [], menus: [], alerts: [], alertAnswers: [], noFetch: false, fakeHour: 21 };
  const ss = {
    _order: [], _active: null,
    getActiveSheet: () => (ss._active ? env.sheets[ss._active].api : (ss._order[0] ? env.sheets[ss._order[0]].api : null)),
    setActiveSheet: (sh) => { ss._active = sh.getName(); return sh; },
    moveActiveSheet: (pos) => { const n = ss._active; ss._order = ss._order.filter(x => x !== n); ss._order.splice(pos - 1, 0, n); },
    getSheetByName: (n) => (env.sheets[n] ? env.sheets[n].api : null),
    insertSheet: (n) => { env.sheets[n] = makeSheet(n, ss); ss._order.push(n); return env.sheets[n].api; },
    getUrl: () => 'https://docs.google.com/spreadsheets/d/MOCK',
    getName: () => 'mock',
    copy: (n) => ({ getUrl: () => 'https://docs.google.com/spreadsheets/d/COPY', getName: () => n }),
    getSheets: () => ss._order.map(n => env.sheets[n].api),
    deleteSheet: (sh) => { const n = sh.getName(); delete env.sheets[n]; ss._order = ss._order.filter(x => x !== n); },
    toast: () => {},
  };
  const chain = new Proxy({}, { get: (t, k) => (k === 'build' ? () => ({}) : () => chain) });
  const ctx = {
    Logger: { log: (x) => { (env.loggerLines = env.loggerLines || []).push(String(x)); } },
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    SpreadsheetApp: {
      BorderStyle: { SOLID: 'SOLID', SOLID_MEDIUM: 'SOLID_MEDIUM' }, newConditionalFormatRule: () => chain,
      getActiveSpreadsheet: () => ss, openById: () => ss, newDataValidation: () => { const b = { _cb: false, requireCheckbox: () => { b._cb = true; return bp; }, build: () => ({ checkbox: b._cb }) }; const bp = new Proxy(b, { get: (t, k) => (k in t ? t[k] : () => bp) }); return bp; },
      getUi: () => ({
        ButtonSet: { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO' }, Button: { OK: 'OK', YES: 'YES', NO: 'NO', CANCEL: 'CANCEL' },
        alert: (title, msg) => { env.alerts.push({ title, msg: String(msg) }); return env.alertAnswers.length ? env.alertAnswers.shift() : 'OK'; },
        prompt: () => ({ getSelectedButton: () => 'OK', getResponseText: () => '' }),
        createMenu: (name) => { const rec = { name, items: [], subs: [], added: false }; const m = { addItem: (l, f) => { rec.items.push([l, f]); return m; }, addSeparator: () => m, addSubMenu: (sub) => { rec.subs.push(sub._rec); rec.items.push(...sub._rec.items); return m; }, addToUi: () => { rec.added = true; env.menus.push(rec); return m; }, _rec: rec }; return m; },
      }),
    },
    PropertiesService: {
      getScriptProperties: () => {
        const bytes = (x) => Buffer.byteLength(String(x), 'utf8');
        const total = (obj) => Object.keys(obj).reduce((t, k) => t + bytes(k) + bytes(obj[k]), 0);
        const check = (k, v, next) => {
          if (bytes(v) > 9216) throw new Error('Exceeded maximum property value size (9KB): ' + k + ' ' + bytes(v));
          if (total(next) > 512000) throw new Error('Exceeded maximum property storage size (500KB)');
        };
        return {
          getProperty: (k) => (k in env.props ? env.props[k] : null),
          setProperty: (k, v) => { const next = Object.assign({}, env.props, { [k]: String(v) }); check(k, String(v), next); env.props = next; },
          setProperties: (o, del) => { const next = Object.assign({}, del ? {} : env.props); Object.keys(o).forEach(k => { check(k, String(o[k]), Object.assign({}, next)); next[k] = String(o[k]); }); check('*', '', next); env.props = next; },
          deleteProperty: (k) => { delete env.props[k]; },
          getKeys: () => Object.keys(env.props),
          getProperties: () => Object.assign({}, env.props),
        };
      },
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    MailApp: { sendEmail: (...a) => env.emails.push(a) },
    Session: { getScriptTimeZone: () => 'Asia/Tokyo', getActiveUser: () => ({ getEmail: () => 'me@example.com' }), getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
    Utilities: {
      sleep: (ms) => { env.slept += ms; },
      formatDate: (d, tz, fmt) => {
        if (fmt === 'H' && env.fakeHour !== null && env.fakeHour !== undefined) return String(env.fakeHour);
        const j = new Date(d.getTime() + 9 * 3600e3); const p = (n, l = 2) => String(n).padStart(l, '0');
        fmt = fmt.replace(/(^|[^H])H(?!H)/g, '$1' + String(j.getUTCHours()));
        return fmt.replace('yyyy', j.getUTCFullYear()).replace('MM', p(j.getUTCMonth() + 1)).replace('dd', p(j.getUTCDate())).replace('HH', p(j.getUTCHours())).replace('mm', p(j.getUTCMinutes())).replace('ss', p(j.getUTCSeconds()));
      },
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s).digest()).map(b => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' },
      newBlob: (data, type, name) => { const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data.map(b => b & 255)); const b = { getBytes: () => Array.from(buf).map(x => (x > 127 ? x - 256 : x)), getDataAsString: () => buf.toString('utf8'), _buf: buf }; return b; },
      gzip: (blob) => ctx.Utilities.newBlob(Array.from(zlib.gzipSync(blob._buf)).map(x => (x > 127 ? x - 256 : x))),
      ungzip: (blob) => ctx.Utilities.newBlob(Array.from(zlib.gunzipSync(blob._buf)).map(x => (x > 127 ? x - 256 : x))),
      base64Encode: (bytes) => Buffer.from(bytes.map(b => b & 255)).toString('base64'),
      base64Decode: (s) => Array.from(Buffer.from(s, 'base64')).map(x => (x > 127 ? x - 256 : x)),
      getUuid: () => crypto.randomUUID(),
    },
    ScriptApp: {
      WeekDay: { MONDAY: 'MONDAY' },
      getProjectTriggers: () => env.triggers,
      deleteTrigger: (t) => { env.triggers = env.triggers.filter(x => x !== t); },
      newTrigger: (fn) => { const t = { fn, getHandlerFunction: () => fn }; const b = new Proxy({}, { get: (_, k) => (k === 'create' ? () => { env.triggers.push(t); return t; } : () => b) }); return b; },
    },
    UrlFetchApp: {
      fetchAll: (reqs) => reqs.map(r => ctx.UrlFetchApp.fetch(r.url, r)),
      fetch: (url, params) => {
        if (env.noFetch) throw new Error('You do not have permission to call UrlFetchApp.fetch (simple trigger)');
        env.fetchLog.push({ url, params });
        for (const h of env.handlers) { const r = h(url, params || {}, env); if (r) return { getResponseCode: () => r.status || 200, getContentText: (cs) => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) }; }
        return { getResponseCode: () => 404, getContentText: () => 'no mock for ' + url };
      },
    },
  };
  env.ctx = vm.createContext(ctx);
  env.getSheetOrder = () => ss._order.slice();
  env.sheetValues = (n) => env.sheets[n].api.getRange(1, 1, env.sheets[n].api.getLastRow(), env.sheets[n].api.getLastColumn()).getValues();
  return env;
}

function loadGs(env, order) {
  const dir = path.join(__dirname, '..', 'core');
  let files = fs.readdirSync(dir).filter(f => f.endsWith('.gs')).sort();
  if (order === 'reverse') files.reverse();
  files.forEach(f => vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), env.ctx, { filename: f }));
  return env;
}
// ローダー方式: Loader.gs だけを読み込む（本体は fetch で取得される）
function loadLoader(env) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Loader.gs'), 'utf8'), env.ctx, { filename: 'Loader.gs' });
  return env;
}
module.exports = { createEnv, loadGs, loadLoader };
