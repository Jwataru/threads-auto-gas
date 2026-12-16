/**
 * Products.gs
 * 商品の取得・選定。Node.js版 product_provider.mjs ＋ post_once.mjs の「商品を選ぶ部分」の移植。
 *
 *  - 商品プロバイダ（楽天ブックス books / 楽天市場 ichiba / 楽天トラベル travel）の違い（エンドポイント・クエリ・レスポンス）をここに閉じ込める
 *  - 呼び出し側（Poster.gs）には、どちらでも同じ形の「共通商品オブジェクト」だけを返す
 *      { source, id, key, aliasKeys, title, price, caption, author, shop, affiliateUrl }
 *  - 重複防止キー: books は ISBN 等（接頭辞なし）/ ichiba は "ichiba:<itemCode>" / travel は "travel:<hotelNo>" / 共通でタイトルの正規化キー "title:<...>"
 *    ISBN が取れれば "isbn:<13桁>" も補助キーに持つ（取得元をまたいでも同じ本を重複投稿しない）
 */

// =====================================================================
// 1. 共通ユーティリティ・重複判定キー
// =====================================================================
function str_(v) {
  return v === undefined || v === null ? '' : String(v);
}

function stripHtml_(text) {
  return str_(text)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// タイトルの正規化キー用: NFKC・小文字化・「【送料無料】」等の販促括弧の除去・空白と記号の除去
function normalizeTitle_(title) {
  var base = str_(title).normalize('NFKC').toLowerCase();
  var withoutPromo = base.replace(/【[^】]*】/g, '');
  var pick = withoutPromo.replace(/[\s\p{P}\p{S}]/gu, '');
  if (pick.length >= 4) return pick;
  return base.replace(/[\s\p{P}\p{S}]/gu, '');
}

function titleKey_(title) {
  var n = normalizeTitle_(title);
  return n.length >= 4 ? 'title:' + n : null; // 短すぎるタイトルは別商品との誤判定防止のためキーを作らない
}

function isbnKey_(raw) {
  var digits = str_(raw).replace(/[^0-9Xx]/g, '');
  return digits.length === 13 || digits.length === 10 ? 'isbn:' + digits.toUpperCase() : null;
}

// 商品が持つ照合キーの集合（配列）
function productKeys_(product) {
  var keys = [product.key].concat(product.aliasKeys || []);
  var tk = titleKey_(product.title);
  if (tk) keys.push(tk);
  return keys.filter(Boolean);
}

// 履歴レコード（key / aliasKeys / title を持つ）が持つ照合キーの集合（配列）
function historyKeys_(rec) {
  var keys = [];
  if (rec && rec.key) keys.push(rec.key);
  ((rec && rec.aliasKeys) || []).forEach(function (k) { if (k) keys.push(k); });
  var tk = titleKey_(rec && rec.title);
  if (tk) keys.push(tk);
  return keys;
}

function recordMatchesProduct_(rec, product) {
  var pk = productKeys_(product);
  var hk = historyKeys_(rec);
  for (var i = 0; i < hk.length; i++) if (pk.indexOf(hk[i]) !== -1) return true;
  return false;
}

// 履歴（商品レコードの配列）から「照合キー → 最後に投稿した時刻(ms)」の索引を作る
function buildPostedIndex_(history) {
  var index = {};
  history.forEach(function (h) {
    var t = h.postedAtMs;
    historyKeys_(h).forEach(function (k) {
      if (index[k] === undefined || t > index[k]) index[k] = t;
    });
  });
  return index;
}

function lastPostedAt_(product, index) {
  var latest;
  productKeys_(product).forEach(function (k) {
    var t = index[k];
    if (t !== undefined && (latest === undefined || t > latest)) latest = t;
  });
  return latest;
}

// =====================================================================
// 2. 商品プロバイダ
// =====================================================================
function getProviderDef_(source) {
  if (source === 'books') {
    return {
      label: '楽天ブックス',
      endpoint: function () { return getSecret_('RAKUTEN_BOOKS_ENDPOINT') || INTERNAL.BOOKS_ENDPOINT; },
      genreIdOf: function (q) { return q.genreId || q.booksGenreId || null; },
      buildParams: function (q, plan, settings) {
        var p = {
          applicationId: getSecret_('RAKUTEN_APP_ID'),
          accessKey: getSecret_('RAKUTEN_ACCESS_KEY'),
          affiliateId: getSecret_('RAKUTEN_AFFILIATE_ID'),
          keyword: q.keyword,
          sort: plan.sort,
          page: String(plan.page),
          hits: String(settings.hits),
          format: 'json',
        };
        Object.keys(settings.extraParams).forEach(function (k) { p[k] = settings.extraParams[k]; });
        if (plan.or) p.orFlag = '1'; // いずれかの語を含む（OR）検索
        var g = this.genreIdOf(q);
        if (g) p.booksGenreId = g;
        return p;
      },
      normalizeItem: function (item) {
        var id = item.isbn || item.itemCode || item.affiliateUrl || item.title || null;
        if (!id) return null;
        return {
          source: 'books',
          id: String(id),
          key: String(id), // 既存の履歴との互換のため接頭辞なし
          aliasKeys: [isbnKey_(item.isbn)].filter(Boolean),
          title: item.title || item.itemName,
          price: item.itemPrice !== undefined ? item.itemPrice : item.price,
          caption: item.itemCaption || '',
          author: item.author || '',
          shop: '',
          affiliateUrl: item.affiliateUrl || item.itemUrl,
        };
      },
    };
  }
  if (source === 'ichiba') {
    return {
      label: '楽天市場',
      endpoint: function () { return getSecret_('RAKUTEN_ICHIBA_ENDPOINT') || INTERNAL.ICHIBA_ENDPOINT; },
      genreIdOf: function (q) { return q.genreId || null; }, // booksGenreId は楽天ブックス専用なので使わない
      buildParams: function (q, plan, settings) {
        var p = {
          applicationId: getSecret_('RAKUTEN_APP_ID'),
          accessKey: getSecret_('RAKUTEN_ACCESS_KEY'),
          affiliateId: getSecret_('RAKUTEN_AFFILIATE_ID'),
          keyword: q.keyword,
          sort: plan.sort,
          page: String(plan.page),
          hits: String(settings.hits),
          format: 'json',
          formatVersion: '2',
        };
        Object.keys(settings.extraParams).forEach(function (k) { p[k] = settings.extraParams[k]; });
        if (plan.or) p.orFlag = '1';
        var g = this.genreIdOf(q);
        if (g) p.genreId = g;
        return p;
      },
      normalizeItem: function (item) {
        var code = item.itemCode || null;
        var affiliateUrl = item.affiliateUrl || ''; // 空なら投稿対象外（非アフィリエイトURLに「アフィリエイトリンク」表記を付けないため）
        var id = code || affiliateUrl || item.itemName || null;
        if (!id) return null;
        return {
          source: 'ichiba',
          id: String(id),
          key: 'ichiba:' + id,
          aliasKeys: [isbnKey_(item.isbn)].filter(Boolean),
          title: str_(item.itemName || item.title).trim(),
          price: item.itemPrice !== undefined ? item.itemPrice : item.price,
          caption: stripHtml_([item.catchcopy, item.itemCaption].filter(Boolean).join(' ')),
          author: '',
          shop: str_(item.shopName),
          affiliateUrl: affiliateUrl,
        };
      },
    };
  }
  if (source === 'travel') {
    return {
      label: '楽天トラベル',
      supportsOr: false, // 楽天トラベルのキーワード検索は AND のみ（OR 検索は無い）
      minKeywordChars: 2, // keyword は2文字以上
      endpoint: function () { return getSecret_('RAKUTEN_TRAVEL_ENDPOINT') || INTERNAL.TRAVEL_ENDPOINT; },
      genreIdOf: function () { return null; }, // ジャンルIDは無い（地区は TRAVEL_EXTRA_PARAMS の middleClassCode で絞れる）
      buildParams: function (q, plan, settings) {
        var p = {
          applicationId: getSecret_('RAKUTEN_APP_ID'),
          accessKey: getSecret_('RAKUTEN_ACCESS_KEY'),
          affiliateId: getSecret_('RAKUTEN_AFFILIATE_ID'),
          keyword: q.keyword,
          sort: plan.sort,
          page: String(plan.page),
          hits: String(settings.hits),
          format: 'json',
          formatVersion: '2',
          responseType: 'middle',
        };
        Object.keys(settings.extraParams).forEach(function (k) { p[k] = settings.extraParams[k]; });
        return p;
      },
      // レスポンスの形の違い（{hotels:[{hotel:[{hotelBasicInfo},{hotelRatingInfo}]}]} / formatVersion=2 の {hotels:[[{hotelBasicInfo},{hotelRatingInfo}]]}）を、
      // { hotelBasicInfo, hotelRatingInfo, ... } の1つのオブジェクトにまとめる
      extractItems: function (data) {
        var hotels = data.hotels || data.Hotels || [];
        return (Array.isArray(hotels) ? hotels : []).map(function (h) {
          var parts = Array.isArray(h) ? h : (h && Array.isArray(h.hotel) ? h.hotel : [h && h.hotel ? h.hotel : h]);
          var merged = {};
          parts.forEach(function (part) {
            if (part && typeof part === 'object') Object.keys(part).forEach(function (k) { merged[k] = part[k]; });
          });
          return merged;
        });
      },
      normalizeItem: function (item) {
        var b = item.hotelBasicInfo || item;
        var r = item.hotelRatingInfo || {};
        var no = b.hotelNo;
        var url = str_(b.hotelInformationUrl);
        if (!no || !url) return null; // affiliateId を付けて取得した hotelInformationUrl がアフィリエイトURLになる
        var area = [b.address1, b.address2].filter(Boolean).join('');
        var review = Number(b.reviewAverage) > 0 ? '口コミ平均 ' + b.reviewAverage + '（' + (b.reviewCount || 0) + '件）' : '';
        var parts = [
          stripHtml_(b.hotelSpecial),
          b.nearestStation ? '最寄り駅: ' + b.nearestStation : '',
          stripHtml_(b.access) ? 'アクセス: ' + stripHtml_(b.access) : '',
          review,
          Number(r.breakfastAverage) > 0 ? '朝食 ' + r.breakfastAverage : '',
          Number(r.bathAverage) > 0 ? '風呂 ' + r.bathAverage : '',
        ].filter(Boolean);
        return {
          source: 'travel',
          id: String(no),
          key: 'travel:' + no,
          aliasKeys: [],
          title: str_(b.hotelName).trim(),
          price: b.hotelMinCharge, // 1室1泊の最安値の目安（税サ込）。時期・プランで変わる
          caption: parts.join(' / '),
          author: '',
          shop: area,
          affiliateUrl: url,
        };
      },
    };
  }
  return null;
}

// =====================================================================
// 検索テーマの「お休み」: 検索しても投稿できる商品が出なかったテーマは、しばらく使わない（毎回同じ外れテーマを検索しないため）
//   スクリプトプロパティ SEARCH_COOLDOWN に { テーマのキー: 解除する時刻(ms) } を保存する（シートには出さない）
// =====================================================================
var SEARCH_COOLDOWN_PROP = 'SEARCH_COOLDOWN';

function cooldownKey_(q) { return String((q && q.label) || '') + '|' + String((q && q.keyword) || ''); }

function loadSearchCooldown_() {
  var map = {};
  try { map = JSON.parse(PropertiesService.getScriptProperties().getProperty(SEARCH_COOLDOWN_PROP) || '{}') || {}; } catch (e) { map = {}; }
  var now = Date.now();
  Object.keys(map).forEach(function (k) { if (!(map[k] > now)) delete map[k]; });
  return map;
}

function saveSearchCooldown_(map) {
  try { PropertiesService.getScriptProperties().setProperty(SEARCH_COOLDOWN_PROP, JSON.stringify(map)); } catch (e) { logWarn_('検索テーマの休止の記録に失敗: ' + e.message); }
}

function markSearchCooldown_(q, reason) {
  var days = getSetting_('SEARCH_COOLDOWN_DAYS');
  if (!(days > 0) || !q) return;
  var map = loadSearchCooldown_();
  map[cooldownKey_(q)] = Date.now() + days * 86400000;
  saveSearchCooldown_(map);
  logInfo_('  このテーマ「' + q.label + '」は商品が出なかったため（' + reason + '）、' + days + '日間は検索に使いません');
}

function clearSearchCooldown_(q) {
  var map = loadSearchCooldown_();
  if (map[cooldownKey_(q)]) { delete map[cooldownKey_(q)]; saveSearchCooldown_(map); }
}

// 楽天APIは「1秒に1回程度」の制限があり、続けて呼ぶと HTTP 429 になる。前回の呼び出しから一定時間（1.3秒）あける
var RAKUTEN_MIN_INTERVAL_MS = 1300;
var _lastRakutenCallMs = 0;
function throttleRakuten_() {
  var wait = _lastRakutenCallMs + RAKUTEN_MIN_INTERVAL_MS - Date.now();
  if (wait > 0) sleep_(wait);
  _lastRakutenCallMs = Date.now();
}

// 商品プロバイダを取得する。戻り値: { id, label, settings, genreIdOf(query), search(query, {page, sort}) }
function getProductProvider_(source) {
  var def = getProviderDef_(source);
  if (!def) throw new Error('「設定」シートの「商品の取得元」が不正です: ' + JSON.stringify(source) + '（books か ichiba か travel）');
  var settings = getProductSourceSettings_(source);

  return {
    id: source,
    label: def.label,
    supportsOr: def.supportsOr !== false,
    minKeywordChars: def.minKeywordChars || 1,
    settings: settings,
    genreIdOf: function (q) { return def.genreIdOf(q); },

    // 検索を1回実行する。失敗しても throw せず { products: [], error } を返す
    search: function (query, plan) {
      throttleRakuten_();
      var params = def.buildParams(query, plan, settings);
      var qs = Object.keys(params)
        .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); })
        .join('&');
      var referer = getSecret_('RAKUTEN_REFERER');
      var data;
      try {
        data = fetchJson_(def.label + ' 商品検索', def.endpoint() + '?' + qs, {
          retry: true,
          headers: { Referer: referer, Origin: referer },
          hint: '（' + def.label + 'APIのスコープ・アクセスキー・許可ドメイン（RAKUTEN_REFERER）の設定を確認してください）',
        });
      } catch (e) {
        // 楽天トラベルは、該当が0件のとき HTTP 404（not_found）を返す。エラーではなく「0件」として扱う
        if (source === 'travel' && e.status === 404) return { products: [], error: '投稿可能な商品が0件でした' };
        return { products: [], error: e.message, failed: true }; // 通信・制限などのエラー（「0件」とは区別する）
      }

      // レスポンス形状の違い（{ Items: [{ Item: {...} }] } / formatVersion=2 の { Items: [{...}] } / 小文字キー）を吸収する
      var rawItems = def.extractItems ? def.extractItems(data) : (data.Items || data.items || []);
      var items = (Array.isArray(rawItems) ? rawItems : [])
        .map(function (x) { return (x && (x.Item || x.item)) || x; })
        .filter(Boolean);
      var products = items
        .map(function (item) { return def.normalizeItem(item); })
        .filter(function (p) { return p && p.key && p.title && p.affiliateUrl; });
      return { products: products, error: products.length ? null : '投稿可能な商品が0件でした' };
    },
  };
}

