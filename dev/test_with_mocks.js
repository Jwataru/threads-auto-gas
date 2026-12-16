'use strict';
// 使い方: node dev/test_with_mocks.js   （ネットワーク不要。GASサービスをモックして全フローを通す）
const assert = require('assert');
const vm = require('vm');
const { createEnv, loadGs, loadLoader } = require('./gas_mock');
const TVER = /TOOL_VERSION = '([\d.]+)'/.exec(require('fs').readFileSync(require('path').join(__dirname, '..', 'core', 'Version.gs'), 'utf8'))[1];
const TVER_NEXT = TVER.replace(/\d+$/, n => String(+n + 1));

// --- 偽Claude: ツール名ごとに、このツールの文面ルールを満たす出力を返す ---
let counter = 0;
const uniq = () => ++counter;
const OPEN = ['朝','昼','夕方','夜','週末','月曜','火曜','水曜','木曜','金曜','土曜','日曜','今月','今週','最近','今年','先月','来週','連休','祝日'].map((w, i) => w + String.fromCharCode(0x3042 + i) + 'ぁ');
const persona = () => 'このアカウントは、毎日をていねいに過ごしたいフォロワーに向けて、等身大の日常と気づきを短い言葉で発信します。'.repeat(2);
const fakeByTool = {
  submit_settings: (tool) => {
    const props = tool.input_schema.properties; const o = {};
    if (props.personaSummary) {
      o.personaSummary = persona();
      const ex = (n) => ({ scene: '朝の支度' + uniq(), pattern: n, text: '今日もバタバタだったけど、ちょっと休めた☺️' + uniq() });
      o.productExamples = [{ scene: '寝る前の時間', stance: 'considering', pattern: 'A', parentText: '最近ゆっくり読む時間がなくてちょっと焦る…☺️', replyText: 'こういう本から始めたら続けられるかなと気になってる' }, { scene: '休日', stance: 'considering', pattern: 'B', parentText: '休日の朝に少し早起きできた！気分がいい☺️', replyText: 'ゆっくり楽しめる一冊を探してる' }];
      o.empathyExamples = [ex('A'), ex('B')];
      o.questionExamples = [{ scene: '夜', pattern: 'A', text: '最近寝る前の時間がなかなか取れないんだよね☺️\nみなさんは何時ごろ寝てますか？' }, { scene: '朝', pattern: 'B', text: '朝のルーティンを見直したいなと思ってる☺️\nみなさんの朝の工夫、教えてほしいです🙏' }];
    }
    if (props.searchQueries) {
      o.searchQueries = Array.from({ length: 12 }, (_, i) => ({ label: '検索' + i, keyword: '絵本 ' + ['寝る前', '読み聞かせ', '3歳', '2歳', '動物', '乗り物', '食べ物', '色', '数', '季節', '友だち', 'おやすみ'][i] }));
      o.empathyThemes = Array.from({ length: 12 }, (_, i) => '朝の支度で気づいたこと その' + (i + 1));
      o.questionThemes = Array.from({ length: 12 }, (_, i) => '夜の過ごし方について聞きたいこと その' + (i + 1));
    }
    return o;
  },
  submit_tweet: (tool, d) => ({ scene: '日常', pattern: 'A', text: OPEN[uniq() % OPEN.length] + 'は頭ぱんぱん。でも夕方の空がきれいで少し落ち着いた。\n\n' + (ENDINGS[d] || '少し落ち着いた☺️') }),
  submit_question: () => ({ scene: '日常', pattern: 'A', text: OPEN[uniq() % OPEN.length] + 'は寝つきが悪くてさ、どうしようかなって思ってる☺️' + '\nみなさんは寝る前に何してますか？' }),
  submit_post: (tool, d) => { const n = uniq(); return { scene: '寝る前', stance: 'considering', pattern: 'A', parentText: OPEN[n % OPEN.length] + 'の夜、ちょっとだけ落ち着ける時間がほしいなと思ってて。毎日バタバタしてるとつい後回しになっちゃうんだよね。\n\n短い時間でもゆっくりできる何かがあれば、' + (ENDINGS[d] || '少しは気持ちが違うのかな☺️'), replyText: OPEN[(n + 7) % OPEN.length] + 'こういう一冊があるとゆっくりできそうだなと思って' }; },
  submit_best_pick: () => ({ selectedIndex: 0, reason: '雰囲気が合うから' }),
  submit_additional_themes: (tool) => ({ empathyThemes: ['追加の共感テーマ' + uniq(), '追加の共感テーマ' + uniq()], questionThemes: ['追加の問いかけテーマ' + uniq()], searchQueries: [{ label: '追加', keyword: '絵本 ' + uniq() + 'さい' }] }),
};
const ENDINGS = { relax: 'まあいっか、って思えた☺️', rule: '木曜は買い出しの日って決めたら少し楽☺️', growth: '前より少し慣れてきたかも☺️', warm: '静かな夜にほっとした☺️', next: 'よし、次はこれやってみよう☺️', cute: '必死に抵抗してくるのが可愛いw' };
const labelToId = { '割り切り・気楽オチ': 'relax', 'ちょっとした工夫・ルール化オチ': 'rule', '意外な気づき・成長実感オチ': 'growth', 'ほっこり・救われるオチ': 'warm', '次の行動への切り替えオチ': 'next', 'クスッと笑い・愛おしさオチ': 'cute' };
const seen = { designated: [], prompts: [], misbehaveOnce: false };
const designatedOf = (user) => { const m = /■ (\S+)/.exec(user || ''); return m ? labelToId[m[1]] || '' : ''; };
const claudeHandler = (url, params) => {
  if (!url.includes('anthropic.com')) return null;
  const body = JSON.parse(params.payload);
  const tool = body.tools && body.tools[0];
  const user = body.messages && body.messages[0] && body.messages[0].content;
  if (tool && (tool.name === 'submit_tweet' || tool.name === 'submit_post')) { seen.prompts.push(user); }
  if (!tool) return { body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } };
  const d = designatedOf(user);
  if (tool.name === 'submit_tweet' || tool.name === 'submit_post') seen.designated.push(d);
  let input = fakeByTool[tool.name](tool, d);
  if (d && d !== 'relax' && seen.misbehaveOnce) { seen.misbehaveOnce = false; seen.misbehaved = true; input = JSON.parse(JSON.stringify(input).replace(/(☺️|は頭ぱんぱん)/, '$1。まあいっか')); if (tool.name === 'submit_tweet') input.text = input.text + '\nまあいっか'; else input.parentText = input.parentText + '\nまあいっか'; }
  return { body: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: tool.name, input }] } };
};
let postSeq = 0;
const threadsHandler = (url, params) => {
  if (!url.includes('graph.threads.net')) return null;
  if (url.includes('/me?')) return { body: { id: 'u1', username: 'tester' } };
  if (url.includes('refresh_access_token')) return { body: { access_token: 'NEW', expires_in: 5184000 } };
  if (url.includes('threads_publish')) return { body: { id: 'pub' + (++postSeq) } };
  if (url.includes('/threads')) return { body: { id: 'cont' + (++postSeq) } };
  if (/\/cont\d+\?/.test(url)) return { body: { status: 'FINISHED' } };
  return { body: { status: 'FINISHED' } };
};
const rakutenItems = Array.from({ length: 12 }, (_, i) => ({ title: 'テスト絵本' + i, author: '著者' + i, isbn: '97840000000' + String(10 + i), itemPrice: 1000 + i, itemCaption: 'やさしいお話です', itemUrl: 'https://books.rakuten.co.jp/rb/' + i, affiliateUrl: 'https://hb.afl.rakuten.co.jp/x/' + i }));
const rakutenHandler = (url) => (url.includes('rakuten.co.jp') && !url.includes('hb.afl') ? { body: { Items: rakutenItems.map(Item => ({ Item })), count: 12 } } : null);

function fresh(order) {
  const env = createEnv({ handlers: [claudeHandler, threadsHandler, rakutenHandler] });
  loadGs(env, order);
  const run = (code) => vm.runInContext(code, env.ctx);
  ['ANTHROPIC_API_KEY', 'ACCESS_TOKEN', 'RAKUTEN_APP_ID', 'RAKUTEN_ACCESS_KEY', 'RAKUTEN_AFFILIATE_ID', 'RAKUTEN_REFERER'].forEach(k => { env.props[k] = 'secret-' + k; });
  return { env, run };
}
let pass = 0;
function setSetting(key, value) {
  const { env, run } = CUR;
  const sh = env.sheets['設定'].api; const vals = sh.getRange(1, 1, sh.getLastRow(), 4).getValues();
  let i = vals.findIndex(r => r[3] === key);
  if (i < 0) { i = vals.length; sh.getRange(i + 1, 1, 1, 4).setValues([[key, '', '', key]]); } // シートに出さない項目は、行を足して値を入れる（旧版で変更済みの状態）
  sh.getRange(i + 1, 2).setValue(value); run('resetSettingsCache_()');
}
function setSettingIn(env, run, key, value) {
  const sh = env.sheets['設定'].api; const vals = sh.getRange(1, 1, sh.getLastRow(), 4).getValues();
  let i = vals.findIndex(r => r[3] === key);
  if (i < 0) { i = vals.length; sh.getRange(i + 1, 1, 1, 4).setValues([[key, '', '', key]]); }
  sh.getRange(i + 1, 2).setValue(value); run('resetSettingsCache_()');
}
let CUR;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (e) { console.log('FAIL  ' + name + '\n' + (e.stack || e).toString().split('\n').slice(0, 6).join('\n')); process.exitCode = 1; } };

