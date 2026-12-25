/**
 * 高速道路ナビゲーション：給油価格と、SA・PAの店の取り込み（Google Apps Script）
 * NEXCO東日本・中日本・西日本の価格一覧と、3社＋首都高の公式サイトの店の情報を読み、自分のアプリに渡します。
 * 自分専用で使ってください。価格は6時間以内、店の情報は30日以内に取り直しません。
 *
 * 置き方
 *  1. script.google.com のプロジェクトに、中身を全部これに置き換えて保存
 *  2. 左の「サービス」＋ → Drive API を追加（PDFから文字を取り出すのに使います）
 *  3. testAll を実行して、3社とも件数が出ることを確認
 *  4. updateShops を実行（店の情報を集める。1回押せば、あとは自動で続きを読み、15分ほどで終わる。以後は30日ごとに自動）
 *  5. デプロイ → 新しいデプロイ → ウェブアプリ（実行: 自分 / アクセス: 全員）→ URLをアプリの設定に貼る
 *
 * 前の版から更新するとき：中身を置き換えて保存 → updateShops を実行 → デプロイを管理 → 鉛筆 → 新バージョン → デプロイ。URLはそのまま。
 */
var SOURCES = { east: '東日本', central: '中日本', west: '西日本' };

function doGet(e) {
  if (e && e.parameter && e.parameter.what === 'shops') return ContentService.createTextOutput(shopsJson_()).setMimeType(ContentService.MimeType.JSON);
  if (e && e.parameter && e.parameter.what === 'orbis') return typeof orbisJson_ === 'function' ? ContentService.createTextOutput(orbisJson_()).setMimeType(ContentService.MimeType.JSON) : json_({ error: 'none' });
  if (e && e.parameter && e.parameter.what === 'link') return json_(link_(e.parameter.u));
  if (e && e.parameter && e.parameter.what === 'geo') return json_(geo_(e.parameter.q));
  var out = { stations: [], errors: [] };
  Object.keys(SOURCES).forEach(function (k) {
    try { out.stations = out.stations.concat(load_(k)); }
    catch (err) { out.errors.push(SOURCES[k] + ': ' + err.message); }
  });
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* Googleマップの短い共有リンクを、元の長いURLに戻す。Googleマップ以外のURLは開かない */
function link_(u) {
  var short = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\/[\w\-\/]+/, long = /^https:\/\/(www\.|maps\.)?google\.(com|co\.jp)\/maps/;
  u = String(u || '').replace(/^http:/, 'https:');
  try {
    for (var i = 0; i < 5; i++) {
      if (long.test(u)) return { url: u };
      var c = /^https:\/\/consent\.google\.[a-z.]+\/.*[?&]continue=([^&]+)/.exec(u); if (c) { u = decodeURIComponent(c[1]); continue; }
      if (!short.test(u)) return { error: 'Googleマップのリンクではありません' };
      var h = UrlFetchApp.fetch(u, { followRedirects: false, muteHttpExceptions: true }).getHeaders(), to = h.Location || h.location; if (Array.isArray(to)) to = to[0];
      if (!to) return { error: 'リンクの行き先が分かりませんでした' }; u = String(to);
    }
  } catch (err) { return { error: 'リンクを開けませんでした（' + err.message + '）' }; }
  return { error: 'リンクの行き先が分かりませんでした' };
}
/* 住所や施設の名前を、緯度・経度に直す */
function geo_(q) {
  try { var r = Maps.newGeocoder().setLanguage('ja').setRegion('jp').geocode(String(q || '').slice(0, 200)), x = r && r.results && r.results[0]; if (!x) return { error: '「' + q + '」が見つかりません' }; return { lat: x.geometry.location.lat, lon: x.geometry.location.lng, name: x.formatted_address }; }
  catch (err) { return { error: '場所を調べられませんでした（' + err.message + '）' }; }
}
/* 確認用：自分の共有リンクに書き換えて実行すると、ログに元のURLが出る */
function testLink() { Logger.log(JSON.stringify(link_('https://maps.app.goo.gl/ここに自分のリンク'))); }

function load_(key) {
  var cache = CacheService.getScriptCache(), hit = cache.get('v4_' + key);
  if (hit) return JSON.parse(hit);
  var list = fetchList_(key);
  if (!list.length) throw new Error('価格を読み取れませんでした');
  cache.put('v4_' + key, JSON.stringify(list), 6 * 3600);
  return list;
}

function fetchList_(key) {
  return key === 'west' ? west_() : parse_(fetchText_(key));
}

/** 西日本は、公式ページの表が読み込んでいるデータファイルを読む */
function west_() {
  var base = 'https://www.w-holdings.co.jp/service/gas/price/';
  var json = JSON.parse(UrlFetchApp.fetch(base + 'json/data.json').getContentText('UTF-8').replace(/^\uFEFF/, ''));
  var m = /(20\d\d)年\s*(\d+)月\s*(\d+)日現在/.exec(UrlFetchApp.fetch(base).getContentText('UTF-8'));
  return westList_(json, m ? ymd_(m[1], m[2], m[3]) : '');
}

function westList_(json, date) {
  var out = [];
  json.forEach(function (x) {
    var label = String(x.sa_pa || '').replace(/<[^>]+>/g, '').normalize('NFKC');
    var name = /^\s*(.{1,14}?(?:SA|PA))/.exec(label);
    var p = [x.regular_gasoline, x.high_octane_gasoline, x.light_gasoline].map(function (v) { return parseInt(String(v).normalize('NFKC'), 10); });
    if (!name || !p.every(function (v) { return v >= 80 && v <= 400; })) return;
    var d = label.slice(name[0].length) + String(x.up_down_line || '');
    var method = String(x.refueling_method || '');
    var car = /普通車[:：]([^、,]*)/.exec(method), self = /セルフ/.test(car ? car[1] : method + label) ? true : method ? false : null;
    out.push({ name: name[1], dir: /上下/.test(d) ? 0 : /上/.test(d) ? 1 : /下/.test(d) ? 2 : 0, p: p, date: date,
      brand: brand_(x.brand_name) || String(x.brand_name || '').replace(/<[^>]+>/g, '').trim(), self: self,
      big: self === true && /大型車[:：][^、,]*(スタッフ|フル)/.test(method),
      hours: String(x.business_hours || '').replace(/<[^>]+>/g, ' ').normalize('NFKC').replace('24時間営業', '24時間').trim() });
  });
  return out;
}

function fetchText_(key) {
  if (key === 'central') return pdfText_(UrlFetchApp.fetch('https://sapa.c-nexco.co.jp/Content/storage/pdf/gs_weekly2.pdf').getBlob());
  for (var back = 0; back < 15; back++) {          // 東日本はファイル名が日付
    var day = Utilities.formatDate(new Date(Date.now() - back * 86400000), 'Asia/Tokyo', 'yyyyMMdd');
    var res = UrlFetchApp.fetch('https://www.driveplaza.com/cms/gasoline/' + day + '.pdf', { muteHttpExceptions: true });
    if (res.getResponseCode() === 200 && String(res.getBlob().getContentType()).indexOf('pdf') >= 0) return pdfText_(res.getBlob());
  }
  throw new Error('最新のPDFが見つかりません');
}

function pdfText_(blob) {
  var file = Drive.Files.create({ name: 'gs_tmp', mimeType: 'application/vnd.google-apps.document' }, blob, { ocrLanguage: 'ja' });
  try { return DocumentApp.openById(file.id).getBody().getText(); }
  finally { DriveApp.getFileById(file.id).setTrashed(true); }   // 一時ファイルはごみ箱へ
}

/** 東日本・中日本：「施設名」の行のあとに、ハイオク・レギュラー・軽油の順で数字が3つ並ぶ */
function parse_(text) {
  text = String(text).normalize('NFKC');
  var now = new Date(), date = '', m;
  if ((m = /令和\s*(\d+)年\s*(\d+)月\s*(\d+)日/.exec(text))) date = ymd_(2018 + Number(m[1]), m[2], m[3]);
  else if ((m = /(20\d\d)年\s*(\d+)月\s*(\d+)日/.exec(text))) date = ymd_(m[1], m[2], m[3]);
  else if ((m = /(\d{1,2})月\s*(\d{1,2})日/.exec(text))) date = ymd_(now.getFullYear() - (Number(m[1]) > now.getMonth() + 1 ? 1 : 0), m[1], m[2]);

  var head = /^([^\s()|、。]{1,14}?(?:SA|PA))((?:\s*(?:\([^)]*\)|上り線|下り線|上下集約|上り|下り))*)\s*$/;
  var out = [], cur = null;
  function flush() {
    if (cur && cur.n.length === 3 && cur.n.every(function (v) { return v >= 80 && v <= 400; }))
      out.push({ name: cur.name, dir: cur.dir, p: [cur.n[1], cur.n[0], cur.n[2]], date: date,     // レギュラー・ハイオク・軽油
        brand: cur.brand, self: cur.self, big: cur.big, hours: cur.hours });
    cur = null;
  }
  function dirOf(s) { return /上下/.test(s) ? 0 : /上/.test(s) ? 1 : /下/.test(s) ? 2 : -1; }
  text.split(/[\n\t]+/).forEach(function (raw) {
    var line = raw.trim(); if (!line) return;
    var h = head.exec(line);
    if (h) { flush(); var d = dirOf(h[2]); cur = { name: h[1], dir: d < 0 ? 0 : d, n: [], brand: '', self: /セルフ/.test(h[2]), big: false, hours: '' }; return; }
    if (!cur) return;
    if (cur.n.length < 3) {                       // ブランドとセルフの表示は価格より前にある
      if (!cur.brand) cur.brand = brand_(line);
      if (/セルフ/.test(line)) { cur.self = true; if (/※\s*1/.test(line)) cur.big = true; }   // ※1 = 大型車以外はセルフ
    }
    var hr = /24時間|\d{1,2}:\d{2}\s*[~〜]\s*\d{1,2}:\d{2}/.exec(line);
    if (hr && !cur.hours) cur.hours = hr[0].replace(/\s/g, '');
    if (!cur.n.length && /^\(?(上り線|下り線|上下集約|上り|下り|上|下)\)?$/.test(line)) { cur.dir = dirOf(line); return; }
    var nums = /^(?:\d{1,3}円?(?:\s+|$))+/.exec(line);
    if (nums) nums[0].match(/\d+/g).forEach(function (v) { if (cur.n.length < 3) cur.n.push(Number(v)); });
  });
  flush();
  return out;
}
function brand_(s) {
  s = String(s || '').replace(/<[^>]+>/g, ' ').normalize('NFKC');
  return /ENEOS|エネオス/i.test(s) ? 'ENEOS' : /apollo|出光/i.test(s) ? 'apollostation' : /コスモ|COSMO/i.test(s) ? 'コスモ' : /キグナス/.test(s) ? 'キグナス' : /SOLATO/i.test(s) ? 'SOLATO' : '';
}
function ymd_(y, m, d) { return y + '-' + ('0' + m).slice(-2) + '-' + ('0' + d).slice(-2); }

