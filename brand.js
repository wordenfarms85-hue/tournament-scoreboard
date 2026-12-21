// Foretally branding: a slim brand bar on app pages, a small tag on hole boards, and a footer.
(function () {
  const BRAND = 'Foretally', BY = 'Live scoring by Mulligan Outfitters';
  const flag = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 2v20" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M7 3h11l-3 4 3 4H7z" fill="currentColor"/></svg>';
  function add() {
    if (!/^Foretally/.test(document.title)) document.title = BRAND + ' – ' + document.title;
    if (document.body.classList.contains('board')) {
      const t = document.createElement('div'); t.className = 'brandtag';
      t.innerHTML = flag + `<span>${BRAND}</span>`;
      document.body.appendChild(t);
      return;
    }
    const bar = document.createElement('a'); bar.className = 'brandbar'; bar.href = 'index.html';
    bar.innerHTML = `${flag}<b>${BRAND}</b><span>${BY}</span>`;
    document.body.insertBefore(bar, document.body.firstChild);
    const foot = document.createElement('footer'); foot.className = 'brandfoot';
    foot.innerHTML = `<b>${BRAND}</b> · ${BY} · Burlington, Colorado`;
    document.body.appendChild(foot);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();
