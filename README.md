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