/** 動作確認：3社の件数と最初の3件を表示する（取り直して確かめる） */
function testAll() {
  Object.keys(SOURCES).forEach(function (k) {
    try {
      var list = fetchList_(k);
      Logger.log(SOURCES[k] + ': ' + list.length + 'か所 ' + JSON.stringify(list.slice(0, 3)));
      var n = function (f) { return list.filter(f).length; };
      Logger.log('　ブランドあり ' + n(function (x) { return x.brand; }) + ' / セルフ ' + n(function (x) { return x.self === true; }) + ' / 営業時間あり ' + n(function (x) { return x.hours; }));
      if (k === 'west') Logger.log(UrlFetchApp.fetch('https://www.w-holdings.co.jp/service/gas/price/json/data.json').getContentText('UTF-8').slice(0, 700));
      if (!list.length && k === 'west') Logger.log(UrlFetchApp.fetch('https://www.w-holdings.co.jp/service/gas/price/json/data.json').getContentText('UTF-8').slice(0, 1500));
    } catch (err) {
      Logger.log(SOURCES[k] + ' エラー: ' + err.message);
    }
  });
}

/* ================= SA・PAの店 ================= */
var SHOP = {
  W: 'https://www.w-holdings.co.jp', C: 'https://sapa.c-nexco.co.jp', E: 'https://www.driveplaza.com', S: 'https://www.shutoko-sv.jp',
  FILE: '高速道路ナビ_店の情報.json', WORK: '高速道路ナビ_店の情報_作業中.json', WAIT: 700, LIMIT: 270000
};

