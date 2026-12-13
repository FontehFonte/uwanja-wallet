// Uwanja Wallet API: players, verification, loan requests and admin actions.
// Data lives in Netlify Blobs (store "uwanja"). Admin access needs the
// ADMIN_PASSWORD environment variable set in Netlify; without it, admin calls are refused.
import { getStore } from "@netlify/blobs";
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";

const DAY = 864e5;
const MIN = 60e3;
const DEFAULTS = {
  fees: { 7: 5, 14: 8, 30: 12 },
  terms: { 7: true, 14: true, 30: true },
  min: 100,
  limits: [100, 200, 350, 500],
  repayTo: "",
  slaMinutes: 30,
};
const LEAGUES = ["NSL", "KPL"];
const MAX_PHOTO = 900_000; // characters of a data URL, roughly 650 KB of image

const store = () => globalThis.__UWANJA_STORE || getStore({ name: "uwanja", consistency: "strong" });
const env = (k) => (globalThis.Netlify?.env?.get?.(k) ?? process.env[k] ?? "");

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const fail = (status, error) => json({ error }, status);

function normPhone(p) {
  const d = String(p || "").replace(/[\s-]/g, "");
  let m = d.match(/^0([17]\d{8})$/) || d.match(/^\+?254([17]\d{8})$/);
  return m ? "254" + m[1] : null;
}
const clean = (s, n = 80) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const hashPin = (pin, salt) => scryptSync(String(pin), salt, 32).toString("hex");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const safeEq = (a, b) => {
  const x = Buffer.from(sha(String(a))), y = Buffer.from(sha(String(b)));
  return timingSafeEqual(x, y);
};
const ageOn = (dob, now) => {
  const d = new Date(dob), n = new Date(now);
  if (isNaN(d)) return -1;
  let a = n.getUTCFullYear() - d.getUTCFullYear();
  if (n.getUTCMonth() < d.getUTCMonth() || (n.getUTCMonth() === d.getUTCMonth() && n.getUTCDate() < d.getUTCDate())) a--;
  return a;
};

async function settings(s) {
  return { ...DEFAULTS, ...((await s.get("settings", { type: "json" })) || {}) };
}
async function listJSON(s, prefix) {
  const { blobs } = await s.list({ prefix });
  const out = await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })));
  return out.filter(Boolean);
}
async function playerLoans(s, phone) {
  return (await listJSON(s, `loans/${phone}/`)).sort((a, b) => b.requestedAt - a.requestedAt);
}

// Loan maths shared by player and admin views
function loanState(l, now = Date.now()) {
  if (l.status === "requested") return "requested";
  if (l.status === "rejected") return "rejected";
  const paid = (l.repayments || []).filter((r) => r.confirmed).reduce((a, r) => a + r.amount, 0);
  if (paid >= l.total) return "repaid";
  if (now > l.dueAt) return "overdue";
  return "active";
}
function decorate(l, now = Date.now()) {
  const paid = (l.repayments || []).filter((r) => r.confirmed).reduce((a, r) => a + r.amount, 0);
  const claimed = (l.repayments || []).filter((r) => !r.confirmed && !r.rejected).reduce((a, r) => a + r.amount, 0);
  return { ...l, paid, claimed, state: loanState(l, now) };
}
function levelFor(player, loans, set) {
  if (player.status !== "verified") return { level: 0, limit: 0 };
  const done = loans.filter((l) => l.status === "sent" && loanState(l) === "repaid");
  const ontime = done.filter((l) => !l.late).length, late = done.filter((l) => l.late).length;
  let lv = ontime >= 5 ? 4 : ontime >= 3 ? 3 : ontime >= 1 ? 2 : 1;
  lv = Math.max(1, lv - late);
  return { level: lv, limit: set.limits[lv - 1] };
}
const publicPlayer = (p) => {
  const { pinHash, salt, failed, lockUntil, ...rest } = p;
  return rest;
};

async function session(req, s) {
  const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!/^[a-f0-9]{64}$/.test(tok)) return null;
  const sess = await s.get(`sessions/${sha(tok)}`, { type: "json" });
  if (!sess || Date.now() - sess.created > 60 * DAY) return null;
  const p = await s.get(`players/${sess.phone}`, { type: "json" });
  return p || null;
}
async function newSession(s, phone) {
  const tok = randomBytes(32).toString("hex");
  await s.setJSON(`sessions/${sha(tok)}`, { phone, created: Date.now() });
  return tok;
}

