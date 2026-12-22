// Foretally branding: a slim brand bar on app pages, a small tag on hole boards, and a footer.
(function () {
  const BRAND = 'Foretally', BY = 'Live scoring by Mulligan Outfitters';
  // Reticle flag mark (concept A): gold scope ring, cream flagstick, gold pennant
  const flag = '<svg viewBox="0 0 100 100" width="22" height="22" aria-hidden="true">' +
    '<circle cx="50" cy="50" r="38" fill="none" stroke="#c9a24a" stroke-width="6"/>' +
    '<path d="M50 4v16M50 80v16M4 50h16M80 50h16" stroke="#c9a24a" stroke-width="6" stroke-linecap="round"/>' +
    '<path d="M50 70V27" stroke="#f3ead7" stroke-width="6" stroke-linecap="round"/>' +
    '<path d="M52 27l17 6.5L52 40z" fill="#c9a24a"/><ellipse cx="50" cy="71" rx="9" ry="3" fill="#f3ead7"/></svg>';
  // favicon + home-screen icon
  for (const [rel, href] of [['icon', 'assets/mark.svg'], ['apple-touch-icon', 'assets/icon.png']]) {
    if (!document.querySelector(`link[rel="${rel}"]`)) {
      const l = document.createElement('link'); l.rel = rel; l.href = href; document.head.appendChild(l);
    }
  }
  function add() {
    if (!/^Foretally/.test(document.title)) document.title = BRAND + ' – ' + document.title;
    if (document.body.classList.contains('board')) {
      const t = document.createElement('div'); t.className = 'brandtag';
      t.innerHTML = flag.replace('width="22" height="22"', 'width="100%" height="100%"') + `<span>${BRAND}</span><small style="opacity:.8;font-weight:500">· mulliganoutfitters.golf</small>`;
      document.body.appendChild(t);
      return;
    }
    const bar = document.createElement('a'); bar.className = 'brandbar'; bar.href = 'events.html';
    bar.innerHTML = `${flag}<b>${BRAND}</b><span>${BY}</span>`;
    document.body.insertBefore(bar, document.body.firstChild);
    const foot = document.createElement('footer'); foot.className = 'brandfoot';
    foot.innerHTML = `<b>${BRAND}</b> · ${BY} · Burlington, Colorado<br><a href="https://mulliganoutfitters.golf/foretally.html" style="color:var(--gold);font-weight:700">Scoring your own event? mulliganoutfitters.golf</a> · <a href="https://mulliganoutfitters.golf/shop.html#accessories" style="color:var(--gold);font-weight:700">Custom logo golf gear</a>`;
    document.body.appendChild(foot);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();