// =====================================================================
// 3. 検索条件の決定・検索・候補の分類
// =====================================================================
// 今回の検索条件（テーマ・sort・page）を決める。
//   avoidKeys: 直近の商品投稿で使った検索テーマのキー（ラベル／キーワード）。これを避けて選び、残りが無いときだけ避けずに選ぶ
//   overrides: テスト用の固定指定 { keyword, genreId, queryIndex, sort, page }（通常は未指定）
function chooseSearchPlan_(provider, searchQueries, excludeLabels, avoidKeys, overrides) {
  overrides = overrides || {};
  var query;
  if (overrides.keyword) {
    query = { label: overrides.keyword, keyword: overrides.keyword, genreId: overrides.genreId || undefined };
  } else if (overrides.queryIndex !== undefined && overrides.queryIndex !== null) {
    query = searchQueries[Number(overrides.queryIndex)];
    if (!query) throw new Error('queryIndex が範囲外です（0〜' + (searchQueries.length - 1) + '）');
  } else {
    var notTried = searchQueries.filter(function (q) { return excludeLabels.indexOf(q.label) === -1; });
    var cool = loadSearchCooldown_();
    var awake = notTried.filter(function (q) { return !cool[cooldownKey_(q)]; });
    if (awake.length) notTried = awake; // 休止中のテーマを除く（全部が休止中のときだけ、休止中でも使う）
    else if (notTried.length) logWarn_('すべての検索テーマが休止中のため、休止中のテーマも使います');
    var fresh = notTried.filter(function (q) { return !searchQueryIsIn_(q, avoidKeys); }); // 直近で使っていない検索テーマを優先
    query = pickRandom_(fresh.length ? fresh : notTried.length ? notTried : searchQueries);
  }
  // sort の優先順位: 固定指定 > テーマ個別の sort（「テーマ管理」シートのソート列）> 設定の候補からランダム
  var sort = overrides.sort || query.sort || pickRandom_(provider.settings.sorts);
  var page = overrides.page ? Number(overrides.page) : 1 + Math.floor(Math.random() * provider.settings.maxPage);
  return { query: query, sort: sort, page: page };
}