/** 店の情報を最初から集め直す。6分の制限があるので、少しずつ自動で続ける */
function updateShops() {
  var w = { at: day_(new Date()), list: [], queue: [], fail: 0 }, log = [];
  [['東日本', east_], ['中日本', centralIndex_], ['西日本', westIndex_], ['首都高', shuto_]].forEach(function (x) {
    try { var n0 = w.list.length, q0 = w.queue.length; x[1](w); log.push(x[0] + ' ' + (w.list.length - n0) + 'か所' + (w.queue.length > q0 ? '（店のページ' + (w.queue.length - q0) + '件）' : '')); }
    catch (err) { log.push(x[0] + ' 読めません（' + err.message + '）'); }
  });
  Logger.log(log.join(' / ')); if (!w.list.length) throw new Error('どの会社の一覧も読めませんでした');
  saveFile_(SHOP.WORK, w); stepShops();
}

function stepShops() {
  var t0 = Date.now(), w = JSON.parse(readFile_(SHOP.WORK) || 'null'); clearTriggers_('stepShops'); if (!w) return;
  while (w.queue.length && Date.now() - t0 < SHOP.LIMIT) {
    var q = w.queue.shift(), x = w.list[q[1]];
    try { Utilities.sleep(SHOP.WAIT); (q[0] === 'C' ? centralShops_ : westShops_)(x, q[2]); } catch (err) { w.fail++; if (!q[3]) { q[3] = 1; w.queue.push(q); } }
  }
  if (w.queue.length) {
    saveFile_(SHOP.WORK, w); ScriptApp.newTrigger('stepShops').timeBased().after(60000).create();
    Logger.log('途中まで集めました。残り' + w.queue.length + 'ページ。1分後から自動で続けます。このまま閉じて大丈夫です。'); return;
  }
  w.list.forEach(function (x) {
    (x.g || []).forEach(function (id) { var k = WEST_KIND.filter(function (q) { return q[0] === id; })[0]; if (k[2] && !x.s.some(function (y) { return k[3].test(y[4] || ''); })) x.s.push([k[1], k[2], 0]); });
    delete x.g; x.s = tidy_(x.s);
  });
  var good = w.list.filter(function (x) { return x.s.length; });
  saveFile_(SHOP.FILE, { at: w.at, list: good }); saveFile_(SHOP.WORK, null);
  clearTriggers_('updateShops'); ScriptApp.newTrigger('updateShops').timeBased().everyDays(30).atHour(4).create();
  Logger.log('終わりました。店のあるSA・PA ' + good.length + 'か所、店 ' + good.reduce(function (n, x) { return n + x.s.length; }, 0) + '件' + (w.fail ? '（読み直し' + w.fail + '回）' : '') + '。次は30日後に自動で更新します。');
}

