/**
 * 高速道路ナビゲーション：給油価格の取り込み（Google Apps Script）
 * NEXCO東日本・中日本・西日本が公開している価格一覧を読み、アプリに渡します。自分専用で使ってください。
 * 同じ一覧は6時間以内に取り直しません。
 *
 * 置き方
 *  1. script.google.com のプロジェクトに、中身を全部これに置き換えて保存
 *  2. 左の「サービス」＋ → Drive API を追加（PDFから文字を取り出すのに使います）
 *  3. testAll を実行して、3社とも件数が出ることを確認
 *  4. デプロイ → 新しいデプロイ → ウェブアプリ（実行: 自分 / アクセス: 全員）→ URLをアプリの設定に貼る
 */
var SOURCES = { east: '東日本', central: '中日本', west: '西日本' };

function doGet() {
  var out = { stations: [], errors: [] };
  Object.keys(SOURCES).forEach(function (k) {
    try { out.stations = out.stations.concat(load_(k)); }
    catch (err) { out.errors.push(SOURCES[k] + ': ' + err.message); }
  });
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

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