// 指定の page / sort で空振りしたら、page=1 → fallback の条件 の順に戻して再試行する。
// 検索テーマにジャンルID（genreId）があるときは、まずジャンルIDつきで試し、すべて空振りならジャンルIDなしで同じ順に試す
function searchWithFallback_(provider, plan) {
  var fb = provider.settings.fallback;
  var raw = [
    { page: plan.page, sort: plan.sort },
    { page: fb.page, sort: plan.sort },
    { page: fb.page, sort: fb.sort },
  ];
  var chain = raw.filter(function (c, i, arr) {
    for (var j = 0; j < arr.length; j++) if (arr[j].page === c.page && arr[j].sort === c.sort) return j === i;
    return true;
  });

  var hadError = false;
  var query = plan.query;
  var genreId = provider.genreIdOf(query);
  var withoutGenre = {};
  Object.keys(query).forEach(function (k) { withoutGenre[k] = query[k]; });
  withoutGenre.genreId = undefined;
  withoutGenre.booksGenreId = undefined;
  var stages = genreId ? [{ q: query, genre: genreId }, { q: withoutGenre, genre: null }] : [{ q: query, genre: null }];

  for (var s = 0; s < stages.length; s++) {
    var stage = stages[s];
    if (genreId && !stage.genre) logWarn_('  → ジャンルID ' + genreId + ' では商品が見つからなかったため、ジャンルIDなしで再検索します');
    // 条件の並び: まず元のキーワードで page/sort を変えながら。それでも0件なら、キーワードを短くして（単語を減らして）1回ずつ
    var attempts = chain.map(function (cond) { return { cond: cond, kw: stage.q.keyword, relaxed: false }; });
    relaxedKeywords_(stage.q.keyword, provider.minKeywordChars).forEach(function (kw) { attempts.push({ cond: { page: 1, sort: chain[chain.length - 1].sort }, kw: kw, relaxed: true }); });
    // 最後の手段: すべての語を「いずれかを含む」（OR）で探す。範囲が広がるので、ターゲットに合うかどうかは後段のAIの選出で絞る
    if (provider.supportsOr && String(stage.q.keyword || '').split(/[\s　]+/).filter(Boolean).length >= 2) {
      attempts.push({ cond: { page: 1, sort: chain[chain.length - 1].sort, or: true }, kw: stage.q.keyword, relaxed: true, or: true });
    }
    for (var c = 0; c < attempts.length; c++) {
      var cond = attempts[c].cond;
      var q2 = stage.q;
      if (attempts[c].relaxed) {
        q2 = {};
        Object.keys(stage.q).forEach(function (k) { q2[k] = stage.q[k]; });
        q2.keyword = attempts[c].kw;
        logInfo_(attempts[c].or ? '  → 語のどれかを含む（OR）検索で探します' : '  → キーワードを短くして探します: "' + attempts[c].kw + '"');
      }
      logInfo_('検索条件: source=' + provider.id + ' query="' + query.label + '" keyword="' + q2.keyword + '" genreId=' + (stage.genre || '-') + ' page=' + cond.page + ' sort=' + cond.sort);
      var r = provider.search(q2, cond);
      if (r.products.length > 0) {
        return {
          products: r.products,
          search: {
            source: provider.id,
            query: query.label,
            keyword: q2.keyword,
            genreId: stage.genre || null,
            page: cond.page,
            sort: cond.sort,
            or: !!cond.or,
          },
        };
      }
      if (r.failed) hadError = true;
      logWarn_('  → 空振り: ' + r.error);
    }
  }
  return { products: [], search: null, hadError: hadError };
}

