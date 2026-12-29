# Live Tournament Scoring (online version)

Phones score over cell data, with no Wi-Fi or laptop. Everything is stored in the
"Tournament Scoreboard" Supabase project.

## Pages
- `index.html` – open or create an event, QR code for cart signs, board links
- `score.html?e=CODE` – team phones (keeps scores on the phone when there's no signal)
- `leaderboard.html?e=CODE` – live standings for anyone, anywhere
- `board.html?e=CODE&hole=7` – a hole board / clubhouse TV
- `admin.html?e=CODE` – event setup, scoring rules, settling scores, demo

## Hosting
Any static host works (GitHub Pages, Netlify). The pages talk straight to Supabase.

## Security
Scores, team codes and the admin PIN are checked inside the database. Team codes
and PINs can't be read from outside. After 8 wrong PINs, admin locks for 10 minutes.

## Hosting: moving from GitHub Pages to Cloudflare Pages

GitHub Pages doesn't allow commercial/SaaS sites, so the site moves to Cloudflare Pages. The files need no build step; `_headers` and `404.html` are ready.

1. **Cloudflare account** (free) at dash.cloudflare.com.
2. **Pages project:** Workers & Pages → Create → Pages → Connect to Git → pick `wordenfarms85-hue/tournament-scoreboard`, branch `main`. Framework: None. Build command: empty. Output directory: `/`. Deploy. Check it at the `*.pages.dev` address.
3. **Add the domain to Cloudflare:** Add a site → `mulliganoutfitters.golf` → Free plan. Cloudflare copies the DNS records.
4. **Switch nameservers at Namecheap:** Domain List → Manage → Nameservers → Custom DNS → the two Cloudflare nameservers. Takes minutes to a few hours.
5. **Custom domains on the Pages project:** add `mulliganoutfitters.golf` and `www.mulliganoutfitters.golf`. Then a Redirect Rule: www → apex (301, keep path and query).
6. **Email:** Namecheap's email forwarding stops when the nameservers move (no addresses at the domain are in use). For a pro address later, use Cloudflare Email Routing (free).
7. **Check** home, shop, Foretally, a board, the score page and Stripe checkout on the new host. Then turn off GitHub Pages in the repo settings and delete the `CNAME` file.

Pushes to `main` keep deploying automatically, same as now.
