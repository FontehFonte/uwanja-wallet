# Uwanja Wallet

Small loans (Ksh 100–500) for NSL and KPL footballers in Kenya, sent to M-Pesa within 30 minutes.

## What's here
- `index.html` – public website
- `app/` – player app: sign up with phone + 4-digit PIN, club and league, and at least one proof (FIFA Connect ID, national ID number or licence photo); request loans; report repayments with the M-Pesa code
- `admin/` – admin console: loan requests with a 30-minute countdown, player verification (with licence photos), payment confirmation, players, loans, settings, CSV export
- `netlify/functions/api.mjs` – the API; data is stored in Netlify Blobs (store `uwanja`)
- `alerts.html` – hidden Netlify form used to email the admin about new requests and verifications

## Setup on Netlify
1. Environment variable `ADMIN_PASSWORD` (8+ characters) – required; admin calls are refused without it. Redeploy after setting it.
2. Forms: enable form detection, redeploy, then add an email notification for the `uwanja-alerts` form.
3. In the admin console Settings, fill in where players should send repayments.

Money is sent and received manually through M-Pesa; the admin records the M-Pesa codes. Fee levels are placeholders until set in Settings. Lending must comply with the Central Bank of Kenya rules that apply to the business.