// キーワードを短くした候補（単語が3つ以上なら先頭2つ→先頭1つ、2つなら先頭1つ）。楽天の検索は単語が多いほど（AND検索のため）0件になりやすい
function relaxedKeywords_(keyword, minChars) {
  var words = String(keyword || '').split(/[\s　]+/).filter(Boolean);
  var out = [];
  for (var n = words.length - 1; n >= 1 && out.length < 2; n--) {
    var kw = words.slice(0, n).join(' ');
    if (kw.replace(/\s/g, '').length >= (minChars || 1)) out.push(kw); // 楽天トラベルは2文字以上
  }
  return out;
}

// 取得した商品を「未投稿」と「投稿済み（古い順）」に分ける
function rankCandidates_(products, history) {
  var index = buildPostedIndex_(history);
  var fresh = products.filter(function (p) { return lastPostedAt_(p, index) === undefined; });
  var posted = products
    .filter(function (p) { return lastPostedAt_(p, index) !== undefined; })
    .sort(function (a, b) { return lastPostedAt_(a, index) - lastPostedAt_(b, index); });
  return { fresh: fresh, posted: posted };
}

// =====================================================================
// 4. 商品のベスト1選出（AI）
// =====================================================================
// 戻り値: { index（-1=合うものが無い）, reason }。AI_MAX_ATTEMPTS 回失敗したら throw
function askBestPick_(gate, candidates) {
  var maxAttempts = getSetting_('AI_MAX_ATTEMPTS');
  var lastError;
  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      var res = callClaude_({
        label: 'Claude 商品選出',
        system: buildBestPickSystemPrompt_({ persona: gate.settings.personaSummary, profileText: gate.profileText }),
        tool: BEST_PICK_TOOL,
        user: buildBestPickUserPrompt_(candidates, { captionChars: getSetting_('BEST_PICK_CAPTION_CHARS') }),
        maxTokens: INTERNAL.CLAUDE_MAX_TOKENS_RELEVANCE,
      });
      var input = res.input;
      var index = Number(input && input.selectedIndex);
      if (!isFinite(index) || Math.floor(index) !== index || index < -1 || index >= candidates.length) {
        throw new Error('selectedIndex が -1〜' + (candidates.length - 1) + ' の整数ではありません（' + JSON.stringify(input && input.selectedIndex) + '）');
      }
      return { index: index, reason: typeof input.reason === 'string' ? input.reason.trim() : '' };
    } catch (e) {
      lastError = e;
      logWarn_('  商品の選出に失敗（' + attempt + '/' + maxAttempts + '）: ' + e.message);
    }
  }
  throw lastError;
}