function shopsJson_() {
  var done = readFile_(SHOP.FILE); if (done) return done;
  var w = JSON.parse(readFile_(SHOP.WORK) || 'null');
  return JSON.stringify({ error: w ? '店の情報を集めている途中です（残り' + w.queue.length + 'ページ）' : 'Apps Scriptで updateShops を実行してください' });
}

/** 動作確認：集まった店を会社ごとに数え、例を出す */
function testShopList() {
  var j = JSON.parse(shopsJson_()); if (j.error) { Logger.log(j.error); return; }
  ['E', 'C', 'W', 'S'].forEach(function (c) {
    var l = j.list.filter(function (x) { return x.c === c; }), n = function (k) { return l.filter(function (x) { return x.s.some(function (y) { return y[0] === k; }); }).length; };
    Logger.log({ E: '東日本', C: '中日本', W: '西日本', S: '首都高' }[c] + ': ' + l.length + 'か所（コンビニのある所 ' + n('conv') + '、飲食 ' + n('food') + '、売店 ' + n('shop') + '）' + l.slice(0, 3).map(function (x) { return x.n + ['', '上り', '下り'][x.d] + '=' + x.s.map(function (y) { return y[1]; }).join('・'); }).join(' / '));
  });
}

/* ---------- 東日本：条件検索の結果に、全SA・PAの店名が載っている ---------- */
function east_(w) {
  var at = {}; [['3020', 'conv'], ['2010', 'food'], ['2020', 'food'], ['2070', 'food'], ['3030', 'food'], ['3010', 'shop'], ['3040', 'shop']].forEach(function (q, i) {
    if (i) Utilities.sleep(SHOP.WAIT); parseEast_(page_(SHOP.E + '/dp/SAPAServRes?HIGHWAY=AA&ITEM=' + q[0])).forEach(function (x) {
      var k = x.n + x.d + x.r; if (!at[k]) { at[k] = { c: 'E', n: x.n, d: x.d, r: x.r, s: [] }; w.list.push(at[k]); }
      x.names.forEach(function (n) { at[k].s.push([q[1], n, 0]); });
    });
  });
  if (!w.list.length) throw new Error('形式が変わっています');
}
function parseEast_(h) {
  return h.split('box-sapa"').slice(1).map(function (b) {
    var road = /txt-road">([^<]*)</.exec(b), nm = /sapa-detail"[^>]*>([^<]*)</.exec(b), dd = /選択した条件<\/dt>\s*<dd>([\s\S]*?)<\/dd>/.exec(b); if (!nm || !dd) return null;
    var p = place_(nm[1]); return { n: p.n, d: p.d, r: road ? road[1].trim() : '', names: dd[1].split(/&nbsp;/).map(function (t) { return t.replace(/<[^>]*>/g, '\n').split('\n').map(function (u) { return u.trim(); }).filter(String)[0] || ''; }).filter(String) };
  }).filter(Boolean);
}

