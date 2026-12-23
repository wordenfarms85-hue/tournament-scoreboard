/* Mulligan Outfitters visit counter: no cookies, no personal data. */
(function () {
  try {
    if (navigator.webdriver || /bot|crawl|spider|preview|lighthouse|headless/i.test(navigator.userAgent)) return;
    if (!/mulliganoutfitters\.golf$/.test(location.hostname)) return;
    if (localStorage.getItem('mo_notrack') === '1') return;
    var sid = sessionStorage.getItem('mo_sid');
    if (!sid) { sid = Math.random().toString(36).slice(2) + Date.now().toString(36); sessionStorage.setItem('mo_sid', sid); }
    var q = new URLSearchParams(location.search);
    var src = q.get('utm_source') || q.get('src') || q.get('ref') || '';
    if (!src && q.get('gclid')) src = 'Google Ads';
    if (!src && document.referrer) {
      var h = new URL(document.referrer).hostname.replace(/^www\./, '');
      if (!/mulliganoutfitters\.golf$/.test(h)) {
        var map = [[/google\./, 'Google'], [/facebook\.com|fb\.me/, 'Facebook'], [/instagram\.com/, 'Instagram'], [/bing\.com/, 'Bing'],
                   [/etsy\.com/, 'Etsy'], [/t\.co$|twitter\.com|x\.com/, 'X'], [/tiktok\.com/, 'TikTok'], [/duckduckgo/, 'DuckDuckGo'], [/yahoo\./, 'Yahoo']];
        src = h; for (var i = 0; i < map.length; i++) if (map[i][0].test(h)) { src = map[i][1]; break; }
      }
    }
    var w = Math.min(screen.width, screen.height);
    var dev = /iPad|Tablet/i.test(navigator.userAgent) || (w >= 600 && /Android|Mobi/i.test(navigator.userAgent)) ? 'Tablet' : /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'Phone' : 'Computer';
    var path = location.pathname.replace(/\/index\.html$/, '/') || '/';
    fetch('https://qsbbdfmmcuyjyttgsjzj.supabase.co/rest/v1/rpc/log_hit', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json', apikey: 'sb_publishable_4qWz4gJaZ7bRqis-7-c7SQ_R4AN-7Hy' },
      body: JSON.stringify({ p_path: path, p_source: src || null, p_device: dev, p_sid: sid })
    }).catch(function () {});
  } catch (e) {}
})();