// 候補（未投稿 or 再投稿対象）から、ターゲットに最も合う1点を選ぶ。無ければ null（呼び出し側が別の検索条件で探し直す）
function pickRelevant_(candidates, gate) {
  var pool = candidates.filter(function (p) { return !gate.rejected[p.key]; }).slice(0, getSetting_('RELEVANCE_MAX_CANDIDATES'));
  if (pool.length === 0) return null;
  if (!getSetting_('RELEVANCE_GATE_ENABLED')) return { product: pool[0], reason: null };

  var verdict;
  try {
    verdict = askBestPick_(gate, pool);
  } catch (e) {
    if (getSetting_('RELEVANCE_PASS_ON_ERROR')) {
      logWarn_('  ⚠ 商品の選出ができなかったため先頭の候補を通過させます: 『' + pool[0].title + '』');
      return { product: pool[0], reason: '選出不能のため通過' };
    }
    logWarn_('  スキップ（選出不能）: ' + pool.length + '件の候補はすべて見送ります — ' + e.message);
    pool.forEach(function (p) { gate.rejected[p.key] = true; });
    return null;
  }
  if (verdict.index === -1) {
    logInfo_('  ターゲットに合う商品が候補（' + pool.length + '件）にありませんでした' + (verdict.reason ? ' — ' + verdict.reason : ''));
    pool.forEach(function (p) { gate.rejected[p.key] = true; });
    return null;
  }
  var product = pool[verdict.index];
  logInfo_('  ベスト1を選出（候補' + pool.length + '件中 [' + verdict.index + ']）: 『' + product.title + '』' + (verdict.reason ? ' — ' + verdict.reason : ''));
  return { product: product, reason: verdict.reason };
}

