// Mulligan Outfitters cart: kept on the visitor's device, paid in one Stripe checkout.
// Prices shown here are for display; the checkout server uses its own price list.
(function () {
  const KEY = 'moCart', LOGO = 'moLogo';
  const STORE = 'https://qsbbdfmmcuyjyttgsjzj.supabase.co/storage/v1/object/logos/';
  const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg',
    'application/pdf': 'pdf', 'application/postscript': 'eps', 'application/illustrator': 'ai' };
  const FN = 'https://qsbbdfmmcuyjyttgsjzj.supabase.co/functions/v1/checkout';
  const PUB = 'sb_publishable_4qWz4gJaZ7bRqis-7-c7SQ_R4AN-7Hy';
  const PATCH = ['Leatherette patch', 'Leather patch', 'Printed patch'];
  const ITEMS = {
    hat: { name: 'Custom Patch Trucker Hat', price: 30, ship: true, options: PATCH },
    patch: { name: 'Custom Patch', price: 10, ship: true, options: PATCH },
    fore99: { name: 'Foretally live scoring (1 event)', price: 149 },
    course: { name: 'Foretally course plan (1 year)', price: 499 },
    fore750: { name: 'Foretally scoring + our hole boards (1 event)', price: 750 },
    fore400: { name: 'Foretally scoring + boards on your screens (1 event)', price: 400 },
    league: { name: 'Foretally league season', price: 150 },
    marker: { name: 'Custom Ball Marker', price: 12, ship: true, options: ['3D printed', 'Engraved wood'], optPrice: { '3D printed': 12, 'Engraved wood': 15 } },
    divot: { name: 'Divot Tool and Ball Marker', price: 15, ship: true },
    bagtag: { name: 'Engraved Leatherette Bag Tag', price: 18, ship: true },
    towel: { name: 'Leather Patch Golf Towel', price: 28, ship: true, options: ['Leatherette patch', 'Leather patch'] },
    swaghat: { name: 'Mulligan Hat', price: 30, ship: true, options: ['Burlington Contour (cream)', 'Burlington Contour (brown)', 'Mulligan crest'] },
    swagtowel: { name: 'Mulligan Golf Towel', price: 26, ship: true, options: ['Burlington Contour (cream)', 'Burlington Contour (brown)', 'Mulligan crest'] },
    swagmarker: { name: 'Mulligan Crest Ball Marker', price: 10, ship: true },
    swagtag: { name: 'Mulligan Bag Tag', price: 16, ship: true, options: ['Burlington Contour (cream)', 'Burlington Contour (brown)', 'Mulligan crest'] },
    giftset: { name: 'Golfer Gift Set (marker, divot tool, bag tag)', price: 39, ship: true },
  };
  function priceOf(x) { const it = ITEMS[x.id]; return (it.optPrice && it.optPrice[x.option]) || it.price; }
  const FREE_OVER = 100, FLAT = 6;

  function get() { try { return (JSON.parse(localStorage.getItem(KEY)) || []).filter(x => ITEMS[x.id]); } catch (e) { return []; } }
  function set(c) { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) {} badge(); }
  function count() { return get().reduce((a, x) => a + x.qty, 0); }
  function badge() { document.querySelectorAll('[data-cart-count]').forEach(e => { e.textContent = count(); }); }
  function totals(c = get()) {
    const sub = c.reduce((a, x) => a + priceOf(x) * x.qty, 0);
    const gear = c.filter(x => ITEMS[x.id].ship).reduce((a, x) => a + priceOf(x) * x.qty, 0);
    const ship = gear ? (gear >= FREE_OVER ? 0 : FLAT) : 0;
    return { sub, gear, ship, total: sub + ship, hasGear: gear > 0 };
  }
  function toast(msg) {
    let t = document.getElementById('cartToast');
    if (!t) {
      t = document.createElement('div'); t.id = 'cartToast';
      t.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);background:#1f4d36;color:#f3ead7;padding:12px 18px;border-radius:12px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);z-index:99;display:flex;gap:14px;align-items:center';
      document.body.appendChild(t);
    }
    t.innerHTML = `${msg} <a href="cart.html" style="color:#c9a24a;font-weight:800">View cart</a>`;
    t.style.display = 'flex'; clearTimeout(t._h); t._h = setTimeout(() => { t.style.display = 'none'; }, 3500);
  }
  function add(id, option, qty = 1) {
    const it = ITEMS[id]; if (!it) return;
    if (it.options && !it.options.includes(option)) option = it.options[0];
    const c = get(), f = c.find(x => x.id === id && (x.option || '') === (option || ''));
    if (f) f.qty = Math.min(20, f.qty + qty); else c.push({ id, option: option || '', qty });
    set(c); toast(`Added ${it.name}${option ? ' (' + option + ')' : ''}`);
  }
  function setQty(i, q) { const c = get(); if (!c[i]) return; if (q <= 0) c.splice(i, 1); else c[i].qty = Math.min(20, q); set(c); }
  // Customer logo: uploaded to a private bucket (visitors can add files, never read them back) and sent with the order.
  function logo() { try { return JSON.parse(localStorage.getItem(LOGO)) || null; } catch (e) { return null; } }
  function clearLogo() { try { localStorage.removeItem(LOGO); } catch (e) {} }
  async function uploadLogo(file) {
    if (!file) throw new Error('Pick a file first');
    const ext = LOGO_TYPES[file.type] || ({ ai: 'ai', eps: 'eps', svg: 'svg' })[(file.name.split('.').pop() || '').toLowerCase()];
    if (!ext) throw new Error('Use a PNG, JPG, SVG, PDF, AI or EPS file');
    if (file.size > 10 * 1024 * 1024) throw new Error('That file is over 10 MB. Email it to mulliganoutfittersco@gmail.com instead.');
    const d = new Date(), day = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    const rnd = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
    const path = `${day}/${rnd}.${ext}`;
    const type = file.type || (ext === 'ai' ? 'application/illustrator' : ext === 'eps' ? 'application/postscript' : 'image/svg+xml');
    const r = await fetch(STORE + path, { method: 'POST', headers: { apikey: PUB, Authorization: 'Bearer ' + PUB, 'Content-Type': type, 'x-upsert': 'false' }, body: file });
    if (!r.ok) throw new Error('Upload didn\'t go through. Try again, or email your logo to mulliganoutfittersco@gmail.com.');
    const v = { path, name: file.name.slice(0, 80) };
    try { localStorage.setItem(LOGO, JSON.stringify(v)); } catch (e) {}
    return v;
  }
  async function checkout() {
    const c = get(); if (!c.length) throw new Error('Your cart is empty');
    const r = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: PUB },
      body: JSON.stringify({ items: c.map(x => ({ id: x.id, option: x.option, qty: x.qty })), logo: (logo() || {}).path || '' }) });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (r.status === 503) {
      // Cart checkout not switched on yet: a single scoring package still goes to its own Stripe page
      const LINKS = { fore99: 'https://buy.stripe.com/7sYcN5eew8ZQaN30bycjS04', fore750: 'https://buy.stripe.com/aFa6oH5I0dg65sJ2jGcjS01',
        fore400: 'https://buy.stripe.com/6oU6oHfiA6RI3kB8I4cjS02', league: 'https://buy.stripe.com/eVq6oH1rKfoef3j9M8cjS03', course: 'https://buy.stripe.com/eVq14n1rKeka08pbUgcjS05' };
      if (c.length === 1 && c[0].qty === 1 && LINKS[c[0].id]) { location.href = LINKS[c[0].id]; return; }
      throw new Error('Online checkout for this cart opens soon. Hats and patches can be bought on our Etsy shop right now, or email mulliganoutfittersco@gmail.com and we\'ll send you an invoice.');
    }
    if (!r.ok || !j.url) throw new Error(j.error || 'Checkout is not answering right now. Please try again.');
    location.href = j.url;
  }
  function clear() { set([]); clearLogo(); }
  window.MOCart = { ITEMS, FREE_OVER, FLAT, priceOf, get, add, setQty, totals, checkout, clear, badge, logo, clearLogo, uploadLogo };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', badge); else badge();
})();
