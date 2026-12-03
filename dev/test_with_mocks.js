'use strict';
// 使い方: node dev/test_with_mocks.js   （ネットワーク不要。GASサービスをモックして全フローを通す）
const assert = require('assert');
const vm = require('vm');
const { createEnv, loadGs } = require('./gas_mock');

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
  submit_tweet: () => ({ scene: '日常', pattern: 'A', text: OPEN[uniq() % OPEN.length] + 'は頭ぱんぱん。でも夕方の空がきれいで少し落ち着いた☺️' }),
  submit_question: () => ({ scene: '日常', pattern: 'A', text: OPEN[uniq() % OPEN.length] + 'は寝つきが悪くてさ、どうしようかなって思ってる☺️' + '\nみなさんは寝る前に何してますか？' }),
  submit_post: () => { const n = uniq(); return { scene: '寝る前', stance: 'considering', pattern: 'A', parentText: OPEN[n % OPEN.length] + 'の夜、ちょっとだけ落ち着ける時間がほしいなと思ってて。毎日バタバタしてるとつい後回しになっちゃうんだよね。\n\n短い時間でもゆっくりできる何かがあれば、少しは気持ちが違うのかな☺️', replyText: OPEN[(n + 7) % OPEN.length] + 'こういう一冊があるとゆっくりできそうだなと思って' }; },
  submit_best_pick: () => ({ selectedIndex: 0, reason: '雰囲気が合うから' }),
  submit_additional_themes: (tool) => ({ empathyThemes: ['追加の共感テーマ' + uniq(), '追加の共感テーマ' + uniq()], questionThemes: ['追加の問いかけテーマ' + uniq()], searchQueries: [{ label: '追加', keyword: '絵本 ' + uniq() + 'さい' }] }),
};
const claudeHandler = (url, params) => {
  if (!url.includes('anthropic.com')) return null;
  const body = JSON.parse(params.payload);
  const tool = body.tools && body.tools[0];
  if (!tool) return { body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } };
  return { body: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: tool.name, input: fakeByTool[tool.name](tool) }] } };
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
      run("globalThis.__ran = []; SCHEMA_VERSION = 3; MIGRATIONS.push({ to: 2, name: 'm2', run: function () { __ran.push(2); } }, { to: 3, name: 'm3', run: function () { __ran.push(3); } });");
      assert.strictEqual(run('isSchemaCurrent_()'), false);
      run('runMigration({backup:false})'); run('runMigration({backup:false})');
      assert.strictEqual(run('JSON.stringify(__ran)'), '[2,3]');
      assert.strictEqual(run('getAppliedSchemaVersion_()'), 3);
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
console.log(pass + ' checks passed' + (process.exitCode ? ' (with failures)' : ''));