// 未投稿でターゲットに合う商品が見つかるまで、条件を変えて最大 MAX_SEARCH_TRIES 回検索する。
//   - どの検索でも「未投稿でターゲットに合う商品」が無かったときだけ、全件投稿済みだった検索結果から、古い履歴の商品を再投稿対象にする
function pickProduct_(provider, history, searchQueries, gate, avoidKeys, overrides) {
  var triedLabels = [];
  var seenPlans = {};
  var repostPool = null;
  var maxTries = getSetting_('MAX_SEARCH_TRIES');

  for (var i = 1; i <= maxTries; i++) {
    // 検索テーマを次々に切り替えて探す。ただし、投稿の時間（約5分半）を使い切らないよう、残りが少なくなったら止める
    if (i > 1 && timeLeftMs_() < 110000) {
      logWarn_('実行時間の残りが少ないため、商品探しをここで止めます（' + (i - 1) + '回目まで）');
      break;
    }
    var plan = chooseSearchPlan_(provider, searchQueries, triedLabels, avoidKeys, overrides);
    var planId = plan.query.label + '|' + plan.page + '|' + plan.sort;
    if (seenPlans[planId]) break; // 固定指定で、同じ条件を繰り返すだけの場合
    seenPlans[planId] = true;
    triedLabels.push(plan.query.label);

    var found = searchWithFallback_(provider, plan);
    if (found.products.length === 0) {
      if (!found.hadError && !overrides) markSearchCooldown_(plan.query, '該当0件');
      continue;
    }
    logInfo_(provider.label + 'から ' + found.products.length + ' 件取得');

    var ranked = rankCandidates_(found.products, history);
    if (ranked.fresh.length === 0) {
      logInfo_('  この検索結果はすべて投稿済みでした');
      if (!overrides) markSearchCooldown_(plan.query, '全件投稿済み');
      if (!repostPool) repostPool = { posted: ranked.posted, search: found.search };
      continue;
    }
    var picked = pickRelevant_(ranked.fresh, gate);
    if (picked) { if (!overrides) clearSearchCooldown_(plan.query); return { product: picked.product, isFallback: false, search: found.search, relevanceReason: picked.reason }; }
    if (!overrides) markSearchCooldown_(plan.query, 'ターゲットに合う商品なし');
    logInfo_('  この検索結果に、ターゲットに合う未投稿の商品はありませんでした。別の検索条件で探し直します');
  }

  if (repostPool) {
    logWarn_('⚠ 未投稿でターゲットに合う商品が無いため、投稿済みの商品から再投稿を探します');
    var rp = pickRelevant_(repostPool.posted, gate);
    if (rp) {
      logWarn_('⚠ 全件投稿済みのため最古の履歴から再投稿します');
      return { product: rp.product, isFallback: true, search: repostPool.search, relevanceReason: rp.reason };
    }
  }
  throw new Error(
    '投稿できる商品が見つかりませんでした（' + provider.label + '。ターゲットに合う商品が無かった、または取得できませんでした。' +
      '検索テーマが広すぎないか確認し、メニュー「初期セットアップ → ④ 設定生成」で作り直すか、もう一度実行してください）'
  );
}