async function adminOK(req, s) {
  const pw = env("ADMIN_PASSWORD");
  if (!pw || pw.length < 8) return "not-configured";
  const lock = (await s.get("admin-lock", { type: "json" })) || { failed: 0, until: 0 };
  if (lock.until > Date.now()) return "locked";
  const given = req.headers.get("x-admin-password") || "";
  if (given && safeEq(given, pw)) {
    if (lock.failed) await s.setJSON("admin-lock", { failed: 0, until: 0 });
    return "ok";
  }
  lock.failed = (lock.failed || 0) + 1;
  if (lock.failed >= 10) { lock.until = Date.now() + 15 * MIN; lock.failed = 0; }
  await s.setJSON("admin-lock", lock);
  return "bad";
}

function proofFrom(body) {
  const fifaId = clean(body.fifaId, 30);
  const nationalId = clean(body.nationalId, 20).replace(/\s/g, "");
  const photo = typeof body.photo === "string" && body.photo.startsWith("data:image/") ? body.photo : "";
  if (nationalId && !/^\d{6,10}$/.test(nationalId)) return { error: "National ID should be 6 to 10 digits." };
  if (photo.length > MAX_PHOTO) return { error: "The licence photo is too large. Try a smaller picture." };
  if (!fifaId && !nationalId && !photo) return { error: "Add at least one proof: FIFA Connect ID, national ID number or a photo of your player licence." };
  return { fifaId, nationalId, photo };
}