for (const order of ['normal', 'reverse']) {
  console.log('== load order: ' + order);
  const { env, run } = (CUR = fresh(order));
  t('onOpen builds menu (strict Ui mock)', () => { run('onOpen()'); });
  t('setupSheets creates sheets', () => {
    const r = run('setupSheets()');
    assert(Array.isArray(r));
    ['設定', '生成設定', 'テーマ管理', '例文', '投稿履歴', 'ログ', 'はじめに'].forEach(n => assert(env.sheets[n], 'missing sheet ' + n));
  });
  t('setupSheets idempotent + keeps buyer edits', () => {
    const sh = env.sheets['設定'].api; const vals = sh.getRange(1, 1, sh.getLastRow(), 4).getValues();
    const row = vals.findIndex(r => r[3] === 'WEIGHT_QUESTION'); assert(row > 0);
    sh.getRange(row + 1, 2).setValue(7);
    run('setupSheets()');
    assert.strictEqual(Number(run("getSetting_('WEIGHT_QUESTION')")), 7);
  });
  if (order === 'normal') {
    t('refreshSettings generates themes/examples', () => {
      const r = run('refreshSettings({confirm:false})');
      assert(r && r.saved, JSON.stringify(r));
      assert(env.sheets['テーマ管理'].api.getLastRow() > 3);
      assert(env.sheets['例文'].api.getLastRow() > 1);
    });
    t('settings: soft-only issues are accepted on the last attempt, hard issues are not', () => {
      const orig = fakeByTool.submit_settings;
      fakeByTool.submit_settings = (tool) => { const o = orig(tool); if (o.questionExamples) o.questionExamples[0].text = 'お子さんが寝ないんだよね☺️\nみなさんはどうしてますか？'; return o; };
      assert(run('refreshSettings({confirm:false})').saved);
      fakeByTool.submit_settings = (tool) => { const o = orig(tool); if (o.productExamples) o.productExamples[0].replyText = 'そうですよね'; return o; };
      assert.throws(() => run('refreshSettings({confirm:false, fresh:true})'));
      fakeByTool.submit_settings = orig;
      assert(run('refreshSettings({confirm:false, fresh:true})').saved);
    });
    t('preview empathy / question / product do not record history', () => {
      const before = env.sheets['投稿履歴'].api.getLastRow();
      ['previewPostEmpathy()', 'previewPostQuestion()', 'previewPostOnce()'].forEach(c => { const r = run(c); assert.strictEqual(r.status, 'プレビュー', c); assert(r.text); });
      assert.strictEqual(env.sheets['投稿履歴'].api.getLastRow(), before);
      assert(!env.fetchLog.some(f => f.url.includes('threads_publish')));
    });
    t('real posts (3 kinds) record history and publish', () => {
      ['testPostEmpathy()', 'testPostQuestion()', 'testPostOnce()'].forEach(c => { const r = run(c); assert(/成功|親のみ/.test(r.status), c + ' ' + JSON.stringify(r)); });
      const h = env.sheetValues('投稿履歴'); assert.strictEqual(h.length, 4);
      assert(env.fetchLog.filter(f => f.url.includes('threads_publish')).length >= 3);
    });
    t('product post is not repeated (dedup)', () => {
      try { for (let i = 0; i < 3; i++) run('testPostOnce()'); } catch (e) { console.log(env.sheetValues('ログ').slice(-12).map(r => r.join(' | ')).join('\n')); throw e; }
      const h = env.sheetValues('投稿履歴').slice(1); const hdr = env.sheetValues('投稿履歴')[0];
      const ki = hdr.indexOf('商品キー'); const keys = h.map(r => r[ki]).filter(Boolean);
      assert.strictEqual(new Set(keys).size, keys.length, 'duplicate product keys: ' + keys);
    });
    t('trigger handler event arg is ignored', () => { run('runScheduledPost({triggerUid:"1"})'); });
    t('setupTriggers / removeTriggers', () => { run('setupTriggers()'); assert(env.triggers.length >= 1); run('setupTriggers()'); const n = env.triggers.filter(x => x.fn === 'runScheduledPost').length; assert.strictEqual(n, 3); run('removeTriggers()'); assert(env.triggers.every(x => x.fn === 'menuSlot1'), 'only the status edit trigger remains'); });
    t('migration preserves data and adds missing columns/rows', () => {
      const sh = env.sheets['設定'].api; const n = sh.getLastRow();
      // 1行消して、買い手の値を変えておく
      const vals = sh.getRange(1, 1, n, 4).getValues(); const idx = vals.findIndex(r => r[3] === 'COOLDOWN_DAYS');
      env.sheets['設定'].grid.splice(idx, 1);
      const rep = run('runMigration({backup:false})');
      assert(rep && rep.report, JSON.stringify(rep));
      assert.strictEqual(Number(run("getSetting_('WEIGHT_QUESTION')")), 7, 'buyer value must survive');
      assert.strictEqual(Number(run("getSetting_('COOLDOWN_DAYS')")), 30);
      const before = env.sheetValues('投稿履歴').length; run('runMigration({backup:false})'); assert.strictEqual(env.sheetValues('投稿履歴').length, before);
    });
    t('versioned MIGRATIONS run once, in order, and are recorded', () => {
      run("globalThis.__ran = []; SCHEMA_VERSION = 4; MIGRATIONS.push({ to: 3, name: 'm3', run: function () { __ran.push(3); } }, { to: 4, name: 'm4', run: function () { __ran.push(4); } });");
      assert.strictEqual(run('isSchemaCurrent_()'), false);
      run('runMigration({backup:false})'); run('runMigration({backup:false})');
      assert.strictEqual(run('JSON.stringify(__ran)'), '[3,4]');
      assert.strictEqual(run('getAppliedSchemaVersion_()'), 4);
      assert.strictEqual(run('isSchemaCurrent_()'), true);
    });
    t('appendThemes (manual, dry-run safe)', () => { const r = run('appendThemes()'); assert(r && typeof r.appended === 'boolean', JSON.stringify(r)); });
    t('updateThemeUsage / diagnose / guide sheet', () => { run('updateThemeUsage()'); const l = run('diagnoseLines_()'); assert(l.length > 5); assert(l.some(x => /Claudeのモデル: claude-haiku-5-5/.test(x)), 'model shown in status'); run('refreshGuideSheet_()'); assert(env.sheets['はじめに'].api.getLastRow() > 10); });
    t('checkConnections_ all OK', () => { const l = run('checkConnections_()'); assert(l.every(x => x.startsWith('✔')), l.join('\n')); });
    t('secrets never appear in logs', () => { const logs = JSON.stringify(env.sheetValues('ログ')); assert(!/secret-ANTHROPIC|secret-ACCESS/.test(logs)); });
    t('Threads publish is never retried', () => {
      const e2 = fresh('normal'); e2.run('setupSheets()'); e2.run('refreshSettings({confirm:false})');
      e2.env.handlers.unshift((u) => (u.includes('threads_publish') ? { status: 500, body: 'boom' } : null));
      let threw = false; try { const r = e2.run('testPostEmpathy()'); threw = /失敗/.test(r && r.status); } catch (e) { threw = true; }
      assert(threw);
      assert.strictEqual(e2.env.fetchLog.filter(f => f.url.includes('threads_publish')).length, 1);
    });
  }
}

// ================= オチの多様化・v1シートからのマイグレーション =================
console.log('== endings / upgrade from v1 sheet');
{
  const { env, run } = (CUR = fresh('normal'));
  run('setupSheets()'); run('refreshSettings({confirm:false})');
  const H = () => env.sheetValues('投稿履歴');
  const col = (n) => H()[0].indexOf(n);

  t('classifier: inferEndingType_ on sample endings', () => {
    const c = (txt) => run('inferEndingType_(' + JSON.stringify(txt) + ')');
    assert.strictEqual(c('今日もバタバタ。\n\nまあいっか、完璧じゃなくていいよね'), 'relax');
    assert.strictEqual(c('洗濯は木曜だけって決めたら楽になった'), 'rule');
    assert.strictEqual(c('前より少し慣れてきたかも'), 'growth');
    assert.strictEqual(c('静かな夜にほっとした'), 'warm');
    assert.strictEqual(c('よし、次はこれやってみよう'), 'next');
    assert.strictEqual(c('必死に抵抗してくるのが意味わからなくて可愛いw'), 'cute');
    assert.strictEqual(c('今日は雨だった'), '');
    assert.strictEqual(c(''), '');
  });

  t('chooseEnding_: never repeats the last type; relax not within last 2; relax is rare', () => {
    const mk = (ids) => ids.map((id, i) => ({ kind: 'empathy', postedAtMs: 1000 + i, status: '成功', parentText: 'x', endingType: id, scene: '' }));
    const pick = (hist, r) => run('chooseEnding_(' + JSON.stringify(hist) + ', function(){ return ' + r + '; }).id');
    for (let r = 0; r < 1; r += 0.05) {
      assert.notStrictEqual(pick(mk(['rule']), r), 'rule');
      assert.notStrictEqual(pick(mk(['relax', 'warm']), r), 'relax');
      assert.notStrictEqual(pick(mk(['relax']), r), 'relax');
    }
    // 履歴が空でもエラーにならない
    assert(run('chooseEnding_([]).id'));
    // 乱数で十分回して、割り切りの割合が均等(1/6)より低い
    let relax = 0; const N = 600; // 乱数を使わず、0〜1 を等間隔に並べて確率を数える（確率 0.5/5.5≒9% になるはず）
    for (let i = 0; i < N; i++) if (run('chooseEnding_([], function(){ return ' + (i + 0.5) / N + '; }).id') === 'relax') relax++;
    assert(relax / N < 0.12 && relax / N > 0.05, 'relax share ' + relax / N);
  });

  t('ENDING_ENABLED=FALSE disables designation', () => { setSetting('ENDING_ENABLED', false); assert.strictEqual(run('chooseEnding_([])'), null); setSetting('ENDING_ENABLED', true); });

  t('new posts record オチの型 / オチ型の由来 / ツールver and prompts carry the designated type', () => {
    seen.designated.length = 0; seen.prompts.length = 0;
    ['testPostEmpathy()', 'testPostOnce()', 'testPostEmpathy()', 'testPostOnce()'].forEach(c => run(c));
    const rows = H().slice(1);
    const ti = col('オチの型'), oi = col('オチ型の由来'), vi = col('ツールver');
    assert(ti > 0 && oi > 0 && vi > 0);
    rows.forEach(r => { assert(r[ti], 'ending recorded'); assert.strictEqual(r[oi], '指定'); assert.strictEqual(r[vi], run('TOOL_VERSION')); });
    assert(seen.prompts.every(p => /今回のオチ・展開の型/.test(p)));
    const seq = rows.map(r => r[ti]);
    for (let i = 1; i < seq.length; i++) assert.notStrictEqual(seq[i], seq[i - 1], 'consecutive same ending: ' + seq.join(' > '));
    assert(!/後で/.test(JSON.stringify(rows)));
  });

  t('non-designated relax phrase triggers a retry and is not posted', () => {
    setSetting('ENDING_TYPES_ENABLED', 'rule,growth,warm,next,cute'); // relax を除外 → 指定は必ず relax 以外（乱数に依存しない）
    seen.misbehaveOnce = true; seen.misbehaved = false;
    const countCalls = () => env.fetchLog.filter(f => f.url.includes('anthropic') && /submit_tweet/.test(f.params.payload || '')).length;
    const before = countCalls();
    const r = run('testPostEmpathy()');
    assert(seen.misbehaved, 'misbehave path must be exercised');
    assert(countCalls() - before >= 2, 'expected a retry');
    assert(!/まあいっか/.test(r.text), 'relax phrase must not be posted: ' + r.text);
    seen.misbehaveOnce = false;
    setSetting('ENDING_TYPES_ENABLED', 'relax,rule,growth,warm,next,cute');
  });

  t('upgrade from a v1 sheet: old rows survive, blanks do not break anything', () => {
    // v1 を再現: 新3列を消し、バージョンを 1 に戻し、設定の ENDING_* 行も消す。本文の末尾はまちまち
    const g = env.sheets['投稿履歴'];
    const keep = g.grid[0].map((h, i) => ['オチの型', 'オチ型の由来', 'ツールver'].includes(h) ? -1 : i).filter(i => i >= 0);
    const oldRows = g.grid.map(row => keep.map(i => row[i]));
    oldRows.push(['2026-11-01 08:00:00', '共感', 'T', '朝はバタバタ。\n\nまあいっか', '', '', '', '', '', '', '', '', '', '成功', '自動', '', 'A', '', '', '', 'ai', 'm', ''].slice(0, keep.length));
    oldRows.push(['2026-11-02 08:00:00', '共感', 'T', '昨日より少し慣れてきた気がする', '', '', '', '', '', '', '', '', '', '成功', '自動', '', 'A', '', '', '', 'ai', 'm', ''].slice(0, keep.length));
    oldRows.push(['2026-11-03 08:00:00', '共感', 'T', '今日は雨だった', '', '', '', '', '', '', '', '', '', '成功', '自動', '', 'A', '', '', '', 'ai', 'm', ''].slice(0, keep.length));
    g.grid = oldRows;
    run("writeGeneratedKv_('SCHEMA_VERSION_APPLIED', 1)"); run("writeGeneratedKv_('TOOL_VERSION_APPLIED', '1.0.0')");
    assert.strictEqual(run('isSchemaCurrent_()'), false);
    const snapshot = null;
    // マイグレーション前（新しい列が無い履歴）でも、読み込み・抽選・履歴追記が落ちない
    assert(run('chooseEnding_(loadHistoryRecords_()).id'));
    run("appendHistoryRecord_({kind:'empathy', postedAtMs: Date.now(), status:'成功', parentText:'列が無い間の投稿', endingType:'warm'})");
    assert(!H()[0].includes('オチの型'), 'appending must not create columns');
    run("writeGeneratedKv_('SCHEMA_VERSION_APPLIED', 1)");
    const beforeMig = JSON.stringify(env.sheets['投稿履歴'].grid.map(row => row.slice(0, keep.length)));
    // 差分アップデート
    const r = run('migrateAll({backup:false})');
    assert(r.report.some(l => /v1 → v2/.test(l)), r.report.join('\n'));
    const h = H(); assert(h[0].includes('オチの型') && h[0].includes('オチ型の由来') && h[0].includes('ツールver'));
    // 既存行は1セルも変わっていない（旧列部分）
    const afterOld = JSON.stringify(h.map(row => keep.map((_, i) => row[i])));
    assert.strictEqual(afterOld, beforeMig);
    assert.strictEqual(run("getSetting_('ENDING_ENABLED')"), true);
    assert.strictEqual(run('getAppliedSchemaVersion_()'), 2);
    // 2回目は何も壊さない
    run('migrateAll({backup:false})');
    assert.strictEqual(JSON.stringify(H().map(row => keep.map((_, i) => row[i]))), afterOld);
  });

  t('past rows are estimated in memory (preview shows 推定) without writing to the sheet', () => {
    const lines = run('previewNextEnding()').join('\n');
    assert(/本文から推定/.test(lines), lines);
    const tiBefore = col('オチの型');
    assert(H().slice(1, 4).every(r => r[tiBefore] === ''), 'sheet must stay blank until the user opts in');
  });

  t('fillEndingTypes: dry-run writes nothing; real run fills blanks only, never overwrites', () => {
    const snap = JSON.stringify(H());
    const dry = run('fillEndingTypes({dryRun:true})');
    assert(dry.filled >= 2 && dry.unknown >= 1, JSON.stringify(dry));
    assert.strictEqual(JSON.stringify(H()), snap);
    // 手で入れた値は守る
    const ti = col('オチの型'); const rowIdx = H().findIndex(r => /昨日より少し慣れて/.test(r[3]));
    env.sheets['投稿履歴'].grid[rowIdx][ti] = 'ほっこり・救われるオチ';
    const r = run('fillEndingTypes({})');
    const h = H();
    assert.strictEqual(h[rowIdx][ti], 'ほっこり・救われるオチ');
    const relaxRow = h.find(x => /まあいっか$/.test(x[3]));
    assert.strictEqual(relaxRow[ti], '割り切り・気楽オチ'); assert.strictEqual(relaxRow[col('オチ型の由来')], '推定');
    const unknownRow = h.find(x => /雨だった/.test(x[3])); assert.strictEqual(unknownRow[ti], '');
    assert(h.every((row, i) => i === 0 || row[3] !== undefined));
    assert(r.filled >= 1);
  });

  t('estimated relax endings are counted: relax is avoided right after a relax row', () => {
    const hist = [{ kind: 'empathy', postedAtMs: 5, status: '成功', parentText: '朝はバタバタ。\n\nまあいっか', endingType: '' }];
    for (let r = 0; r < 1; r += 0.1) assert.notStrictEqual(run('chooseEnding_(' + JSON.stringify(hist) + ', function(){return ' + r + ';}).id'), 'relax');
  });

  t('showVersion warns when sheet is behind code', () => {
    run("writeGeneratedKv_('SCHEMA_VERSION_APPLIED', 1)");
    assert(run('showVersion()').join('\n').includes('マイグレーション'));
    run('migrateAll({})');
    assert(!run('showVersion()').join('\n').includes('⚠'));
  });
}

