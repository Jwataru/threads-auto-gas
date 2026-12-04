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
  const sh = env.sheets['設定'].api; const vals = sh.getRange(1, 1, sh.getLastRow(), 5).getValues();
  const i = vals.findIndex(r => r[4] === key); sh.getRange(i + 1, 3).setValue(value); run('resetSettingsCache_()');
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
    const sh = env.sheets['設定'].api; const vals = sh.getRange(1, 1, sh.getLastRow(), 5).getValues();
    const row = vals.findIndex(r => r[4] === 'DAILY_POST_LIMIT'); assert(row > 0);
    sh.getRange(row + 1, 3).setValue(7);
    run('setupSheets()');
    assert.strictEqual(Number(run("getSetting_('DAILY_POST_LIMIT')")), 7);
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
    t('runScheduledPost respects daily limit (auto only)', () => {
      setSetting('DAILY_POST_LIMIT', 2);
      for (let i = 0; i < 6; i++) run('runScheduledPost()');
      const hdr = env.sheetValues('投稿履歴')[0]; const ri = hdr.indexOf('実行元');
      const autos = env.sheetValues('投稿履歴').slice(1).filter(r => r[ri] === '自動').length;
      assert.strictEqual(autos, 2, 'auto posts ' + autos);
    });
    t('trigger handler event arg is ignored', () => { run('runScheduledPost({triggerUid:"1"})'); });
    t('setupTriggers / removeTriggers', () => { run('setupTriggers()'); assert(env.triggers.length >= 1); run('setupTriggers()'); const n = env.triggers.filter(x => x.fn === 'runScheduledPost').length; assert.strictEqual(n, 3); run('removeTriggers()'); assert.strictEqual(env.triggers.length, 0); });
    t('migration preserves data and adds missing columns/rows', () => {
      const sh = env.sheets['設定'].api; const n = sh.getLastRow();
      // 1行消して、買い手の値を変えておく
      const vals = sh.getRange(1, 1, n, 5).getValues(); const idx = vals.findIndex(r => r[4] === 'COOLDOWN_DAYS');
      env.sheets['設定'].grid.splice(idx, 1);
      const rep = run('runMigration({backup:false})');
      assert(rep && rep.report, JSON.stringify(rep));
      assert.strictEqual(Number(run("getSetting_('DAILY_POST_LIMIT')")), 2, 'buyer value must survive');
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
    t('updateThemeUsage / diagnose / guide sheet', () => { run('updateThemeUsage()'); const l = run('diagnoseLines_()'); assert(l.length > 5); run('refreshGuideSheet_()'); assert(env.sheets['はじめに'].api.getLastRow() > 10); });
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
    handlers.filter(h => !loaderOwned.includes(h)).forEach(h => assert(entries.includes(h), 'CORE_ENTRIES lacks menu handler: ' + h));
    const mainSrc = fs.readFileSync(path.join(CORE, 'Main.gs'), 'utf8');
    [...mainSrc.matchAll(/newTrigger\('([^']+)'\)/g)].forEach(m => { assert(loaderFns.has(m[1]), 'Loader lacks trigger handler ' + m[1]); assert(entries.includes(m[1])); });
    entries.forEach(n => assert(loaderFns.has(n), 'Loader.gs lacks entry function: ' + n));
    const { run } = fresh('normal');
    entries.forEach(n => assert.strictEqual(run('typeof ' + n), 'function', 'core lacks function ' + n));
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
    L.remote.edit('Config.gs', x => x.replace("  { key: 'ENDING_ENABLED'", "  { key: 'NEW_FEATURE_FLAG', section: 'advanced', label: '新機能', type: 'bool', def: true, desc: 'テスト用の新しい設定' },\n  { key: 'ENDING_ENABLED'"));
    L.remote.edit('Version.gs', x => x.replace("TOOL_VERSION = '" + TVER + "'", "TOOL_VERSION = '" + TVER_NEXT + "'")); L.remote.publish();
    L.newExecution(); L.run('migrateAll({backup:false})');
    const keys = L.env.sheetValues('設定').map(r => r[4]);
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
    const rowsInfo = () => JSON.parse(run("JSON.stringify(['テーマ管理','例文'].map(function (n) { var t = readTable_(n); return { n: t.rows.length, first: t.rows.length ? t.rows[0]._row : 0, last: t.rows.length ? t.rows[t.rows.length - 1]._row : 0, blank: t.rows.filter(function (r) { return !String(r['テーマ／ラベル'] || r['本文（親投稿・つぶやき）'] || '').trim(); }).length }; }))"));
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

  t('examples sheet: 3 kinds x 4 slots; generation fills A and B per kind; free slots stay; manual rows survive regeneration; legacy 1-per-kind sheets are laid out without losing data', () => {
    const { env, run } = fresh('normal');
    run('setupSheets()');
    const slots = () => JSON.parse(run("JSON.stringify(readTable_(SHEET.examples).rows.map(function (r) { return [r['種別'], r['パターン'], r['追加元'], String(r['本文（親投稿・つぶやき）']).slice(0, 8), r['有効'], r._row]; }))"));
    let s = slots();
    assert.strictEqual(s.length, 12); assert.deepStrictEqual(s.map(x => x[0]), ['商品', '商品', '商品', '商品', '共感', '共感', '共感', '共感', '問いかけ', '問いかけ', '問いかけ', '問いかけ']);
    assert(s.every(x => x[4] === true && x[3] === ''), 'empty slots are enabled but have no body');
    assert.strictEqual(run('JSON.stringify(loadExamples_())'), '{"product":[],"empathy":[],"question":[]}', 'empty slots are not examples');
    assert(run('refreshSettings({confirm:false})').saved);
    s = slots();
    assert.strictEqual(s.length, 12);
    ['商品', '共感', '問いかけ'].forEach((k, gi) => {
      const g = s.slice(gi * 4, gi * 4 + 4);
      assert(g.every(x => x[0] === k));
      assert.deepStrictEqual(g.slice(0, 2).map(x => x[1]), ['A', 'B'], k + ' has A then B');
      assert(g.slice(0, 2).every(x => x[2] === '初期生成' && x[3]) && g.slice(2).every(x => !x[3]), k + ': 2 generated + 2 free');
    });
    const ex = JSON.parse(run('JSON.stringify(loadExamples_())'));
    assert.strictEqual(ex.product.length, 2); assert.strictEqual(ex.empathy.length, 2); assert.strictEqual(ex.question.length, 2);
    // 空き枠に自分の例文を書く（種別は入っているので本文だけ）→ 使われる。再生成しても残る
    run("(function () { var sh = getSheet_(SHEET.examples); sh.getRange(8, 6).setValue('自分の共感例文です☺️'); sh.getRange(8, 3).setValue('メモ'); })()");
    assert.strictEqual(JSON.parse(run('JSON.stringify(loadExamples_())')).empathy.length, 3);
    assert(run('refreshSettings({confirm:false, fresh:true})').saved);
    s = slots();
    assert.strictEqual(s.length, 12);
    const emp = s.slice(4, 8);
    assert(emp.some(x => /自分の共感例文/.test(x[3])), 'manual example survived regeneration'); assert.strictEqual(emp.filter(x => x[3]).length, 3);
    assert.strictEqual(emp[0][2] === '' || emp[0][2] === undefined ? 'manual-first' : 'ai-first', 'manual-first', 'manual rows come first within their kind');
    assert(!(env.loggerLines || []).some(l => /色分けに失敗|並べ替えに失敗/.test(l)), 'styling code runs without errors: ' + (env.loggerLines || []).join(' / '));
    // 旧版: 各種別1件だけの並び（枠なし）→ アップデートで枠に並ぶ。内容は変わらない
    const L = fresh('normal'); L.run('setupSheets()');
    L.run("(function () { var sh = getSheet_(SHEET.examples); var lc = sh.getLastColumn(); sh.getRange(2, 1, 12, lc).clearContent(); var rows = [[true,'商品','S1','A','considering','親1','子1','初期生成'],[true,'共感','S2','B','','共感本文','','初期生成'],[true,'問いかけ','S3','A','','問い本文','','初期生成']]; sh.getRange(2, 1, 3, 8).setValues(rows); })()");
    const before = JSON.parse(L.run('JSON.stringify(loadExamples_())'));
    const rep = L.run('runMigration({}).report.join("\\n")');
    assert(/4枠のレイアウト/.test(rep), rep);
    const after = JSON.parse(L.run('JSON.stringify(loadExamples_())'));
    assert.deepStrictEqual(after, before, 'examples unchanged');
    const rows2 = JSON.parse(L.run("JSON.stringify(readTable_(SHEET.examples).rows.map(function (r) { return [r['種別'], String(r['本文（親投稿・つぶやき）']), r._row]; }))"));
    assert.strictEqual(rows2.length, 12); assert.deepStrictEqual(rows2.map(x => x[2]), [2,3,4,5,6,7,8,9,10,11,12,13]);
    assert.strictEqual(rows2[0][1], '親1'); assert.strictEqual(rows2[4][1], '共感本文'); assert.strictEqual(rows2[8][1], '問い本文');
    assert(!/4枠のレイアウト/.test(L.run('runMigration({}).report.join("\\n")')), 'second run is a no-op');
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
    assert(/「例文」シートの使い方/.test(guide) && /パターン/.test(guide) && /スタンス/.test(guide) && /considering/.test(guide) && /上から4件/.test(guide), 'guide explains examples');
    assert(/「テーマ管理」シートの使い方/.test(guide));
    assert(!/■ 現在の状態/.test(guide) && !/自動投稿のトリガー（/.test(guide), 'status is not in the guide');
    // 「現在の状況」は操作のあとに自動で更新される
    const st = () => text('現在の状況');
    assert(/■ 現在の状態/.test(st()) && /次の投稿のオチの出やすさ/.test(st()), st());
    assert(/自動投稿のトリガー（0件）/.test(st()), st());
    L.run('menuSetupTriggers()');
    assert(/✔ 自動投稿のトリガー（[1-9]/.test(st()), 'after trigger setup');
    L.run('testPostEmpathy()');
    assert(/今日の実施 [0-9]回/.test(st()), 'status line present after a post');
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