export default async (req) => {
  const s = store();
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
  const method = req.method;
  let body = {};
  if (method === "POST" || method === "PUT") {
    try { body = await req.json(); } catch { return fail(400, "Invalid request."); }
  }
  const now = Date.now();

  try {
    // ---------- public ----------
    if (path === "/settings" && method === "GET") {
      const set = await settings(s);
      return json({ fees: set.fees, terms: set.terms, min: set.min, limits: set.limits, slaMinutes: set.slaMinutes });
    }

    if (path === "/register" && method === "POST") {
      const phone = normPhone(body.phone);
      if (!phone) return fail(400, "Enter a Safaricom number like 0712 345 678.");
      if (!/^\d{4}$/.test(String(body.pin || ""))) return fail(400, "Choose a 4-digit PIN.");
      const name = clean(body.name, 60);
      if (name.split(/\s+/).length < 2) return fail(400, "Enter your full name as on your ID.");
      if (ageOn(body.dob, now) < 18) return fail(400, "You must be 18 or older to use Uwanja.");
      const league = LEAGUES.includes(body.league) ? body.league : null;
      if (!league) return fail(400, "Choose NSL or KPL.");
      const club = clean(body.club, 60);
      if (!club) return fail(400, "Enter your club.");
      if (!body.consent) return fail(400, "Please accept how we use your details.");
      const proof = proofFrom(body);
      if (proof.error) return fail(400, proof.error);
      if (await s.get(`players/${phone}`, { type: "json" })) return fail(409, "This number already has an account. Log in instead.");
      const salt = randomBytes(16).toString("hex");
      const player = {
        phone, name, dob: clean(body.dob, 10), club, league, pos: clean(body.pos, 20),
        fifaId: proof.fifaId, nationalId: proof.nationalId, hasPhoto: !!proof.photo,
        status: "pending", submittedAt: now, created: now, salt, pinHash: hashPin(body.pin, salt),
      };
      if (proof.photo) await s.set(`photos/${phone}`, proof.photo);
      await s.setJSON(`players/${phone}`, player);
      return json({ token: await newSession(s, phone) });
    }

    if (path === "/login" && method === "POST") {
      const phone = normPhone(body.phone);
      const p = phone && (await s.get(`players/${phone}`, { type: "json" }));
      if (!p) return fail(401, "Wrong phone number or PIN.");
      if (p.lockUntil > now) return fail(429, "Too many wrong PINs. Try again in 15 minutes.");
      if (!safeEq(hashPin(body.pin, p.salt), p.pinHash)) {
        p.failed = (p.failed || 0) + 1;
        if (p.failed >= 5) { p.lockUntil = now + 15 * MIN; p.failed = 0; }
        await s.setJSON(`players/${phone}`, p);
        return fail(401, "Wrong phone number or PIN.");
      }
      if (p.failed || p.lockUntil) { p.failed = 0; p.lockUntil = 0; await s.setJSON(`players/${phone}`, p); }
      return json({ token: await newSession(s, phone) });
    }

    // ---------- player ----------
    if (path.startsWith("/me")) {
      const p = await session(req, s);
      if (!p) return fail(401, "Please log in again.");
      const set = await settings(s);
      const loans = await playerLoans(s, p.phone);

      if (path === "/me" && method === "GET") {
        return json({
          player: publicPlayer(p), loans: loans.map((l) => decorate(l, now)), ...levelFor(p, loans, set),
          settings: { fees: set.fees, terms: set.terms, min: set.min, limits: set.limits, repayTo: set.repayTo, slaMinutes: set.slaMinutes },
        });
      }
      if (path === "/me/proof" && method === "POST") {
        if (p.status === "verified") return fail(400, "You're already verified.");
        const proof = proofFrom(body);
        if (proof.error) return fail(400, proof.error);
        const league = LEAGUES.includes(body.league) ? body.league : p.league;
        Object.assign(p, { fifaId: proof.fifaId, nationalId: proof.nationalId, club: clean(body.club, 60) || p.club, league, status: "pending", submittedAt: now, rejectReason: "" });
        if (proof.photo) { await s.set(`photos/${p.phone}`, proof.photo); p.hasPhoto = true; }
        await s.setJSON(`players/${p.phone}`, p);
        return json({ ok: true });
      }
      if (path === "/me/loans" && method === "POST") {
        if (p.status === "suspended") return fail(403, "Your account is suspended. Contact Uwanja.");
        if (p.status !== "verified") return fail(403, "You can borrow once Uwanja has verified your details.");
        if (loans.some((l) => l.status === "requested" || (l.status === "sent" && loanState(l, now) !== "repaid")))
          return fail(409, "You already have a request or loan open.");
        const { limit } = levelFor(p, loans, set);
        const amt = Math.round(Number(body.amount));
        const term = Number(body.term);
        if (!set.terms[term]) return fail(400, "That repayment period isn't available.");
        if (!(amt >= set.min && amt <= limit) || amt % 50) return fail(400, `Choose an amount from Ksh ${set.min} to Ksh ${limit}, in steps of 50.`);
        const fee = Math.round((amt * set.fees[term]) / 100);
        const id = `${now.toString(36)}${randomBytes(2).toString("hex")}`.toUpperCase();
        const loan = { id, phone: p.phone, name: p.name, club: p.club, league: p.league, amount: amt, fee, total: amt + fee, term, feePct: set.fees[term], status: "requested", requestedAt: now, repayments: [] };
        await s.setJSON(`loans/${p.phone}/${id}`, loan);
        return json({ loan: decorate(loan, now) });
      }
      const rm = path.match(/^\/me\/loans\/([A-Z0-9]+)\/repay$/);
      if (rm && method === "POST") {
        const l = await s.get(`loans/${p.phone}/${rm[1]}`, { type: "json" });
        if (!l || l.status !== "sent") return fail(404, "Loan not found.");
        const d = decorate(l, now);
        const amount = Math.round(Number(body.amount));
        const code = clean(body.code, 12).toUpperCase();
        if (!/^[A-Z0-9]{8,12}$/.test(code)) return fail(400, "Enter the M-Pesa confirmation code, for example SLK4H7XXXX.");
        if (!(amount >= 1 && amount <= d.total - d.paid - d.claimed)) return fail(400, "Check the amount you paid.");
        l.repayments = [...(l.repayments || []), { amount, code, at: now, confirmed: false }];
        await s.setJSON(`loans/${p.phone}/${l.id}`, l);
        return json({ ok: true });
      }
      return fail(404, "Not found.");
    }

    // ---------- admin ----------
    if (path.startsWith("/admin")) {
      const ok = await adminOK(req, s);
      if (ok === "not-configured") return fail(503, "Set ADMIN_PASSWORD (8+ characters) in Netlify: Project configuration → Environment variables, then redeploy.");
      if (ok === "locked") return fail(429, "Too many wrong passwords. Try again in 15 minutes.");
      if (ok !== "ok") return fail(401, "Wrong admin password.");
      const set = await settings(s);

      if (path === "/admin/data" && method === "GET") {
        const players = await listJSON(s, "players/");
        const loans = await listJSON(s, "loans/");
        const byPhone = {};
        loans.forEach((l) => (byPhone[l.phone] = byPhone[l.phone] || []).push(l));
        return json({
          now,
          settings: set,
          players: players.map((p) => ({ ...publicPlayer(p), ...levelFor(p, byPhone[p.phone] || [], set) })),
          loans: loans.map((l) => decorate(l, now)),
        });
      }
      const ph = path.match(/^\/admin\/photo\/(254\d{9})$/);
      if (ph && method === "GET") {
        const img = await s.get(`photos/${ph[1]}`, { type: "text" });
        return img ? json({ photo: img }) : fail(404, "No photo.");
      }
      const pa = path.match(/^\/admin\/players\/(254\d{9})$/);
      if (pa && method === "POST") {
        const p = await s.get(`players/${pa[1]}`, { type: "json" });
        if (!p) return fail(404, "Player not found.");
        const a = body.action;
        if (a === "verify") Object.assign(p, { status: "verified", verifiedAt: now, rejectReason: "" });
        else if (a === "reject") Object.assign(p, { status: "rejected", rejectReason: clean(body.reason, 200) || "Details could not be confirmed." });
        else if (a === "suspend") p.status = "suspended";
        else if (a === "reactivate") p.status = p.verifiedAt ? "verified" : "pending";
        else return fail(400, "Unknown action.");
        await s.setJSON(`players/${p.phone}`, p);
        return json({ ok: true });
      }
      const la = path.match(/^\/admin\/loans\/(254\d{9})\/([A-Z0-9]+)$/);
      if (la && method === "POST") {
        const key = `loans/${la[1]}/${la[2]}`;
        const l = await s.get(key, { type: "json" });
        if (!l) return fail(404, "Loan not found.");
        const a = body.action;
        if (a === "send") {
          if (l.status !== "requested") return fail(409, "This request was already handled.");
          const ref = clean(body.ref, 12).toUpperCase();
          if (!/^[A-Z0-9]{8,12}$/.test(ref)) return fail(400, "Enter the M-Pesa code from the money you sent.");
          Object.assign(l, { status: "sent", sentAt: now, dueAt: now + l.term * DAY, mpesaRef: ref });
        } else if (a === "reject") {
          if (l.status !== "requested") return fail(409, "This request was already handled.");
          Object.assign(l, { status: "rejected", rejectedAt: now, rejectReason: clean(body.reason, 200) || "Request declined." });
        } else if (a === "confirm" || a === "decline-payment") {
          const r = (l.repayments || [])[Number(body.index)];
          if (!r || r.confirmed || r.rejected) return fail(400, "Payment not found.");
          if (a === "confirm") {
            r.confirmed = true; r.confirmedAt = now;
            const paid = l.repayments.filter((x) => x.confirmed).reduce((s2, x) => s2 + x.amount, 0);
            if (paid >= l.total) { l.repaidAt = now; l.late = now > l.dueAt + DAY; }
          } else r.rejected = true;
        } else return fail(400, "Unknown action.");
        await s.setJSON(key, l);
        return json({ ok: true });
      }
      if (path === "/admin/settings" && method === "POST") {
        const n = (v, lo, hi) => { const x = Number(v); return x >= lo && x <= hi ? x : null; };
        const fees = { 7: n(body.fees?.[7], 0, 50), 14: n(body.fees?.[14], 0, 50), 30: n(body.fees?.[30], 0, 50) };
        const terms = { 7: !!body.terms?.[7], 14: !!body.terms?.[14], 30: !!body.terms?.[30] };
        const limits = (body.limits || []).map((x) => n(x, 50, 100000));
        const min = n(body.min, 50, 100000);
        if (Object.values(fees).includes(null) || limits.length !== 4 || limits.includes(null) || min === null) return fail(400, "Check the numbers.");
        if (!Object.values(terms).some(Boolean)) return fail(400, "Offer at least one repayment period.");
        if (limits.some((x, i) => i && x < limits[i - 1]) || min > limits[0]) return fail(400, "Limits must rise by level, and the minimum can't exceed Level 1.");
        await s.setJSON("settings", { fees, terms, limits, min, repayTo: clean(body.repayTo, 120), slaMinutes: n(body.slaMinutes, 5, 1440) || 30 });
        return json({ ok: true });
      }
      return fail(404, "Not found.");
    }

    return fail(404, "Not found.");
  } catch (e) {
    console.error(e);
    return fail(500, "Something went wrong. Please try again.");
  }
};

export const config = { path: "/api/*" };
