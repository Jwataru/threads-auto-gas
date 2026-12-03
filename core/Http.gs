/**
 * Http.gs
 * 外部API（Claude / 楽天 / Threads）との通信。Node.js版の fetch / requestJson を UrlFetchApp に置き換えたもの。
 *
 *  - fetchJson_()   : UrlFetchApp の共通ラッパー（ステータス確認・JSONパース・エラー整形・一時的なエラーの再試行）
 *  - callClaude_()  : Claude Messages API（ツール呼び出しで構造化出力）
 *  - threadsPost_() / threadsGet_() : Threads API
 *
 * 重要: 投稿系（threads_publish など）は再試行しない。通信エラー後に再送すると二重投稿になる恐れがあるため。
 *       再試行するのは GET（読み取り）と Claude API（何度呼んでも投稿には影響しない）だけ。
 */

// opts: { method, headers, payload, contentType, retry:true で一時的なエラー（429/5xx/通信）を最大3回まで再試行, hint }
function fetchJson_(label, url, opts) {
  opts = opts || {};
  var maxAttempts = opts.retry ? 3 : 1;
  var attempt = 0;
  while (true) {
    attempt++;
    assertTimeLeft_();
    var params = { method: opts.method || 'get', muteHttpExceptions: true, headers: opts.headers || {} };
    if (opts.payload !== undefined) params.payload = opts.payload;
    if (opts.contentType) params.contentType = opts.contentType;

    var res;
    try {
      res = UrlFetchApp.fetch(url, params);
    } catch (e) {
      if (attempt < maxAttempts) {
        logWarn_(label + ': 通信エラー（' + attempt + '/' + maxAttempts + '）。再試行します — ' + e.message);
        sleep_(attempt * 2000);
        continue;
      }
      throw new Error(label + ' の通信に失敗しました: ' + e.message);
    }

    var status = res.getResponseCode();
    var body = res.getContentText();
    if (status !== 200) {
      if (attempt < maxAttempts && INTERNAL.FETCH_RETRY_STATUS.indexOf(status) !== -1) {
        logWarn_(label + ': HTTP ' + status + '（' + attempt + '/' + maxAttempts + '）。少し待って再試行します');
        sleep_(attempt * 3000);
        continue;
      }
      var err = new Error(label + ' が失敗しました: HTTP ' + status + (opts.hint ? ' ' + opts.hint : '') + ' — ' + truncate_(body, 300));
      err.status = status;
      throw err;
    }

    var data;
    try {
      data = JSON.parse(body);
    } catch (e) {
      throw new Error(label + ': JSONとして解釈できません — ' + truncate_(body, 300));
    }
    if (data && data.error) {
      var msg = data.error.message ? data.error.message : JSON.stringify(data.error);
      throw new Error(label + ' がエラーを返しました: ' + truncate_(msg, 300));
    }
    return data;
  }
}

// ---------------------------------------------------------------------
// Claude API
// ---------------------------------------------------------------------
// 戻り値: { input: ツール提出の中身（オブジェクト）, stopReason }
//   ツール呼び出しが無い場合はテキストからJSONを読む（保険）。読めなければ例外
function callClaude_(opts) {
  var body = {
    model: opts.model || getSetting_('CLAUDE_MODEL'),
    max_tokens: opts.maxTokens,
    system: opts.system,
    tools: [opts.tool],
    tool_choice: { type: 'tool', name: opts.tool.name },
    messages: [{ role: 'user', content: opts.user }],
  };
  var data = fetchJson_(opts.label || 'Claude API', INTERNAL.ANTHROPIC_ENDPOINT, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': getSecret_('ANTHROPIC_API_KEY'), 'anthropic-version': INTERNAL.ANTHROPIC_VERSION },
    payload: JSON.stringify(body),
    retry: true,
    hint: '（Claude APIキー・モデル名・残高を確認してください）',
  });
  var stopReason = data.stop_reason || '';
  var blocks = data.content || [];
  var toolUse = null;
  for (var i = 0; i < blocks.length; i++) {
    if (blocks[i].type === 'tool_use' && blocks[i].name === opts.tool.name) {
      toolUse = blocks[i];
      break;
    }
  }
  if (toolUse) return { input: toolUse.input || {}, stopReason: stopReason };

  var text = blocks
    .filter(function (b) { return b.type === 'text'; })
    .map(function (b) { return b.text; })
    .join('');
  try {
    return { input: parseJsonFromText_(text), stopReason: stopReason };
  } catch (e) {
    logWarn_('[debug] stop_reason=' + stopReason + ' / 出力(先頭300文字)=' + JSON.stringify(text.slice(0, 300)));
    throw e;
  }
}

// ---------------------------------------------------------------------
// Threads API
// ---------------------------------------------------------------------
// POST（form形式）。再試行しない（二重投稿防止）
function threadsPost_(label, path, params) {
  var payload = {};
  Object.keys(params).forEach(function (k) { payload[k] = params[k]; });
  payload.access_token = getSecret_('ACCESS_TOKEN');
  return fetchJson_(label, INTERNAL.THREADS_BASE + path, {
    method: 'post',
    payload: payload, // オブジェクトは form-urlencoded として送られる
    hint: '（Threadsのアクセストークン・権限を確認してください）',
  });
}

function threadsGet_(label, path, query) {
  var qs = Object.keys(query || {})
    .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(query[k]); })
    .concat(['access_token=' + encodeURIComponent(getSecret_('ACCESS_TOKEN'))])
    .join('&');
  return fetchJson_(label, INTERNAL.THREADS_BASE + path + '?' + qs, { retry: true, hint: '（Threadsのアクセストークン・権限を確認してください）' });
}
