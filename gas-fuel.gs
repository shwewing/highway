/**
 * ハイウェイ先読み：給油価格の取り込み（Google Apps Script）
 * 高速GS（https://highwaygs.jp/）の路線ページを、アプリから頼まれた路線だけ読みにいきます。
 * 相手のサイトに負担をかけないよう、同じページは6時間以内に取り直しません。自分専用で使ってください。
 *
 * 置き方: script.google.com で新しいプロジェクトを作って全文を貼り付け → testFuel を1回実行して許可
 *        → デプロイ > 新しいデプロイ > ウェブアプリ（実行: 自分 / アクセス: 全員）→ URLをアプリの設定に貼る
 */
var HOURS = 6;   // CacheServiceの上限が6時間

function doGet(e) {
  var slugs = String((e && e.parameter && e.parameter.r) || '').split(',')
    .filter(function (s) { return /^[a-z0-9]{2,20}$/.test(s); }).slice(0, 4);
  var pages = [];
  slugs.forEach(function (slug) {
    [1, 2].forEach(function (dir) {               // 1=上り・外回り 2=下り・内回り
      var text = pageText_(slug + '-' + dir);
      if (text) pages.push({ slug: slug, dir: dir, text: text });
    });
  });
  return ContentService.createTextOutput(JSON.stringify({ pages: pages })).setMimeType(ContentService.MimeType.JSON);
}

function pageText_(id) {
  var cache = CacheService.getScriptCache(), props = PropertiesService.getScriptProperties();
  var hit = cache.get(id);
  if (hit !== null) return hit;
  var last = Number(props.getProperty('t_' + id) || 0);
  if (Date.now() - last < 10 * 60 * 1000) return '';            // 失敗した直後は繰り返さない
  props.setProperty('t_' + id, String(Date.now()));
  Utilities.sleep(1000);
  var res = UrlFetchApp.fetch('https://highwaygs.jp/route/' + id + '.html', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return '';
  var text = priceLines_(res.getContentText('UTF-8'));
  if (text) cache.put(id, text, HOURS * 3600);
  return text;
}

/** HTMLから、施設名・価格・日付の行だけを残す */
function priceLines_(html) {
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?(span|b|strong|em|i|a|small|font)\b[^>]*>/gi, ' ').replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&yen;/g, '')
    .split('\n').map(function (s) { return s.replace(/\s+/g, ' ').trim(); })
    .filter(function (s) { return s && s.length < 80 && /(SA|PA|IC|JCT|ＳＡ|ＰＡ|レギュラー|ハイオク|軽油|円|^\d{2,3}$|20\d\d[\/年])/.test(s); }).join('\n');
}

function testFuel() { Logger.log(pageText_('tomeishin-2') || '取得できませんでした'); }