// ================= リモート読み込み（Loader.gs）経由 =================
console.log('== loader');
{
  const os = require('os'); const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
  const { build, serialize } = require('../tools/gen_manifest');
  const CORE = path.join(__dirname, '..', 'core');
  const BASE = 'https://raw.githubusercontent.com/test-user/test-repo/main/gas_version/core/';
  const SECRET_KEYS = ['ANTHROPIC_API_KEY', 'ACCESS_TOKEN', 'RAKUTEN_APP_ID', 'RAKUTEN_ACCESS_KEY', 'RAKUTEN_AFFILIATE_ID', 'RAKUTEN_REFERER'];

  function makeRemote() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-'));
    fs.readdirSync(CORE).filter(f => f.endsWith('.gs')).forEach(f => fs.copyFileSync(path.join(CORE, f), path.join(dir, f)));
    const r = {
      dir, down: false, corrupt: null,
      publish() { fs.writeFileSync(path.join(dir, 'manifest.json'), serialize(build(dir))); },
      edit(file, fn) { fs.writeFileSync(path.join(dir, file), fn(fs.readFileSync(path.join(dir, file), 'utf8'))); },
    };
    r.publish();
    r.loaderText = fs.readFileSync(path.join(__dirname, '..', 'Loader.gs'), 'utf8');
    r.handler = (url) => {
      if (url === BASE.replace(/core\/$/, '') + 'Loader.gs') return r.loaderMissing ? { status: 404, body: 'nf' } : { body: r.loaderText };
      if (!url.startsWith(BASE)) return null;
      if (r.down) return { status: 503, body: 'down' };
      const name = url.slice(BASE.length); const f = path.join(dir, name);
      if (!fs.existsSync(f)) return { status: 404, body: 'not found' };
      let body = fs.readFileSync(f, 'utf8'); if (r.corrupt === name) body += '\n// tampered';
      return { body };
    };
    return r;
  }
  function freshLoader(opts = {}) {
    const remote = opts.remote || makeRemote();
    const env = createEnv({ handlers: [remote.handler, claudeHandler, threadsHandler, rakutenHandler] });
    loadLoader(env);
    const run = (code) => vm.runInContext(code, env.ctx);
    env.props.CORE_BASE_URL = BASE;
    if (!opts.noSecrets) SECRET_KEYS.forEach(k => { env.props[k] = 'secret-' + k; });
    const newExecution = () => run('loader_core_ = null');
    const expire = () => { const m = JSON.parse(env.props.CORE_META); m.fetchedAt = Date.now() - 7 * 3600e3; env.props.CORE_META = JSON.stringify(m); };
    const fetches = () => env.fetchLog.filter(f => f.url.startsWith(BASE)).length;
    const gens = () => new Set(Object.keys(env.props).filter(k => /^CORE_G/.test(k)).map(k => k.split('_')[1]));
    return { env, run, remote, newExecution, expire, fetches, gens };
  }

  t('static: every entry is wired (menu handlers / CORE_ENTRIES / Loader stubs / triggers / manifest)', () => {
    const loaderSrc = fs.readFileSync(path.join(__dirname, '..', 'Loader.gs'), 'utf8');
    const loaderFns = new Set([...loaderSrc.matchAll(/^function ([A-Za-z0-9_]+)\(/gm)].map(m => m[1]));
    const entries = vm.runInNewContext(fs.readFileSync(path.join(CORE, 'Entry.gs'), 'utf8') + '\nCORE_ENTRIES');
    const menuSrc = fs.readFileSync(path.join(CORE, 'Menu.gs'), 'utf8');
    const handlers = [...menuSrc.matchAll(/addItem\('[^']*', '([^']*)'\)/g)].map(m => m[1]);
    assert(handlers.length >= 15);
    const loaderOwned = ['loaderForceRefresh', 'loaderClearCache', 'loaderShowStatus'];
    handlers.forEach(h => assert(loaderFns.has(h), 'Loader.gs lacks a function for menu item: ' + h));
    handlers.filter(h => !loaderOwned.includes(h) && !/^menuSlot\d$/.test(h)).forEach(h => assert(entries.includes(h), 'CORE_ENTRIES lacks menu handler: ' + h));
    const mainSrc = fs.readFileSync(path.join(CORE, 'Main.gs'), 'utf8');
    [...mainSrc.matchAll(/newTrigger\('([^']+)'\)/g)].forEach(m => { assert(loaderFns.has(m[1]), 'Loader lacks trigger handler ' + m[1]); assert(entries.includes(m[1])); });
    entries.forEach(n => assert(loaderFns.has(n), 'Loader.gs lacks entry function: ' + n));
    const { run } = fresh('normal');
    entries.forEach(n => assert.strictEqual(run('typeof ' + n), 'function', 'core lacks function ' + n));
    Object.values(JSON.parse(run('JSON.stringify(CORE_SLOTS)'))).forEach(fn => assert.strictEqual(run('typeof ' + fn), 'function', 'slot target missing: ' + fn));
    // Loader の入口は CORE_ENTRIES / ローダー専用 / 予備枠 のどれか
    const stubs = [...loaderSrc.matchAll(/^function ([A-Za-z0-9_]+)\(\) \{ return loader_call_\('([A-Za-z0-9_]+)'/gm)];
    stubs.forEach(m => { assert.strictEqual(m[1], m[2]); assert(entries.includes(m[1]) || /^menuSlot[1-8]$/.test(m[1]), 'orphan stub ' + m[1]); });
    assert(stubs.length >= entries.length - 1);
    assert.strictEqual(execSyncCheck(), true);
    function execSyncCheck() { return serialize(build()) === fs.readFileSync(path.join(CORE, 'manifest.json'), 'utf8'); }
  });

  t('first open without cache: onOpen does not fetch and shows the minimal menu', () => {
    const L = freshLoader();
    L.env.noFetch = true;
    L.run('onOpen()');
    const m = L.env.menus[L.env.menus.length - 1];
    assert(m && m.added && m.items.some(i => i[1] === 'loaderForceRefresh'));
    assert.strictEqual(L.env.fetchLog.length, 0);
  });

  t('menu click: force refresh fetches, verifies, caches (chunked ≤9KB) and rebuilds the full menu', () => {
    const L = freshLoader();
    L.run('loaderForceRefresh()');
    assert(L.env.props.CORE_META, 'meta saved');
    assert.strictEqual(L.gens().size, 1);
    const chunks = Object.keys(L.env.props).filter(k => /^CORE_G/.test(k));
    assert(chunks.length > 5);
    chunks.forEach(k => assert(L.env.props[k].length <= 8000));
    const total = Object.keys(L.env.props).reduce((a, k) => a + Buffer.byteLength(k + L.env.props[k]), 0);
    assert(total < 250000, 'cache bytes ' + total);
    const m = L.env.menus[L.env.menus.length - 1];
    assert(m.items.some(i => i[1] === 'menuSetup') && m.items.some(i => i[1] === 'menuMigrate'));
    assert(/取り込みました|本体コードを取得/.test(L.env.alerts.map(a => a.title + a.msg).join('')));
  });

  t('onOpen with cache: builds the full menu with NO network access', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution();
    const n = L.env.fetchLog.length; L.env.noFetch = true; L.env.menus.length = 0;
    L.run('onOpen()');
    assert.strictEqual(L.env.fetchLog.length, n);
    assert(L.env.menus[0].items.some(i => i[1] === 'menuRunNow'));
  });

  t('core runs inside a closure: no global leakage, stubs reach the core', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution();
    L.run('setupSheets()');
    assert(L.env.sheets['設定'] && L.env.sheets['投稿履歴']);
    assert.strictEqual(L.run('typeof getSettings_'), 'undefined');
    assert.strictEqual(L.run('typeof chooseEnding_'), 'undefined');
    assert.strictEqual(L.run('typeof setupSheets'), 'function');
  });

  t('TTL: within TTL no fetch; expired + unchanged = manifest only; changed = new version cached, one generation kept', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()');
    const f0 = L.fetches();
    L.newExecution(); L.run('showVersion()'); assert.strictEqual(L.fetches(), f0, 'no fetch within TTL');
    L.expire(); L.newExecution(); L.run('showVersion()');
    assert.strictEqual(L.fetches(), f0 + 1, 'manifest only when unchanged');
    assert(Date.now() - JSON.parse(L.env.props.CORE_META).fetchedAt < 60000, 'fetchedAt refreshed');
    // 開発者が push
    L.remote.edit('Version.gs', x => x.replace("TOOL_VERSION = '" + TVER + "'", "TOOL_VERSION = '9.9.9'")); L.remote.publish();
    L.expire(); L.newExecution();
    assert(L.run('showVersion()').join('\n').includes('v9.9.9'));
    assert.strictEqual(L.gens().size, 1, 'old generation cleaned up');
    assert.strictEqual(JSON.parse(L.env.props.CORE_META).version, '9.9.9');
  });

  t('fallback: GitHub down → runs from cache and records the error; force refresh fails but keeps the cache', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()');
    const metaBefore = JSON.parse(L.env.props.CORE_META).gen + JSON.parse(L.env.props.CORE_META).hash;
    L.remote.down = true; L.expire(); L.newExecution();
    assert(L.run('showVersion()').join('\n').includes('v' + TVER), 'ran from cache');
    assert(/HTTP 503/.test(L.run('loader_lastError_()')));
    L.run('menuDiagnose()'); assert(L.env.alerts[L.env.alerts.length - 1].msg.includes('最新取得に失敗'));
    L.alertsBefore = L.env.alerts.length; L.run('loaderForceRefresh()');
    assert(/取得に失敗/.test(L.env.alerts[L.env.alerts.length - 1].title));
    assert.strictEqual(JSON.parse(L.env.props.CORE_META).gen + JSON.parse(L.env.props.CORE_META).hash, metaBefore, 'cache untouched');
    L.remote.down = false; L.newExecution(); L.run('loaderForceRefresh()');
    assert.strictEqual(L.run('loader_lastError_()'), '');
  });

  t('integrity: a file that does not match the manifest is rejected (cache kept)', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution();
    L.remote.edit('Version.gs', x => x.replace("TOOL_VERSION = '" + TVER + "'", "TOOL_VERSION = '8.8.8'")); L.remote.publish();
    L.remote.corrupt = 'Poster.gs'; L.expire();
    assert(L.run('showVersion()').join('\n').includes('v' + TVER), 'still on cached version');
    assert(/一致しません/.test(L.run('loader_lastError_()')));
    // manifest を更新し忘れた場合も同様に弾く
    L.remote.corrupt = null; L.remote.edit('Poster.gs', x => x + '\n// edited but manifest not regenerated\n'); L.expire(); L.newExecution();
    assert(L.run('showVersion()').join('\n').includes('v' + TVER));
    assert(/一致しません/.test(L.run('loader_lastError_()')));
  });

  t('compat: a core that needs a newer Loader is not adopted (cache keeps running; first run explains)', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution();
    L.remote.edit('Version.gs', x => x.replace("REQUIRED_LOADER_VERSION = '1.0.0'", "REQUIRED_LOADER_VERSION = '9.0.0'")); L.remote.publish(); L.expire();
    L.run('showVersion()');
    assert(/Loader\.gs/.test(L.run('loader_lastError_()')));
    assert.strictEqual(JSON.parse(L.env.props.CORE_META).loaderMin, '1.0.0');
    const F = freshLoader({ remote: L.remote });
    assert.throws(() => F.run('setupSheets()'), /Loader\.gs/);
  });

  t('corrupted cache: onOpen degrades to the minimal menu; the next normal run self-heals', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution();
    delete L.env.props[Object.keys(L.env.props).filter(k => /^CORE_G/.test(k))[2]];
    L.env.noFetch = true; L.env.menus.length = 0; L.run('onOpen()');
    assert(L.env.menus[0].items.some(i => i[1] === 'loaderForceRefresh') && !L.env.menus[0].items.some(i => i[1] === 'menuSetup'));
    L.env.noFetch = false; L.newExecution(); L.run('setupSheets()');
    assert(L.env.sheets['設定']);
    L.newExecution(); L.env.noFetch = true; L.env.menus.length = 0; L.run('onOpen()');
    assert(L.env.menus[0].items.some(i => i[1] === 'menuSetup'));
  });

  t('clear cache (confirmed) removes only loader keys, never secrets or settings', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()');
    L.env.alertAnswers.push('YES'); L.run('loaderClearCache()');
    assert(!L.env.props.CORE_META && !Object.keys(L.env.props).some(k => /^CORE_G/.test(k)));
    SECRET_KEYS.forEach(k => assert(L.env.props[k]));
    assert(L.env.props.CORE_BASE_URL);
  });

  t('manifest order does not matter (files concatenated in reverse still work)', () => {
    const remote = makeRemote(); const m = JSON.parse(fs.readFileSync(path.join(remote.dir, 'manifest.json'), 'utf8'));
    m.files.reverse(); m.hash = crypto.createHash('sha256').update(m.files.map(f => f.name + ':' + f.sha256).join('\n')).digest('hex');
    fs.writeFileSync(path.join(remote.dir, 'manifest.json'), JSON.stringify(m));
    const L = freshLoader({ remote }); L.run('loaderForceRefresh()'); L.newExecution();
    L.run('setupSheets()'); assert(L.env.sheets['設定']);
  });

  t('placeholder / invalid base URL gives a clear message', () => {
    const L = freshLoader(); delete L.env.props.CORE_BASE_URL;
    assert.throws(() => L.run('setupSheets()'), /未設定|取得できませんでした/);
    L.env.props.CORE_BASE_URL = 'http://insecure.example/';
    assert.throws(() => L.run('setupSheets()'), /https/);
  });

  t('end-to-end through the loader: settings, 3 post kinds, scheduled run with trigger event, migration with fresh fetch', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution();
    L.run('setupSheets()'); assert(L.run('refreshSettings({confirm:false})').saved);
    ['testPostEmpathy()', 'testPostQuestion()', 'testPostOnce()'].forEach(c => assert(/成功|親のみ/.test(L.run(c).status), c));
    L.run('runScheduledPost({triggerUid:"1"})');
    L.run('previewPostOnce()');
    const hdr = L.env.sheetValues('投稿履歴')[0];
    assert(hdr.includes('オチの型') && hdr.includes('ツールver'));
    // 差分アップデート: TTL内でも最新を取りに行く
    L.newExecution(); const f0 = L.fetches();
    const r = L.run('migrateAll({backup:false})');
    assert(L.fetches() > f0, 'migrateAll fetched the latest first');
    assert(r.report.length);
    L.newExecution(); const f1 = L.fetches(); L.env.alertAnswers.push('NO');
    L.run('menuMigrate()'); assert(L.fetches() > f1, 'menuMigrate fetched the latest first');
  });

  t('new release is picked up by migrateAll and the sheet follows (additive settings row, data kept)', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()'); L.run('refreshSettings({confirm:false})'); L.run('testPostEmpathy()');
    const histBefore = JSON.stringify(L.env.sheetValues('投稿履歴'));
    L.remote.edit('Config.gs', x => x.replace("  { key: 'ENDING_ENABLED'", "  { key: 'NEW_FEATURE_FLAG', section: 'advanced', label: '新機能', type: 'bool', def: true, desc: 'テスト用の新しい設定' },\n  { key: 'ENDING_ENABLED'").replace("var SETTING_VISIBLE_KEYS = [", "var SETTING_VISIBLE_KEYS = ['NEW_FEATURE_FLAG', "));
    L.remote.edit('Version.gs', x => x.replace("TOOL_VERSION = '" + TVER + "'", "TOOL_VERSION = '" + TVER_NEXT + "'")); L.remote.publish();
    L.newExecution(); L.run('migrateAll({backup:false})');
    const keys = L.env.sheetValues('設定').map(r => r[3]);
    assert(keys.includes('NEW_FEATURE_FLAG'));
    assert.strictEqual(JSON.stringify(L.env.sheetValues('投稿履歴')), histBefore);
    assert(L.run('showVersion()').join('\n').includes('v' + TVER_NEXT));
  });

  t('required properties check (inside the diagnosis): missing keys are listed with how to set them; values are never shown', () => {
    const L = freshLoader({ noSecrets: true }); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()');
    L.run('menuDiagnose()');
    let msg = L.env.alerts[L.env.alerts.length - 1].msg;
    assert(/✖ ANTHROPIC_API_KEY/.test(msg) && /スクリプト プロパティ/.test(msg) && /✖ APIキー・トークン/.test(msg));
    assert.throws(() => L.run('testPostEmpathy()'), /未設定のキー.*ANTHROPIC_API_KEY/);
    SECRET_KEYS.forEach(k => { L.env.props[k] = 'v-' + k; });
    L.run('menuDiagnose()'); msg = L.env.alerts[L.env.alerts.length - 1].msg;
    assert(/✔ APIキー・トークン/.test(msg) && !/未設定のキーがあります/.test(msg) && !/v-ANTHROPIC/.test(msg));
  });

  t('themes/examples sheets: checkbox-only rows are not data (real Sheets counts them in getLastRow); regeneration keeps data at the top; legacy pushed-down data is compacted', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    assert(env.sheets['テーマ管理'].api.getLastRow() > 500, 'mock reproduces the real getLastRow inflation');
    assert(run('refreshSettings({confirm:false})').saved);
    const rowsInfo = () => JSON.parse(run("JSON.stringify(['テーマ管理','例文'].map(function (n) { var t = n === '例文' ? { rows: readExampleRows_().examples } : readTable_(n); return { n: t.rows.length, first: t.rows.length ? t.rows[0]._row : 0, last: t.rows.length ? t.rows[t.rows.length - 1]._row : 0, blank: t.rows.filter(function (r) { return !String(r['テーマ／ラベル'] || r['本文（親投稿・つぶやき）'] || '').trim(); }).length }; }))"));
    let info = rowsInfo();
    assert.strictEqual(info[0].blank, 0, 'no blank (checkbox-only) rows are treated as theme data');
    assert.strictEqual(info[1].blank, 6, 'examples: 2 free slots x 3 kinds');
    assert.strictEqual(info[0].first, 2, 'themes start at row 2'); assert.strictEqual(info[0].last, 1 + info[0].n, 'themes are contiguous');
    assert.strictEqual(info[1].first, 2); assert.strictEqual(info[1].last, 1 + info[1].n);
    const before = info.map(x => x.n);
    assert(run('refreshSettings({confirm:false, fresh:true})').saved);
    info = rowsInfo();
    assert.strictEqual(info[0].blank, 0, 'no phantom rows after regeneration'); assert.strictEqual(info[1].blank, 6); assert.strictEqual(info[1].n, 12);
    assert.strictEqual(info[0].first, 2); assert.strictEqual(info[0].last, 1 + info[0].n, 'still contiguous after regeneration');
    assert(info[0].n <= before[0] + 5 && info[0].n >= before[0] - 5, 'no phantom rows accumulate: ' + before[0] + ' -> ' + info[0].n);
    assert.strictEqual(run('appendObjects_(SHEET.themes, [{ \'有効\': true, \'種別\': \'共感\', \'テーマ／ラベル\': \'追記テスト\' }]); lastDataRow_(getSheet_(SHEET.themes))'), 2 + info[0].n);
    // 旧版で押し下げられた状態を再現 → マイグレーションで詰める（データは失われない）
    const n = rowsInfo()[0].n;
    run("(function () { var t = readTable_(SHEET.themes); var sh = t.sheet; var k = t.rows.length; var lc = sh.getLastColumn(); var v = sh.getRange(2, 1, k, lc).getValues(); sh.getRange(2, 1, sh.getLastRow() - 1, lc).clearContent(); ensureRowCapacity_(sh, 1200); sh.getRange(1001, 1, k, lc).setValues(v); })()");
    assert.strictEqual(rowsInfo()[0].first, 1001, 'legacy state reproduced');
    const texts = JSON.parse(run("JSON.stringify(readTable_(SHEET.themes).rows.map(function (r) { return r['テーマ／ラベル']; }))"));
    const rep = run('runMigration({}).report.join("\\n")');
    assert(/空行を取り除き/.test(rep), rep);
    info = rowsInfo();
    assert.strictEqual(info[0].first, 2); assert.strictEqual(info[0].n, n);
    assert.deepStrictEqual(JSON.parse(run("JSON.stringify(readTable_(SHEET.themes).rows.map(function (r) { return r['テーマ／ラベル']; }))")), texts, 'content and order preserved');
    assert(!/空行を取り除き/.test(run('runMigration({}).report.join("\\n")')), 'second run is a no-op');
  });

  t('体験談を書いてよいかは、例文の言い回しで自動で決まる（設定・スタンス列は無い）。体験の例文が無い間は「使ってみた」の断定を弾く', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    assert(!env.sheetValues('設定').some(r => r[3] === 'CLAIM_OWN_EXPERIENCE'), 'no setting row');
    assert(!env.sheetValues('例文')[0].includes('スタンス') && !env.sheetValues('投稿履歴')[0].includes('スタンス'), 'no stance columns');
    const copy = JSON.stringify({ parentText: '寝る前に使ってみたら楽になった', replyText: '候補にしてるのがこれ👇', stance: 'considering' });
    const hardOf = () => JSON.parse(run('JSON.stringify(validateCopy_(' + copy + ', { title: "x" }, []).hard)'));
    assert.strictEqual(run('exampleStance_("気になってる", "候補にしてる👇")'), 'considering');
    assert.strictEqual(run('exampleStance_("買ってよかった", "ずっと使ってる👇")'), 'experience');
    assert.strictEqual(run('claimOwnExperience_()'), false, 'no examples -> considering only');
    assert(hardOf().some(m => /使用体験の断定/.test(m)), 'experience claim is rejected: ' + hardOf());
    // 検討の例文だけでも false。体験の言い回しの例文を足すと true
    run("(function () { var sh = getSheet_(SHEET.examples); sh.getRange(2, 1, 1, 5).setValues([['商品', 'メモ', 'A', '最近ゆっくり読む時間がなくて焦る…', '候補にしてるのがこれ👇']]); })()");
    assert.strictEqual(run('claimOwnExperience_()'), false);
    run("(function () { var sh = getSheet_(SHEET.examples); sh.getRange(3, 1, 1, 5).setValues([['商品', 'メモ', 'B', '寝る前に使ってみたら楽になった', 'ずっと使ってる👇']]); })()");
    assert.strictEqual(run('claimOwnExperience_()'), true, 'an experience-style example enables experience posts');
    assert(!hardOf().some(m => /使用体験の断定/.test(m)), 'no longer rejected: ' + hardOf());
  });

  t('旧シートの「スタンス」列は、アップデートで例文・投稿履歴の両方から消える（他の列の値は変わらない）', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    run("(function () { var sh = getSheet_(SHEET.examples); sh.getRange(2, 1, 1, 5).setValues([['商品', 'S1', 'A', '親1', '子1']]); })()");
    const ex = env.sheets['例文'].grid; ex.forEach((row, i) => row.splice(3, 0, i === 0 ? 'スタンス' : 'considering'));
    const hi = env.sheets['投稿履歴'].grid; const hIdx = hi[0].indexOf('パターン') + 1; hi.forEach((row, i) => row.splice(hIdx, 0, i === 0 ? 'スタンス' : 'x'));
    run('runMigration({})');
    assert(!env.sheetValues('例文')[0].includes('スタンス') && !env.sheetValues('投稿履歴')[0].includes('スタンス'));
    const r2 = env.sheetValues('例文')[1];
    assert.deepStrictEqual(r2.slice(0, 5), ['商品', 'S1', 'A', '親1', '子1']);
  });

  t('examples sheet: no 有効 column; 3 kinds x 4 slots (A-D) + editable pattern settings below; generation fills A/B; manual rows and edited definitions survive regeneration; legacy sheets are converted without losing data', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    const BODY = '本文（親投稿・つぶやき）';
    const slots = () => JSON.parse(run("JSON.stringify(readExampleRows_().examples.map(function (r) { return [r['種別'], r['パターン'], r['追加元'], String(r['" + BODY + "']).slice(0, 8), r._row]; }))"));
    const hdr = JSON.parse(run("JSON.stringify(getSheet_(SHEET.examples).getRange(1, 1, 1, getSheet_(SHEET.examples).getLastColumn()).getValues()[0])"));
    assert(!hdr.includes('有効'), 'no 有効 column: ' + hdr.join(','));
    let s = slots();
    assert.strictEqual(s.length, 12);
    assert.deepStrictEqual(s.map(x => x[0]), ['商品', '商品', '商品', '商品', '共感', '共感', '共感', '共感', '問いかけ', '問いかけ', '問いかけ', '問いかけ']);
    assert.deepStrictEqual(s.map(x => x[1]), ['A', 'B', 'C', 'D', 'A', 'B', 'C', 'D', 'A', 'B', 'C', 'D'], 'slots carry their pattern letters');
    assert(s.every(x => x[3] === ''), 'empty slots have no body');
    // 目印は15行目、見出しは16行目、定義は17〜28行目
    const all = JSON.parse(run("JSON.stringify(readTable_(SHEET.examples).rows.map(function (r) { return [r._row, r['種別'], r['パターン'], r['" + BODY + "']]; }))"));
    const marker = all.find(x => String(x[1]).startsWith('■'));
    assert.strictEqual(marker[0], 15, 'marker row');
    assert.strictEqual(all.find(x => x[0] === 16)[1], '種別');
    const defRows = all.filter(x => x[0] >= 17);
    assert.strictEqual(defRows.length, 12); assert.strictEqual(defRows[0][0], 17); assert.strictEqual(defRows[11][0], 28);
    // 初期定義（ユーザー指定どおり）
    const defs = JSON.parse(run('JSON.stringify(loadPatternDefs_())'));
    assert.deepStrictEqual(Object.keys(defs.empathy), ['A', 'B']); assert.deepStrictEqual(Object.keys(defs.question), ['A', 'B']); assert.deepStrictEqual(Object.keys(defs.product), ['A', 'B']);
    assert(/悩み・あるある → ちょっとした救い/.test(defs.empathy.A) && /前向きな出来事・小さな喜びや気づき/.test(defs.empathy.B));
    assert(/「A派？B派？」など一言で答えられる質問/.test(defs.question.A) && /「どうしてますか？」とやり方・工夫を聞く質問/.test(defs.question.B));
    assert(/悩み・課題 → 前向きな着地/.test(defs.product.A) && /前向きな出来事・気づき/.test(defs.product.B));
    // 定義の行は例文として使われない
    assert.strictEqual(run('JSON.stringify(loadExamples_())'), '{"product":[],"empathy":[],"question":[]}', 'empty slots and definitions are not examples');
    assert(run('refreshSettings({confirm:false})').saved);
    s = slots();
    assert.strictEqual(s.length, 12);
    ['商品', '共感', '問いかけ'].forEach((k, gi) => {
      const g = s.slice(gi * 4, gi * 4 + 4);
      assert(g.every(x => x[0] === k));
      assert.deepStrictEqual(g.map(x => x[1]), ['A', 'B', 'C', 'D']);
      assert(g.slice(0, 2).every(x => x[2] === '初期生成' && x[3]) && g.slice(2).every(x => !x[3]), k + ': A,B generated; C,D free');
    });
    const ex = JSON.parse(run('JSON.stringify(loadExamples_())'));
    assert.strictEqual(ex.product.length, 2); assert.strictEqual(ex.empathy.length, 2); assert.strictEqual(ex.question.length, 2);
    // 空き枠（共感C = 8行目）に自分の例文 → 使われる
    run("(function () { var sh = getSheet_(SHEET.examples); sh.getRange(8, 4).setValue('自分の共感例文です☺️'); sh.getRange(8, 2).setValue('メモ'); })()");
    assert.strictEqual(JSON.parse(run('JSON.stringify(loadExamples_())')).empathy.length, 3);
    // 定義を編集: 共感に C を足し、問いかけ B の文言を変える
    run("(function () { var t = readExampleRows_(); t.defRows.forEach(function (r) { var sh = getSheet_(SHEET.examples); if (r['種別'] === '共感' && r['パターン'] === 'C') sh.getRange(r._row, 4).setValue('ゆるい雑談・独り言'); if (r['種別'] === '問いかけ' && r['パターン'] === 'B') sh.getRange(r._row, 4).setValue('カスタム問いかけB'); }); })()");
    const d2 = JSON.parse(run('JSON.stringify(loadPatternDefs_())'));
    assert.deepStrictEqual(Object.keys(d2.empathy), ['A', 'B', 'C']); assert.strictEqual(d2.question.B, 'カスタム問いかけB');
    // プロンプトと検証は定義に従う
    const pl = run("patternPromptLines_('empathy', 'テーマ')");
    assert(/パターン（A・B・C）/.test(pl) && /パターンC（ゆるい雑談・独り言）/.test(pl), pl);
    assert(run("buildSettingsSystemPrompt_({ part: 'persona', claimOwnExperience: false, examplesPerKind: 2, postLimits: getPostLimits_(), productSource: 'rakuten' })").includes('パターンA・B・Cを1件ずつ'), 'generation prompt asks for every defined letter');
    const miss = JSON.parse(run("JSON.stringify(validateExamples_([], [{scene:'s',pattern:'A',text:'あ'},{scene:'s',pattern:'B',text:'い'}], []))"));
    assert(miss.some(x => /empathyExamples にパターンA・B・Cを1件ずつ/.test(x) && /足りない: C/.test(x)), miss.join('\n'));
    // Poster/Generator は A〜D を受け付ける
    assert.strictEqual(run("normalizePersonaPart_({ empathyExamples: [{ scene: 'x', pattern: 'D', text: 't' }] }).empathyExamples[0].pattern"), 'D');
    // 再生成（C が定義されているので、モックAIの A/B だけでは検証に通らない＝C が必要）→ いったん C 定義を消してから再生成
    run("(function () { var t = readExampleRows_(); t.defRows.forEach(function (r) { var sh = getSheet_(SHEET.examples); if (r['種別'] === '共感' && r['パターン'] === 'C') sh.getRange(r._row, 4).setValue(''); }); })()");
    assert(run('refreshSettings({confirm:false, fresh:true})').saved);
    s = slots();
    assert.strictEqual(s.length, 12);
    const emp = s.slice(4, 8);
    assert.deepStrictEqual(emp.map(x => x[1]), ['A', 'B', 'C', 'D']);
    assert(/自分の共感例文/.test(emp[2][3]) && emp[0][3] && emp[1][3] && !emp[3][3], 'manual example kept in its slot; AI rows fill A,B');
    assert.strictEqual(JSON.parse(run('JSON.stringify(loadPatternDefs_())')).question.B, 'カスタム問いかけB', 'edited definitions survive regeneration');
    assert(!(env.loggerLines || []).some(l => /色分けに失敗|並べ替えに失敗/.test(l)), 'styling code runs without errors: ' + (env.loggerLines || []).join(' / '));
    // 旧版: 「有効」列あり・各種別1件だけ・無効の行もある → アップデートで列が消え、枠に並ぶ。無効だった例は有効になり、その件数が報告される
    const L = fresh('normal'); L.run('setupSheets()');
    L.run("(function () { var sh = getSheet_(SHEET.examples); sh.getRange(2, 1, 40, 9).clearContent(); var h = ['有効','種別','シーン','パターン','スタンス','本文（親投稿・つぶやき）','子投稿（商品のみ）','追加元']; var rows = [[true,'商品','S1','A','considering','親1','子1','初期生成'],[true,'共感','S2','B','','共感本文','','初期生成'],[true,'問いかけ','S3','A','','問い本文','','初期生成'],[false,'共感','S4','','','無効だった共感','','']]; sh.getRange(1, 1, 1, 8).setValues([h]); sh.getRange(2, 1, 4, 8).setValues(rows); })()");
    const rep = L.run('runMigration({}).report.join("\\n")');
    assert(/「有効」列を廃止/.test(rep) && /無効だった例文が1件/.test(rep), rep);
    assert(!JSON.parse(L.run("JSON.stringify(getSheet_(SHEET.examples).getRange(1, 1, 1, getSheet_(SHEET.examples).getLastColumn()).getValues()[0])")).includes('有効'));
    const after = JSON.parse(L.run('JSON.stringify(loadExamples_())'));
    assert.strictEqual(after.product.length, 1); assert.strictEqual(after.empathy.length, 2); assert.strictEqual(after.question.length, 1);
    const rows2 = JSON.parse(L.run("JSON.stringify(readExampleRows_().examples.map(function (r) { return [r['種別'], r['パターン'], String(r['" + BODY + "']), r._row]; }))"));
    assert.strictEqual(rows2.length, 12);
    assert.strictEqual(rows2[0][2], '親1'); assert.strictEqual(rows2[5][2], '共感本文'); assert.strictEqual(rows2[5][1], 'B'); assert.strictEqual(rows2[4][2], '無効だった共感'); assert.strictEqual(rows2[4][1], 'A', 'row without a pattern takes the free slot letter'); assert.strictEqual(rows2[8][2], '問い本文');
    const rep2 = L.run('runMigration({}).report.join("\\n")');
    assert(!/有効」列を廃止|並べました/.test(rep2), 'second run is a no-op: ' + rep2);
  });

  t('Loader.gs update notice: shown on update when GitHub has a newer Loader.gs (with copy-paste steps); silent when same or unreachable; diagnosis keeps a reminder', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()'); L.run('refreshSettings({confirm:false})');
    const last = () => L.env.alerts[L.env.alerts.length - 1].msg;
    // 同じ版 → 「最新です」
    L.run('menuMigrate()'); assert(/✔ Loader\.gs は最新です/.test(last()) && !/貼り替え/.test(last()), last());
    // 新しい版が GitHub にある
    L.remote.loaderText = L.remote.loaderText.replace(/var LOADER_VERSION = '[0-9.]+'/, "var LOADER_VERSION = '9.1.0'");
    L.newExecution(); L.run('menuMigrate()');
    const msg = last();
    assert(/新しい版があります（いま v[0-9.]+ → 最新 v9\.1\.0）/.test(msg) && /raw\.githubusercontent\.com\/test-user\/test-repo\/main\/gas_version\/Loader\.gs/.test(msg) && /貼り付け/.test(msg), msg);
    assert(!/secret-/.test(msg));
    L.run('menuSetupTriggers()');
    assert(/Loader\.gs に新しい版（v9\.1\.0）/.test(L.env.sheetValues('現在の状況').map(r => r[0]).join('\n')), 'status sheet keeps the reminder');
    // 取得できない → 何も出さず、アップデート自体は成功する
    L.remote.loaderMissing = true; L.newExecution(); L.run('menuMigrate()');
    assert(/アップデート完了/.test(L.env.alerts[L.env.alerts.length - 1].title) && !/Loader\.gs は最新です|貼り替えてください（1分/.test(last()), last());
  });

  t('status sheet: "おすすめの操作" shows latest/outdated version and whether to generate more themes (same rule as auto-append) plus the auto-append ON/OFF', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()'); L.run('refreshSettings({confirm:false})');
    const status = () => L.env.sheetValues('現在の状況').map(r => r[0]).join('\n');
    L.run('menuSetupTriggers()');
    let st = status();
    assert(/■ おすすめの操作/.test(st) && /✔ 最新版です（ツール v[0-9.]+）/.test(st), st);
    assert(st.indexOf('■ おすすめの操作') < st.indexOf('■ 現在の状態'), 'advice comes first');
    // 生成直後は使っていないテーマだらけ → 追加不要。テーマの残りと自動追加の状態（初期はOFF）も出る
    assert(/✔ テーマ追加生成は、今は不要です/.test(st) && /■ テーマの残り/.test(st) && /共感テーマ：直近\d+回で未使用 \d+件 \/ 有効 \d+件/.test(st), st);
    assert(/・テーマの自動追加: OFF/.test(st) && /「テーマを自動で追加する」を TRUE に/.test(st), st);
    // 閾値を上げて「残り少ない」状態にする → 追加をおすすめ（OFF のときは手動の案内）
    const setSetting = (key, val) => { const sh = L.env.sheets['設定'].api; const v = L.env.sheetValues('設定'); const kc = v[0].indexOf('キー'); const vc = v[0].indexOf('値'); let hit = false; v.forEach((row, i) => { if (i > 0 && row[kc] === key) { hit = true; sh.getRange(i + 1, vc + 1).setValue(val); } }); if (!hit) { sh.getRange(v.length + 1, 1, 1, v.length ? v[0].length : 5).setValues([['詳細', key, val, '', key].concat(new Array(Math.max(0, (v[0] || []).length - 5)).fill(''))]); } };
    L.remote.edit('Config.gs', x => x.replace('UNUSED_THEMES_THRESHOLD: 5,', 'UNUSED_THEMES_THRESHOLD: 100,')); L.remote.publish(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('menuSetupTriggers()'); st = status();
    assert(/⚠ テーマ追加生成をおすすめします（共感テーマ・問いかけテーマ・検索テーマが残り少なめ）→「テーマ・例文 → テーマ追加生成」/.test(st) && /⚠ 共感テーマ：直近\d+回で未使用/.test(st), st);
    // 自動追加を ON → 「自動で追加します」の表示に変わる
    setSetting('AUTO_APPEND_ENABLED', true); L.newExecution(); L.run('menuSetupTriggers()'); st = status();
    assert(/⚠ テーマの追加が必要です（.*）→ 自動追加がオンなので、次の自動投稿のあとにAIが追加します/.test(st) && /・テーマの自動追加: ON/.test(st), st);
    setSetting('AUTO_APPEND_ENABLED', false); L.newExecution();
    // 配布元に新しい版がある → 更新を促す
    L.remote.edit('Version.gs', t => t.replace(/TOOL_VERSION = '[0-9.]+'/, "TOOL_VERSION = '9.9.0'")); L.remote.publish();
    L.run("PropertiesService.getScriptProperties().deleteProperty('LATEST_VERSION_SEEN')"); L.run('menuSetupTriggers()'); st = status();
    assert(/⚠ 新しい版があります（いま v[0-9.]+ → 最新 v9\.9\.0）→ 「メンテナンス → 最新版にアップデート」/.test(st), st);
    // アップデート後は「最新版です」に戻る
    L.newExecution(); L.run('menuMigrate()'); st = status();
    assert(/✔ 最新版です（ツール v9\.9\.0）/.test(st), st);
    // 取得できない（キャッシュも無い）→ 断定しない
    L.remote.down = true; L.run("PropertiesService.getScriptProperties().deleteProperty('LATEST_VERSION_SEEN')"); L.run('menuSetupTriggers()'); st = status();
    assert(/最新版かどうかを確認できませんでした/.test(st) && !/✔ 最新版です/.test(st), st);
  });

  t('editing 設定 refreshes 現在の状況 through an installable edit trigger (spare slot menuSlot1; created by update / start; idempotent; other sheets ignored)', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()'); L.run('refreshSettings({confirm:false})');
    const status = () => L.env.sheetValues('現在の状況').map(r => r[0]).join('\n');
    const edit = (name) => L.run("menuSlot1({ range: { getSheet: function () { return { getName: function () { return '" + name + "'; } }; } } })");
    L.run('runMigration({})');
    const nTrig = () => L.env.triggers.filter(t => t.fn === 'menuSlot1').length;
    assert.strictEqual(nTrig(), 1, 'update creates the edit trigger');
    L.newExecution(); L.run('runMigration({})'); L.newExecution(); L.run('menuSetupTriggers()');
    assert.strictEqual(nTrig(), 1, 'idempotent');
    assert(L.env.triggers.some(t => t.fn === 'runScheduledPost'), 'normal triggers still created');
    L.run('menuRemoveTriggers()'); assert.strictEqual(nTrig(), 1, 'removing auto-post triggers keeps the edit trigger');
    assert(/✔ 設定を書き換えたときの「現在の状況」自動更新/.test(status()), status());
    assert(/・テーマの自動追加: OFF/.test(status()));
    const sh = L.env.sheets['設定'].api; const v = L.env.sheetValues('設定'); const kc = v[0].indexOf('キー'); const vc = v[0].indexOf('値');
    v.forEach((row, i) => { if (i > 0 && row[kc] === 'AUTO_APPEND_ENABLED') sh.getRange(i + 1, vc + 1).setValue(true); });
    assert(/・テーマの自動追加: OFF/.test(status()), 'no refresh yet (editing alone does not run code in the mock)');
    L.newExecution(); edit('投稿履歴'); assert(/・テーマの自動追加: OFF/.test(status()), 'other sheets are ignored');
    L.newExecution(); edit('設定'); assert(/・テーマの自動追加: ON/.test(status()), 'editing 設定 refreshes the status sheet');
    // トリガーが無い古い環境では、診断が案内を出す
    L.env.triggers = L.env.triggers.filter(t => t.fn !== 'menuSlot1'); L.newExecution(); L.run('menuSetupTriggers()');
    assert.strictEqual(nTrig(), 1, 'start also creates it when missing');
  });

  t('Rakuten keys are optional: without them empathy/question posts work, the lottery skips product posts, product post stops with a clear message, diagnostics are not red', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()'); run('refreshSettings({confirm:false})');
    ['RAKUTEN_APP_ID', 'RAKUTEN_ACCESS_KEY', 'RAKUTEN_AFFILIATE_ID', 'RAKUTEN_REFERER'].forEach(k => { delete env.props[k]; });
    assert.deepStrictEqual(JSON.parse(run('JSON.stringify(missingSecrets_())')), [], 'required keys are only Claude / Threads');
    assert.strictEqual(run('productAvailable_()'), false);
    ['testPostEmpathy()', 'testPostQuestion()'].forEach(c => { const r = run(c); assert(/成功|親のみ/.test(r.status), c + JSON.stringify(r)); });
    let msg = ''; try { const r = run('testPostOnce()'); msg = r && r.error ? r.error : JSON.stringify(r); } catch (e) { msg = e.message; }
    assert(/商品あり投稿には楽天APIの設定が必要/.test(msg) && /共感・問いかけ投稿は、楽天の設定なしで使えます/.test(msg), msg);
    const modes = new Set(); for (let i = 0; i < 300; i++) modes.add(run('chooseMode_()'));
    assert(!modes.has('product') && modes.has('empathy') && modes.has('question'), [...modes].join());
    run('menuCheckConnections()');
    const cc = JSON.parse(run('JSON.stringify(checkConnections_())')).join('\n');
    assert(/－ 楽天API: 未設定/.test(cc) && !/✖/.test(cc), cc);
    const dg = JSON.parse(run('JSON.stringify(diagnoseLines_())')).join('\n');
    assert(/✔ APIキー・トークン（Claude \/ Threads）/.test(dg) && /－ 楽天API（商品あり投稿）: 未設定/.test(dg) && /抽選から外れています/.test(dg), dg);
    assert(!/✖ APIキー/.test(dg));
    // 一部だけ設定 → ✖ で案内（商品あり投稿は使えない）
    env.props.RAKUTEN_APP_ID = 'x';
    assert(/✖ 楽天API（商品あり投稿）: 一部が未設定/.test(JSON.parse(run('JSON.stringify(diagnoseLines_())')).join('\n')));
    // 共感・問いかけの比率が0なら、はっきり案内する
    delete env.props.RAKUTEN_APP_ID; CUR = { env, run };
    setSetting('WEIGHT_EMPATHY', 0); setSetting('WEIGHT_QUESTION', 0);
    let m2 = ''; try { run('chooseMode_()'); } catch (e) { m2 = e.message; }
    assert(/楽天APIが未設定のため商品あり投稿は使えません/.test(m2), m2);
  });

  t('time-of-day awareness: slots, theme filtering (auto-detected + 時間帯 column override), prompt block, mismatch check, ON/OFF', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()'); run('refreshSettings({confirm:false})');
    const at = (h) => { env.fakeHour = h; };
    const slotOf = (h) => { at(h); return run('currentTimeSlot_()'); };
    assert.deepStrictEqual([4, 5, 10, 11, 15, 16, 18, 19, 23, 0].map(slotOf), ['深夜', '朝', '朝', '昼', '昼', '夕方', '夕方', '夜', '夜', '深夜']);
    // テーマの自動判定
    const ts = (txt) => JSON.parse(run('JSON.stringify(timeSlotsOfText_(' + JSON.stringify(txt) + '))'));
    assert.deepStrictEqual(ts('寝かしつけが長引く夜').slots, ['夜', '深夜']);
    assert.deepStrictEqual(ts('朝の支度でバタバタ').slots, ['朝']);
    assert.strictEqual(ts('お昼寝の寝かしつけ'), null, '昼寝 is not night-only');
    assert.strictEqual(ts('朝の支度から寝かしつけまで一日中バタバタ'), null, 'whole-day text has no slot');
    assert.strictEqual(ts('最近ハマってる小さな習慣'), null);
    // 朝: 寝かしつけテーマは除外される
    at(8);
    const themes = ['寝かしつけがうまくいかない夜', '朝の支度でバタバタ', '最近の小さな幸せ'];
    assert.deepStrictEqual(JSON.parse(run('JSON.stringify(filterThemesForNow_(' + JSON.stringify(themes) + '))')), ['朝の支度でバタバタ', '最近の小さな幸せ']);
    at(21);
    assert.deepStrictEqual(JSON.parse(run('JSON.stringify(filterThemesForNow_(' + JSON.stringify(themes) + '))')), ['寝かしつけがうまくいかない夜', '最近の小さな幸せ']);
    // 全部合わないときは、止めずに全部を返す
    at(8); assert.strictEqual(JSON.parse(run("JSON.stringify(filterThemesForNow_(['寝かしつけの悩み','夜泣きが続く']))")).length, 2);
    // 「時間帯」列の指定が優先（自動判定より）
    const sh = env.sheets['テーマ管理'].api; const v = env.sheetValues('テーマ管理'); const hc = v[0].indexOf('時間帯'); assert(hc >= 0, 'column exists');
    const tc = v[0].indexOf('テーマ／ラベル');
    const rowOf = v.findIndex((r, i) => i > 0 && r[tc]);
    const label = v[rowOf][tc];
    sh.getRange(rowOf + 1, hc + 1).setValue('朝・昼'); at(21);
    assert(!JSON.parse(run('JSON.stringify(filterThemesForNow_(' + JSON.stringify([label, '最近の小さな幸せ']) + '))')).includes(label), 'override excludes at night');
    at(8); assert(JSON.parse(run('JSON.stringify(filterThemesForNow_(' + JSON.stringify([label, '最近の小さな幸せ']) + '))')).includes(label));
    sh.getRange(rowOf + 1, hc + 1).setValue('夜'); at(2);
    assert(JSON.parse(run('JSON.stringify(filterThemesForNow_(' + JSON.stringify([label, '最近の小さな幸せ']) + '))')).includes(label), '夜 also allows 深夜');
    // 空欄は「自動判定」と表示される（空欄と同じ扱い＝文章から判定）。新しい行も同じ
    sh.getRange(rowOf + 1, hc + 1).setValue(''); run('syncThemeSheet_()');
    assert.strictEqual(env.sheetValues('テーマ管理')[rowOf][hc], '自動判定', 'blank becomes 自動判定');
    sh.getRange(rowOf + 1, tc + 1).setValue('寝かしつけの悩み（自動判定テスト）'); at(8);
    assert(!JSON.parse(run("JSON.stringify(filterThemesForNow_(['寝かしつけの悩み（自動判定テスト）', 'x']))")).includes('寝かしつけの悩み（自動判定テスト）'), '自動判定 still detects 寝かしつけ');
    sh.getRange(rowOf + 1, hc + 1).setValue('指定なし'); sh.getRange(rowOf + 1, tc + 1).setValue('寝かしつけの悩み（指定なしテスト）'); at(8);
    assert(JSON.parse(run("JSON.stringify(filterThemesForNow_(['寝かしつけの悩み（指定なしテスト）', 'x']))")).includes('寝かしつけの悩み（指定なしテスト）'), '指定なし = any time');
    // プロンプトと文面チェック
    at(8); const tb = run('buildTimeBlock_()');
    assert(/【いまの時間帯】朝/.test(tb) && /寝かしつけ・夜泣き/.test(tb), tb);
    assert(/【いまの時間帯】朝/.test(run("buildEmpathyUserPrompt_('テーマ', [], [], '')")) && /【いまの時間帯】朝/.test(run("buildQuestionUserPrompt_('話題', [], [])")) && /【いまの時間帯】朝/.test(run("buildProductUserPrompt_({title:'t',caption:'c'}, [], [], [], '')")));
    assert.strictEqual(JSON.parse(run("JSON.stringify(timeMismatchIssues_('今日は寝かしつけが大変だった'))")).length, 1, 'night scene in the morning');
    assert.strictEqual(JSON.parse(run("JSON.stringify(timeMismatchIssues_('お昼寝の寝かしつけ成功☺️'))")).length, 0);
    at(21); assert.strictEqual(JSON.parse(run("JSON.stringify(timeMismatchIssues_('朝の支度がバタバタで…'))")).length, 1, 'morning scene at night');
    assert.strictEqual(JSON.parse(run("JSON.stringify(timeMismatchIssues_('寝かしつけ終わった〜☺️'))")).length, 0);
    // 検証: 共感・問いかけは hard（書き直し）、商品あり投稿は soft
    assert.strictEqual(JSON.parse(run("JSON.stringify(withTimeCheck_({hard:[],soft:[]}, '朝の支度がバタバタ', false))")).hard.length, 1);
    assert.strictEqual(JSON.parse(run("JSON.stringify(withTimeCheck_({hard:[],soft:[]}, '朝の支度がバタバタ', true))")).soft.length, 1);
    // 投稿全体: 朝にAIが「寝かしつけ」を書いたら書き直しになる（モックのAIは毎回その文を返すので、最終的に失敗扱い＝投稿されない）
    at(8);
    let failed = false; try { const r = run('testPostQuestion()'); failed = /失敗/.test(r && r.status); } catch (e) { failed = true; }
    assert(failed, 'morning post mentioning 寝る前 is rejected after retries');
    at(21); { const r = run('testPostQuestion()'); assert(/成功|親のみ/.test(r.status), 'same text is fine at night: ' + JSON.stringify(r)); }
    at(8);
    // 設定項目は廃止（常にオン）
    assert.strictEqual(run('timeAwareEnabled_()'), true);
    assert(!env.sheetValues('設定').some(r => r[3] === 'TIME_AWARE_POSTING'), 'no longer on the sheet');
  });

  t('初期値は haiku-5-5 / ichiba。「生成設定」から内部用の行が消え、旧シートの値はプロパティに引き継がれる', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    assert.strictEqual(run("getSetting_('CLAUDE_MODEL')"), 'claude-haiku-5-5');
    assert.strictEqual(run("getSetting_('PRODUCT_SOURCE')"), 'ichiba');
    const gkeys = () => env.sheetValues('生成設定').slice(1).map(r => r[3]).filter(Boolean);
    ['PREV_PERSONA_SUMMARY', 'SCHEMA_VERSION_APPLIED', 'TOOL_VERSION_APPLIED', 'PROFILE_HASH'].forEach(k => assert(!gkeys().includes(k), k + ' must not be on the sheet'));
    // 旧版のシートを再現（3行が残っている）
    const sh = env.sheets['生成設定'].api;
    const r0 = env.sheetValues('生成設定').length;
    sh.getRange(r0 + 1, 1, 4, 4).setValues([['x', 'abc', '', 'PROFILE_HASH'], ['x', '', '', 'PREV_PERSONA_SUMMARY'], ['x', '2', '', 'SCHEMA_VERSION_APPLIED'], ['x', '1.0.0', '', 'TOOL_VERSION_APPLIED']]);
    run('syncGeneratedRows_()');
    ['PREV_PERSONA_SUMMARY', 'SCHEMA_VERSION_APPLIED', 'TOOL_VERSION_APPLIED', 'PROFILE_HASH'].forEach(k => assert(!gkeys().includes(k), k + ' removed from legacy sheet'));
    assert.strictEqual(run("readGeneratedKv_()['SCHEMA_VERSION_APPLIED']"), '2', 'legacy value carried over');
    assert(gkeys().includes('GENERATED_AT') && gkeys().includes('GENERATED_MODEL'), '最終生成日時・生成に使ったモデル stay visible');
    assert.strictEqual(run("readGeneratedKv_()['PROFILE_HASH']"), 'abc', 'profile hash carried over');
    run("writeGeneratedKv_('SCHEMA_VERSION_APPLIED', 3)");
    assert.strictEqual(run('getAppliedSchemaVersion_()'), 3);
    assert(!gkeys().includes('SCHEMA_VERSION_APPLIED'), 'writing does not re-add the row');
  });

  t('更新履歴シート: 初回は1行、アップデートでは新しい版の分だけ（新しいものが上・「変更:」以降は出さない・2回目は増えない）', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    const rows = () => env.sheetValues('更新履歴').slice(1).filter(r => r[1]);
    assert.deepStrictEqual(env.sheetValues('更新履歴')[0], ['日時', 'バージョン', '内容']);
    assert.strictEqual(rows().length, 1); assert.strictEqual(rows()[0][1], 'v' + run('TOOL_VERSION')); assert(/初期セットアップ/.test(rows()[0][2]));
    // 1.11.1 からのアップデートを再現
    run("writeGeneratedKv_('TOOL_VERSION_APPLIED', '1.11.1')");
    run('runMigration({})');
    const vs = rows().map(r => r[1]);
    const num = v => v.slice(1).split('.').map(Number); const cmp = (x, y) => { for (let i = 0; i < 3; i++) if (num(x)[i] !== num(y)[i]) return num(y)[i] - num(x)[i]; return 0; };
    const migrated = vs.slice(0, vs.length - 1); assert.deepStrictEqual(migrated, migrated.slice().sort(cmp), 'newest first');
    assert(vs.includes('v1.12.0') && !vs.includes('v1.11.1'), 'only newer versions: ' + vs.join(','));
    assert(rows().every(r => r[0] && !/変更[:：]/.test(r[2])), 'date set, developer file list removed');
    const n = rows().length;
    run('runMigration({})');
    assert.strictEqual(rows().length, n, 'same version again adds nothing');
  });

  t('商品が見つからない: 楽天の間隔あけ／キーワードを短くして再検索／検索テーマを切り替えて探し続ける（共感・問いかけには切り替えない）', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()'); run('refreshSettings({confirm:false})');
    assert.deepStrictEqual(JSON.parse(run("JSON.stringify(relaxedKeywords_('ワンオペ育児 工夫 時短'))")), ['ワンオペ育児 工夫', 'ワンオペ育児']);
    assert.deepStrictEqual(JSON.parse(run("JSON.stringify(relaxedKeywords_('絵本'))")), []);
    const kwOf = (url) => decodeURIComponent((/keyword=([^&]*)/.exec(url) || [])[1] || '');
    // 単語が2つ以上だと0件、1語なら商品が返る楽天
    env.handlers.unshift((url) => (url.includes('rakuten.co.jp') && !url.includes('hb.afl') ? (/\s/.test(kwOf(url)) ? { body: { Items: [] } } : null) : null));
    const slept0 = env.slept;
    const r = run('previewPostOnce()');
    assert.strictEqual(r.status, 'プレビュー', 'found by shortening the keyword');
    assert(env.slept > slept0, 'rakuten calls are spaced');
    // 楽天がずっと0件 → 共感・問いかけには切り替えず、検索テーマを切り替えながら探し、見つからなければエラー
    env.handlers.unshift((url) => (url.includes('rakuten.co.jp') && !url.includes('hb.afl') ? { body: { Items: [] } } : null));
    const rk = () => env.fetchLog.filter(f => f.url.includes('rakuten.co.jp')).length;
    const n0 = rk(); const pubs0 = env.fetchLog.filter(f => f.url.includes('threads_publish')).length;
    assert.throws(() => run('runScheduledPost("product")'), /投稿できる商品が見つかりませんでした/);
    assert(/商品あり投稿/.test(JSON.stringify(env.sheetValues('ログ'))) && !/切り替えます/.test(JSON.stringify(env.sheetValues('ログ'))));
    assert.strictEqual(env.fetchLog.filter(f => f.url.includes('threads_publish')).length, pubs0, 'nothing published');
    const labels = new Set(env.sheetValues('ログ').map(r => /query="([^"]+)"/.exec(String(r[3]))).filter(Boolean).map(m => m[1]));
    assert(labels.size >= 5, 'switches through many search themes: ' + labels.size);
    assert.strictEqual(Number(run("getSetting_('MAX_SEARCH_TRIES')")), 8);
  });

  t('検索テーマのお休み: 商品が出なかったテーマは使わない／通信エラーは休ませない／最後にOR検索も試す', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()'); run('refreshSettings({confirm:false})');
    const rkUrls = () => env.fetchLog.filter(f => f.url.includes('rakuten.co.jp')).map(f => f.url);
    const empty = (url) => (url.includes('rakuten.co.jp') && !url.includes('hb.afl') ? { body: { Items: [] } } : null);
    env.handlers.unshift(empty);
    assert.throws(() => run('runScheduledPost("product")'), /投稿できる商品が見つかりませんでした/);
    assert(rkUrls().some(u => /orFlag=1/.test(u)), 'OR search is tried last');
    const cool = JSON.parse(env.props.SEARCH_COOLDOWN || '{}');
    const n1 = Object.keys(cool).length;
    assert(n1 >= 6, 'themes that returned nothing are resting: ' + n1);
    // 2回目は、休止中のテーマを避けて別のテーマを探す
    const labelsOf = (urls) => new Set(urls.map(u => decodeURIComponent((/keyword=([^&]*)/.exec(u) || [])[1] || '').split(' ')[0]));
    env.fetchLog.length = 0;
    assert.throws(() => run('runScheduledPost("product")'), /投稿できる商品が見つかりませんでした/);
    const cool2 = JSON.parse(env.props.SEARCH_COOLDOWN || '{}');
    assert(Object.keys(cool2).length > n1, 'more themes rest after the second run (different themes were tried)');
    // 通信エラー（429など）のときは、テーマを休ませない
    env.props.SEARCH_COOLDOWN = '{}';
    env.handlers.unshift((url) => (url.includes('rakuten.co.jp') && !url.includes('hb.afl') ? { status: 429, body: 'too many' } : null));
    assert.throws(() => run('runScheduledPost("product")'));
    assert.strictEqual(Object.keys(JSON.parse(env.props.SEARCH_COOLDOWN || '{}')).length, 0, 'API errors do not rest themes');
    // 日数を0にすると休ませない
    env.handlers.shift(); setSettingIn(env, run, 'SEARCH_COOLDOWN_DAYS', 0);
    assert.throws(() => run('runScheduledPost("product")'));
    assert.strictEqual(Object.keys(JSON.parse(env.props.SEARCH_COOLDOWN || '{}')).length, 0, 'days=0 turns it off');
  });

  t('アップデート前のバックアップは設定でON/OFF（既定ON・指定が優先）／「更新履歴」は「ログ」の次', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    assert.strictEqual(run("getSetting_('BACKUP_ON_UPDATE')"), true);
    let n = 0; const ss = run('SpreadsheetApp.getActiveSpreadsheet()'); const origCopy = ss.copy; ss.copy = (name) => { n++; return origCopy(name); };
    run('runMigration({})'); assert.strictEqual(n, 1, 'ON: copy made');
    setSettingIn(env, run, 'BACKUP_ON_UPDATE', false);
    run('runMigration({})'); assert.strictEqual(n, 1, 'OFF: no copy');
    run('runMigration({backup:true})'); assert.strictEqual(n, 2, 'explicit true wins');
    setSettingIn(env, run, 'BACKUP_ON_UPDATE', true);
    run('runMigration({backup:false})'); assert.strictEqual(n, 2, 'explicit false wins');
    run('refreshGuideSheet_()');
    const order = env.getSheetOrder(); assert.strictEqual(order.indexOf('更新履歴'), order.indexOf('ログ') + 1, order.join(','));
  });

  t('取り下げた「インサイト祭り」の設定行が残っていても、アップデートで消える', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    const sh = env.sheets['設定'].api; const n = sh.getLastRow();
    sh.getRange(n + 1, 1, 2, 4).setValues([['投稿比率：インサイト祭り', 1, '', 'WEIGHT_INSIGHT'], ['トピックタグ', 'x', '', 'INSIGHT_TOPIC_TAG']]);
    run('syncSettingsRows_()');
    const keys = env.sheetValues('設定').map(r => r[3]);
    assert(!keys.includes('WEIGHT_INSIGHT') && !keys.includes('INSIGHT_TOPIC_TAG'));
  });

  t('「設定」の「区分」列は新規では作らず、旧シートに残っていればアップデートで消える（値は変わらない）', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    assert(!env.sheetValues('設定')[0].includes('区分'), 'new sheets have no 区分 column');
    // 旧レイアウト（先頭に区分列）を再現
    env.sheets['設定'].grid.forEach((row, i) => row.unshift(i === 0 ? '区分' : '基本'));
    CUR = { env, run }; 
    const before = env.sheetValues('設定').slice(1).map(r => r.slice(1).join('|'));
    run('syncSettingsRows_()');
    const v = env.sheetValues('設定');
    assert(!v[0].includes('区分'), 'legacy column removed: ' + v[0]);
    assert.deepStrictEqual(v.slice(1).map(r => r.join('|')), before);
    run('syncSettingsRows_()'); assert.deepStrictEqual(env.sheetValues('設定').slice(1).map(r => r.join('|')), before, 'idempotent');
  });

  t('「設定」の項目は指定の順に並ぶ（旧シートで順番がばらばらでも、アップデートで並べ直す。値はそのまま）', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    const VIS = JSON.parse(run('JSON.stringify(SETTING_VISIBLE_KEYS)'));
    assert.deepStrictEqual(env.sheetValues('設定').slice(1).map(r => r[3]).filter(Boolean), VIS, 'new sheet is in order');
    setSettingIn(env, run, 'WEIGHT_QUESTION', 9);
    const g = env.sheets['設定'].grid; const rows = g.slice(1).reverse(); g.splice(1, rows.length, ...rows); // 逆順にする
    run('syncSettingsRows_()');
    const after = env.sheetValues('設定').slice(1).filter(r => r[3]);
    assert.deepStrictEqual(after.map(r => r[3]), VIS, 'reordered');
    assert.strictEqual(Number(run("getSetting_('WEIGHT_QUESTION')")), 9, 'value kept');
  });

  t('楽天トラベル: ホテル検索（formatVersion=2 の形）→ 共通の商品に変換／0件(404)はエラー扱いしない／ORは使わない', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()'); run('refreshSettings({confirm:false})');
    CUR = { env, run }; setSetting('PRODUCT_SOURCE', 'travel');
    assert.strictEqual(run("getSetting_('PRODUCT_SOURCE')"), 'travel');
    const hotel = (i) => [{ hotelBasicInfo: { hotelNo: 1000 + i, hotelName: 'テスト温泉旅館' + i, hotelInformationUrl: 'https://affiliate.example.com/hotel' + i, hotelMinCharge: 9800 + i, address1: '京都府', address2: '京都市', hotelSpecial: '家族で楽しめる露天風呂', reviewAverage: 4.4, reviewCount: 120, nearestStation: '京都駅', access: 'JR京都駅より徒歩5分' } }, { hotelRatingInfo: { breakfastAverage: 4.5, bathAverage: 4.2 } }];
    const hotels = Array.from({ length: 12 }, (_, i) => hotel(i));
    let mode = 'ok';
    env.handlers.unshift((url) => {
      if (!url.includes('Travel/KeywordHotelSearch')) return null;
      if (mode === 'empty') return { status: 404, body: { error: 'not_found', error_description: 'data not found' } };
      return { body: { pagingInfo: { recordCount: 12 }, hotels } };
    });
    const prov = run("(function () { var p = getProductProvider_('travel'); var r = p.search({ label: 't', keyword: '温泉 家族' }, { page: 1, sort: 'standard' }); return JSON.stringify({ n: r.products.length, first: r.products[0], or: p.supportsOr, min: p.minKeywordChars }); })()");
    const o = JSON.parse(prov);
    assert.strictEqual(o.n, 12); assert.strictEqual(o.or, false); assert.strictEqual(o.min, 2);
    assert.strictEqual(o.first.key, 'travel:1000'); assert.strictEqual(o.first.title, 'テスト温泉旅館0'); assert.strictEqual(o.first.price, 9800);
    assert(/affiliate\.example\.com/.test(o.first.affiliateUrl) && /京都府京都市/.test(o.first.shop) && /口コミ平均 4.4/.test(o.first.caption), JSON.stringify(o.first));
    const url = env.fetchLog.filter(f => f.url.includes('Travel/KeywordHotelSearch')).pop().url;
    assert(/formatVersion=2/.test(url) && /keyword=%E6%B8%A9%E6%B3%89%20%E5%AE%B6%E6%97%8F|keyword=%E6%B8%A9%E6%B3%89\+%E5%AE%B6%E6%97%8F/.test(url) && /accessKey=/.test(url), url);
    // 旧形式（formatVersion=1）の入れ子でも読める
    env.handlers.unshift((u) => (u.includes('Travel/KeywordHotelSearch') && mode === 'v1' ? { body: { hotels: hotels.slice(0, 3).map(h => ({ hotel: h })) } } : null));
    mode = 'v1'; assert.strictEqual(JSON.parse(run("(function () { var r = getProductProvider_('travel').search({ label: 't', keyword: '温泉 家族' }, { page: 1, sort: 'standard' }); return JSON.stringify({ n: r.products.length }); })()")).n, 3);
    // 0件（404）は「失敗」ではなく「0件」
    mode = 'empty';
    const e = JSON.parse(run("(function () { var r = getProductProvider_('travel').search({ label: 't', keyword: '存在しない語' }, { page: 1, sort: 'standard' }); return JSON.stringify({ n: r.products.length, failed: !!r.failed }); })()"));
    assert.strictEqual(e.n, 0); assert.strictEqual(e.failed, false);
    // 探し直しでOR検索は使わず、1文字になる短縮もしない
    env.fetchLog.length = 0;
    assert.throws(() => run('runScheduledPost("product")'), /投稿できる商品が見つかりませんでした/);
    assert(!env.fetchLog.some(f => /orFlag/.test(f.url)), 'no OR for travel');
    assert.deepStrictEqual(JSON.parse(run("JSON.stringify(relaxedKeywords_('家 温泉', 2))")), []);
    // 検索テーマ作成の指示は旅行向け
    assert(/楽天トラベル/.test(run("getSearchQueryRules_('travel').rules")));
    // 投稿のプレビュー（宿泊施設の注意が入る）
    mode = 'ok';
    const pv = run('previewPostOnce()'); assert.strictEqual(pv.status, 'プレビュー');
    assert(/宿泊施設（楽天トラベル）/.test(run("buildProductUserPrompt_({ title: 'x', source: 'travel', shop: '京都府', caption: '' }, [], [], [], '')")));
  });

  t('「プロフィール例」タブは作らない。旧版に残っていればアップデートで削除する', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    assert(!env.sheets['プロフィール例'], 'not created');
    run("ensureSheet_('プロフィール例')");
    assert(env.sheets['プロフィール例'], 'legacy tab present');
    run('runMigration({backup:false})');
    assert(!env.sheets['プロフィール例'], 'legacy tab removed by migration');
    assert(!/スコープが許可されている場合のみ/.test(run("findSettingDef_('PRODUCT_SOURCE').desc")));
  });

  t('設定 sheet shows only buyer-facing items; hidden ones run on defaults; migration removes default-valued rows but keeps customized ones', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    const keys = () => env.sheetValues('設定').slice(1).map(r => r[3]).filter(Boolean);
    const VIS = JSON.parse(run('JSON.stringify(SETTING_VISIBLE_KEYS)'));
    assert.strictEqual(VIS.length, 14);
    assert.deepStrictEqual(keys().slice().sort(), VIS.slice().sort(), 'new sheet shows exactly the visible items');
    // 隠れた項目も、既定値で動く
    assert.strictEqual(run("getSetting_('POST_TARGET_MIN')"), 80); assert.strictEqual(run("getSetting_('COOLDOWN_DAYS')"), 30); assert.strictEqual(run("getSetting_('ENDING_ENABLED')"), true);
    // 旧版の状態を再現: 隠れた項目の行が全部ある（ほぼ既定値・1つだけ変更済み）
    const sh = env.sheets['設定'].api;
    const defs = JSON.parse(run("JSON.stringify(SETTING_DEFS.filter(function (d) { return !isSettingVisible_(d.key); }).map(function (d) { return [d.key, d.type, d.def]; }))"));
    let r0 = env.sheetValues('設定').length;
    defs.forEach((d, i) => { const val = d[0] === 'COOLDOWN_DAYS' ? 45 : (d[1] === 'list' ? String(d[2]) : d[2]); sh.getRange(r0 + 1 + i, 1, 1, 4).setValues([[d[0], val, '', d[0]]]); });
    assert(keys().length > 40, 'legacy sheet has many rows');
    env.props.TV = 'x';
    const rep = run('runMigration({}).report.join("\\n")');
    assert(/通常は変更しない項目 \d+件を、シートから外しました/.test(rep) && /値を変更してある項目は、そのままシートに残しています（同じ商品を再投稿しない日数）/.test(rep), rep);
    assert.deepStrictEqual(keys().slice().sort(), VIS.concat(['COOLDOWN_DAYS']).sort(), 'only the customized hidden row remains');
    assert.strictEqual(run("getSetting_('COOLDOWN_DAYS')"), 45, 'customized value still applies'); assert.strictEqual(run("getSetting_('POST_TARGET_MAX')"), 140);
    const rep2 = run('runMigration({}).report.join("\\n")');
    assert(!/シートから外しました/.test(rep2), 'second run is a no-op: ' + rep2);
    // 見える項目の値は触らない
    assert.strictEqual(run("getSetting_('WEIGHT_QUESTION')"), 2);
  });

  t('menu is compact: no preview / loader / usage / fill-endings items; status lives in its own sheet and refreshes automatically; the guide explains themes and examples', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()'); L.run('refreshSettings({confirm:false})');
    L.run('onOpen()');
    const items = JSON.stringify(L.env.menus[L.env.menus.length - 1]);
    ['menuPreviewEmpathy', 'menuCheckProperties', 'loaderClearCache', 'loaderShowStatus', 'loaderForceRefresh', 'menuUpdateUsage', 'menuPreviewEnding', 'menuFillEndings'].forEach(h => assert(!items.includes(h), 'removed from menu: ' + h));
    ['menuMigrate', 'menuAppendThemes', 'menuGenerateFresh', 'menuSetup', 'menuSetSecrets', 'menuCheckConnections', 'menuGenerate', 'menuPostEmpathy', 'menuPostQuestion', 'menuPostProduct', 'menuRunNow', 'menuSetupTriggers', 'menuRemoveTriggers', 'menuBackup', 'menuRefreshToken'].forEach(h => assert(items.includes(h), 'kept in menu: ' + h));
    ['menuDiagnose', 'menuVersion'].forEach(h => assert(!items.includes(h), 'removed from menu: ' + h));
    // 親メニューの構成と順序（指定どおり）
    const top = L.env.menus[L.env.menus.length - 1];
    assert.deepStrictEqual(top.subs.map(x => x.name.replace(/（.*/, '')), ['初期セットアップ', '単体投稿実行', '自動投稿設定', 'テーマ・例文', 'メンテナンス']);
    assert.deepStrictEqual(top.subs.map(x => x.items.map(i => i[1])), [
      ['menuSetup', 'menuSetSecrets', 'menuCheckConnections', 'menuGenerate'],
      ['menuPostEmpathy', 'menuPostQuestion', 'menuPostProduct', 'menuRunNow'],
      ['menuSetupTriggers', 'menuRemoveTriggers'],
      ['menuAppendThemes', 'menuGenerateFresh'],
      ['menuMigrate', 'menuBackup', 'menuRefreshToken'],
    ]);
    assert.strictEqual(top.items.length, 15, 'no top-level loose items');
    // シートの並び: はじめに が先頭、現在の状況が2番目
    assert.deepStrictEqual(L.env.getSheetOrder().slice(0, 2), ['はじめに', '現在の状況']);
    const text = (name) => L.env.sheetValues(name).map(r => r[0]).join('\n');
    // 「はじめに」は説明だけ（状態の行は置かない）
    const guide = text('はじめに');
    assert(/「例文」シートの使い方/.test(guide) && /パターン/.test(guide) && /お手本/.test(guide) && /体験の書き方/.test(guide) && /上から4件/.test(guide), 'guide explains examples');
    assert(/「テーマ管理」シートの使い方/.test(guide));
    assert(!/■ 現在の状態/.test(guide) && !/自動投稿のトリガー（/.test(guide), 'status is not in the guide');
    // 「現在の状況」は操作のあとに自動で更新される
    const st = () => text('現在の状況');
    assert(/■ 現在の状態/.test(st()) && /次の投稿のオチの出やすさ/.test(st()), st());
    assert(/自動投稿のトリガー（0件）/.test(st()), st());
    L.run('menuSetupTriggers()');
    assert(/✔ 自動投稿のトリガー（[1-9]/.test(st()), 'after trigger setup');
    L.run('testPostEmpathy()');
    assert(/今日の自動投稿: [0-9]回実施/.test(st()), 'status line present after a post');
    L.run('menuRemoveTriggers()');
    assert(/自動投稿のトリガー（0件）/.test(st()), 'after removal');
  });

  t('diagnose reports missing Loader entry functions (old Loader.gs vs new core)', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.newExecution(); L.run('setupSheets()');
    L.run('globalThis.menuBackup = undefined');
    L.run('menuDiagnose()'); assert(/Loader\.gs に不足: .*menuBackup/.test(L.env.alerts[L.env.alerts.length - 1].msg));
  });

  t('secrets never leak into loader status or logs', () => {
    const L = freshLoader(); L.run('loaderForceRefresh()'); L.run('loaderShowStatus()');
    L.newExecution(); L.run('setupSheets()'); L.run('refreshSettings({confirm:false})'); L.run('testPostEmpathy()');
    const all = JSON.stringify(L.env.alerts) + JSON.stringify(L.env.sheetValues('ログ')) + L.run('loader_statusLines_()').join('');
    assert(!/secret-ANTHROPIC|secret-ACCESS/.test(all));
  });
}

console.log(pass + ' checks passed' + (process.exitCode ? ' (with failures)' : ''));
