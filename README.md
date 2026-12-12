# Uwanja Wallet

Website and player-app prototype for Uwanja Wallet: small emergency loans (Ksh 100–500) for football players in Kenya.

- `index.html` – marketing site (how it works, levels, fee calculator, reliability score, team verification, FAQ, pilot waitlist via Netlify Forms)
- `app/index.html` – player app demo (register, team verification, borrow, repay, history, profile). Data stays in the browser; no real money moves.
- `team/index.html` – team dashboard demo: club officials confirm which players are in their squad (names and positions only, never loans)
- `admin/index.html` – admin console demo: lending metrics, loan review queue, players (suspend/reactivate), clubs, M-Pesa log, risk flags, complaints, pricing and limits, CSV export for Excel
- `thanks.html` – waitlist confirmation page

The demos share data through the browser's localStorage, so pricing saved in the admin console and confirmations made on the team dashboard show up in the player app in the same browser. A production version needs a backend (e.g. Django + PostgreSQL), staff authentication and the M-Pesa Daraja API.

Static site, no build step. Deployed on Netlify from this repository.

Fees in the demo (5% / 8% / 12% for 7 / 14 / 30 days) are placeholders. Lending must not start until the applicable Central Bank of Kenya licensing or registration is in place.