/* ---------- 中日本：路線図から番号を集め、店舗情報のページを読む ---------- */
function centralIndex_(w) {
  var seen = {}, n = 0; (page_(SHOP.C + '/search/highway').match(/<area\b[^>]*>/g) || []).forEach(function (a) {
    var g = function (k) { var m = new RegExp('\\b' + k + '="([^"]*)"').exec(a); return m ? m[1] : ''; }, nm = g('alt'); if (!nm) return;
    [['data-up', 1], ['data-down', 2], ['data-out', 1], ['data-in', 2]].forEach(function (q) {
      var id = g(q[0]); if (!/^\d+$/.test(id) || seen[id]) return; seen[id] = 1; n++;
      w.list.push({ c: 'C', n: place_(nm).n, d: q[1], r: g('data-roadname'), s: [] }); w.queue.push(['C', w.list.length - 1, id]);
    });
  });
  if (!n) throw new Error('形式が変わっています');
}
function centralShops_(x, id) { x.s = parseCentral_(page_(SHOP.C + '/sapa/shop?sapainfoid=' + id)); }
function parseCentral_(h) {
  var re = /<h2 class="heading">((?:(?!<\/h2>)[\s\S])*)<\/h2>\s*(?:<p class="time">((?:(?!<\/p>)[\s\S])*)<\/p>\s*)?<p class="[^"]*shop-label">([^<]*)<\/p>/g, m, out = [];
  while ((m = re.exec(h))) { var n = strip_(m[1]), t = strip_(m[2]), c = strip_(m[3]); out.push([/コンビニ/.test(c) ? 'conv' : /みやげ|ショッピング|売店|物販|宝くじ|くじ/.test(c) ? 'shop' : 'food', n, /^24時間/.test(t) ? 1 : 0, t.length <= 24 ? t : '']); }
  return out;
}

/* ---------- 西日本：一覧ファイル＋グルメ・ショッピングのページ ---------- */
var WEST_KIND = [['service_convenience', 'conv', 'コンビニ', /コンビニ/], ['service_restaurant', 'food', 'レストラン', /レストラン/], ['service_snack', 'food', 'フードコート', /スナック|フードコート/], ['service_cafe', 'food', 'カフェ', /カフェ/],
  ['service_bakery', 'food', 'ベーカリー', /ベーカリー/], ['service_takeout', 'food', 'テイクアウト', /テイクアウト/], ['service_specialty_gourmet', 'food', '', /飲食専門/], ['service_shopping', 'shop', 'ショッピングコーナー', /ショッピング/], ['service_specialty_shopping', 'shop', '', /専門店/]];
function westIndex_(w) {
  var j = JSON.parse(page_(SHOP.W + '/sapa/json/map-search.json').replace(/^\uFEFF/, '')), a = Array.isArray(j) ? j : j.items || j.data || [], n = 0;
  a.forEach(function (o) {
    var on = WEST_KIND.filter(function (k) { return o[k[0]]; }); if (!on.length) return; n++;
    w.list.push({ c: 'W', n: place_(o.sa_pa).n, d: o.up_down_line === 'up' ? 1 : o.up_down_line === 'down' ? 2 : 0, r: String(o.road_name || '').replace(/^[A-Z]+\d+[A-Z]?\s*/, ''), s: [], g: on.map(function (k) { return k[0]; }) });
    var i = w.list.length - 1; if (on.some(function (k) { return k[1] === 'food'; })) w.queue.push(['W', i, o.id + '/gourmet']); if (on.some(function (k) { return k[1] !== 'food'; })) w.queue.push(['W', i, o.id + '/shopping']);
  });
  if (!n) throw new Error('形式が変わっています');
}
function westShops_(x, path) { parseWest_(page_(SHOP.W + '/sapa/' + path + '/')).forEach(function (y) { x.s.push(y); }); }
function parseWest_(h) {
  var re = /box-tag__area">([^<]*)<[\s\S]*?ttl-heading-06">([^<]*)</g, m, out = [], seen = {};
  while ((m = re.exec(h))) { var a = strip_(m[1]), n = strip_(m[2]), k = WEST_KIND.filter(function (q) { return q[3].test(a); })[0]; if (!n || seen[n]) continue; seen[n] = 1; out.push([k ? k[1] : 'shop', n, 0, '', a]); }
  return out;
}

