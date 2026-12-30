// "The Clubhouse" email list: a sign-up band placed just above the footer on home, shop and about.
(function () {
  const API = 'https://qsbbdfmmcuyjyttgsjzj.supabase.co/rest/v1/rpc/subscribe';
  const PUB = 'sb_publishable_4qWz4gJaZ7bRqis-7-c7SQ_R4AN-7Hy';
  const foot = document.querySelector('footer');
  if (!foot || document.getElementById('clubhouseSignup')) return;
  const css = document.createElement('style');
  css.textContent = `
  #clubhouseSignup{background:#13241a;border-top:1px solid rgba(201,162,74,.35);padding:42px 20px;text-align:center;color:#f1e8d6}
  #clubhouseSignup h2{font-family:'Playfair Display',Georgia,serif;font-size:30px;margin:0 0 6px;color:#f1e8d6}
  #clubhouseSignup p{margin:0 auto 18px;max-width:520px;opacity:.8;line-height:1.5}
  #clubhouseSignup form{display:flex;gap:8px;justify-content:center;flex-wrap:wrap;max-width:520px;margin:0 auto}
  #clubhouseSignup input{flex:1 1 240px;padding:14px 16px;border-radius:10px;border:1px solid rgba(201,162,74,.5);background:#0e1b14;color:#f1e8d6;font-size:16px}
  #clubhouseSignup button{padding:14px 22px;border-radius:10px;border:0;background:#c9a24a;color:#1c1600;font-weight:800;font-size:16px;cursor:pointer}
  #clubhouseSignup .msg{margin-top:12px;min-height:20px;font-size:14px}
  #clubhouseSignup small{display:block;margin-top:10px;opacity:.55;font-size:12px}`;
  document.head.appendChild(css);
  const sec = document.createElement('section');
  sec.id = 'clubhouseSignup';
  sec.innerHTML = `<h2>Join the Clubhouse – get 10% off</h2>
    <p>New drops, members-only deals and the odd story from the farm, plus 10% off your first order. No spam – a few emails a month at most.</p>
    <form><input type="email" required placeholder="you@email.com" aria-label="Email address" autocomplete="email">
      <button type="submit">Sign me up</button></form>
    <div class="msg" role="status"></div>
    <small>Unsubscribe anytime with one click.</small>`;
  foot.parentNode.insertBefore(sec, foot);
  if (location.hash === '#clubhouse') setTimeout(() => { sec.scrollIntoView({ behavior: 'smooth', block: 'center' }); sec.querySelector('input').focus({ preventScroll: true }); }, 400);
  const form = sec.querySelector('form'), msg = sec.querySelector('.msg'), btn = sec.querySelector('button');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    btn.disabled = true; msg.textContent = '';
    const src = (location.pathname.replace(/\W+/g, '') || 'home') + (new URLSearchParams(location.search).get('src') ? '-' + new URLSearchParams(location.search).get('src') : '');
    try {
      const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: PUB, Authorization: 'Bearer ' + PUB },
        body: JSON.stringify({ p_email: form.querySelector('input').value, p_source: src.slice(0, 40) }) });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || 'Something went wrong');
      form.style.display = 'none';
      msg.innerHTML = '<b style="color:#c9a24a">You\'re in.</b> Your 10% off code: <b style="font-size:20px;letter-spacing:.08em;color:#c9a24a;user-select:all">CLUBHOUSE10</b><br>Enter it at checkout on your first order.';
    } catch (err) { msg.textContent = err.message; btn.disabled = false; }
  });
})();