/* ---------- 首都高：一覧の「あり・なし」 ---------- */
function shuto_(w) {
  var n = 0; page_(SHOP.S + '/pa').split(/href="\/pa\//).slice(1).forEach(function (b) {
    var h = /<h3[^>]*>([^<]*)</.exec(b); if (!h) return; var t = b.normalize('NFKC'), has = function (k) { return t.indexOf('アイコン ' + k + 'あり') >= 0; }, p = place_(h[1]), s = [];
    if (has('コンビニ')) s.push(['conv', 'コンビニ', 0]); if (has('食堂')) s.push(['food', '食堂', 0]); if (has('カフェ')) s.push(['food', 'カフェ', 0]); if (has('ショッピング')) s.push(['shop', '売店', 0]);
    w.list.push({ c: 'S', n: p.n, d: p.d, r: '首都高速', s: s }); n++;
  });
  if (!n) throw new Error('形式が変わっています');
}

/* ---------- 共通 ---------- */
function page_(u) { var r = UrlFetchApp.fetch(u, { muteHttpExceptions: true }); if (r.getResponseCode() !== 200) throw new Error('応答 ' + r.getResponseCode()); return r.getContentText('UTF-8'); }
function strip_(h) { return String(h || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').normalize('NFKC').replace(/\s+/g, ' ').trim(); }
function place_(s) {
  s = strip_(s); var u = /上り|外回り|西行き|\(上\)/.test(s), d = /下り|内回り|東行き|\(下\)/.test(s);
  return { n: s.replace(/\([^)]*\)/g, '').replace(/ハイウェイオアシス$/, '').replace(/(サービスエリア|パーキングエリア|SA|PA)$/, '').replace(/\s/g, ''), d: u === d ? 0 : u ? 1 : 2 };
}
/** 店名の飾りを取り、同じ店をまとめる */
function tidy_(s) {
  var CONV = /セブン.?イレブン|ファミリー ?マート|ローソン|ミニストップ|デイリー ?ヤマザキ|ポプラ|セイコーマート/, out = [], seen = {};
  var a = s.map(function (y) {
    var n = strip_(y[1]).replace(/^[■●◆★☆・\s]+/, ''), q = /[『「]([^』」]{2,})[』」]/.exec(n); if (q) n = q[1]; n = n.replace(/\([^)]*\)$/, '').trim();
    return [CONV.test(n) ? 'conv' : y[0], n, y[2] ? 1 : 0, y[3] || ''];
  }).filter(function (y) { return y[1] && !/^(ファミポート|ATM|自動販売機|予約弁当|EV.*|宝くじ.*|ガスステーション.*)$/.test(y[1]); });
  ['conv', 'food', 'shop'].forEach(function (k) { a.forEach(function (y) { var id = y[1].replace(/[\s・\-－ー‐−]/g, '').toLowerCase(); if (y[0] !== k || seen[id]) return; seen[id] = 1; out.push(y[3] ? y : y.slice(0, 3)); }); });
  if (out.some(function (y) { return y[0] === 'conv' && CONV.test(y[1]); })) out = out.filter(function (y) { return !/^コンビニ(エンス(ストア)?)?$/.test(y[1]); });
  return out;
}
function day_(d) { return Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd'); }
function file_(name) { var p = PropertiesService.getScriptProperties(), id = p.getProperty('F_' + name); if (id) { try { var f = DriveApp.getFileById(id); if (!f.isTrashed()) return f; } catch (err) { /* 消されていたら作り直す */ } } var g = DriveApp.createFile(name, 'null', 'application/json'); p.setProperty('F_' + name, g.getId()); return g; }
function readFile_(name) { var t = file_(name).getBlob().getDataAsString('UTF-8'); return t === 'null' ? '' : t; }
function saveFile_(name, o) { file_(name).setContent(JSON.stringify(o)); }
function clearTriggers_(fn) { ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === fn) ScriptApp.deleteTrigger(t); }); }
