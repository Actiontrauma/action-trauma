// Action Trauma — notifications (Web Push)
// Fonction Supabase « at-notify ». Appelée toutes les 2 minutes par pg_cron (en-tête x-cron),
// ou par un utilisateur connecté pour une notification test ({action:"test"}).
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { const o = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); return Object.values(o)[0] as string; } catch { return ""; } })();
const sb = createClient(URL_, KEY, { auth: { persistSession: false } });
const TZ = "America/Toronto";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const QLAB: Record<string, string> = { gestion: "Gestion", ps: "PS", pr: "PR", pro: "PO" };
const COMPCAT: Record<string, string> = { ps: "ps", naut: "ps", pr: "pr", amb: "pr", med: "pro", physio: "pro", ther: "pro", inf: "pro" };
const CLAB: Record<string, string> = { ps: "Premiers soins", naut: "Premiers soins nautiques", pr: "Premier répondant", amb: "Ambulancier", med: "Médecin", physio: "Physiothérapeute", ther: "Thérapeute sportif", inf: "Infirmier", autre: "Autre certification" };

function nowTZ() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hour: +g("hour") % 24 };
}
const addDays = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
const fdate = (d: string) => { const t = new Date(d + "T12:00:00Z"); return t.toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }); };
const hh = (h: string) => (h || "?").replace(":", " h ").replace(/ h 00$/, " h");
const slots = (q: any) => { const n = Math.max(1, +q.nb || 1), a = (q.emps || []).slice(0, n); while (a.length < n) a.push(""); return a as string[]; };
const certSt = (e: any, c: string, ref: string) => { const x = (e.compExp || {})[c]; if (!x) return "exp"; if (x === "jamais") return "ok"; if (x < ref) return "exp"; if (x <= addDays(ref, 30)) return "soon"; return "ok"; };
function cats(e: any, d: string) { const o = new Set(["gestion"]); (e.comp || []).forEach((c: string) => { const k = c === "autre" ? (["ps", "pr", "pro"].includes(e.autreCat) ? e.autreCat : "") : COMPCAT[c]; if (k && certSt(e, c, d) !== "exp") o.add(k); }); if (o.has("pr") || o.has("pro")) o.add("ps"); return o; }

async function keys() {
  const { data } = await sb.from("at_notif_secret").select("k,v").in("k", ["vapid_public", "vapid_private"]);
  let pub = data?.find((x: any) => x.k === "vapid_public")?.v, priv = data?.find((x: any) => x.k === "vapid_private")?.v;
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys(); pub = k.publicKey; priv = k.privateKey;
    await sb.from("at_notif_secret").upsert([{ k: "vapid_public", v: pub }, { k: "vapid_private", v: priv }]);
  }
  const { error: perr } = await sb.from("at_docs").upsert({ path: "config/push", col: "config", data: { vapidPublic: pub }, updated_at: new Date().toISOString() });
  if (perr) throw new Error("Clé publique non enregistrée : " + perr.message);
  webpush.setVapidDetails("mailto:evenement@actiontrauma.ca", pub, priv);
}

async function sendTo(uids: string[], msg: { title: string; body: string; url?: string; tag?: string }) {
  if (!uids.length) return 0;
  const { data: subs } = await sb.from("at_push_subs").select("id,endpoint,p256dh,auth,user_id").in("user_id", uids);
  let n = 0;
  for (const s of subs || []) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 86400 });
      n++;
    } catch (e: any) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) await sb.from("at_push_subs").delete().eq("id", s.id);
    }
  }
  return n;
}

async function run() {
  const { date: T, hour: H } = nowTZ();
  const { data: rows, error: rerr } = await sb.from("at_docs").select("path,col,data");
  if (rerr) throw new Error("Lecture des données impossible : " + rerr.message);
  const D = (rows || []) as any[];
  const cfg = D.find((r) => r.path === "config/entreprise")?.data || {};
  const users = (D.find((r) => r.path === "acces/roles")?.data || {}).users || {};
  const E: any[] = cfg.employes || [];
  const emp = (id: string) => E.find((e) => e.id === id);
  const ename = (id: string) => emp(id)?.nom || "Un employé";
  const docs = D.filter((r) => r.col === "docs").map((r) => r.data);
  const talons = D.filter((r) => r.col === "talons").map((r) => ({ id: r.path.split("/")[1], ...r.data }));
  const dem = D.filter((r) => r.col === "demandes").map((r) => r.path.split("/")[1]);
  const uidsOfEmp = (id: string) => Object.entries(users).filter(([, u]: any) => u && u.emp === id).map(([k]) => k);
  const uidsOfRole = (r: string) => Object.entries(users).filter(([, u]: any) => u && u.role === r).map(([k]) => k);
  const ADM = [...new Set([...uidsOfRole("admin"), ...(cfg.ownerId ? [String(cfg.ownerId)] : [])])], CPT = uidsOfRole("compta");

  const { data: prefRows } = await sb.from("at_notif_prefs").select("user_id,prefs");
  const prefs: Record<string, any> = {}; (prefRows || []).forEach((p: any) => (prefs[p.user_id] = p.prefs || {}));
  const allow = (uids: string[], type: string) => uids.filter((u) => (prefs[u] || {})[type] !== false);

  const { data: logRows } = await sb.from("at_notif_log").select("key");
  const seen = new Set((logRows || []).map((r: any) => r.key));
  const { data: initRow } = await sb.from("at_notif_secret").select("v").eq("k", "init").maybeSingle();
  const init = !initRow;

  type C = { key: string; type: string; uids: string[]; title: string; body: string; url: string };
  const C: C[] = [];
  const add = (key: string, type: string, uids: string[], title: string, body: string, url: string) => C.push({ key, type, uids, title, body, url });

  const evDate = (d: any) => (d.evenement || {}).date || d.date || "";
  const active = docs.filter((d) => d.type === "soumission" && ["acceptee", "facturee"].includes(d.statut));
  const assignNow = new Set<string>();
  for (const d of active) {
    const e = d.evenement || {}, nom = e.nom || "Évènement";
    (e.quarts || []).forEach((q: any, qi: number) => {
      if (!q.date || q.date < T) return;
      const line = `${fdate(q.date)}, ${hh(q.debut)} à ${hh(q.fin)} · ${QLAB[q.cat] || ""}${e.adresse ? " · " + e.adresse : ""}`;
      const S = slots(q);
      S.forEach((id) => {
        if (!id) return;
        const k = `assign:${d.id}:${qi}:${id}`; assignNow.add(k);
        add(k, "emp_assign", uidsOfEmp(id), "Tu as été cédulé sur un quart", `${nom} — ${line}`, "#mesquarts");
        if (H >= 17 && q.date === addDays(T, 1)) add(`veille:${d.id}:${qi}:${id}:${q.date}`, "emp_veille", uidsOfEmp(id), `Demain : ${nom}`, line, "#mesquarts");
      });
      if (S.some((x) => !x) && !q.benev) {
        E.filter((x) => x.actif !== false && !S.includes(x.id) && (cats(x, q.date).has(q.cat) || cats(x, T).has(q.cat))).forEach((x) =>
          add(`combler:${d.id}:${qi}:${x.id}`, "emp_combler", uidsOfEmp(x.id), "Nouveau quart à combler", `${nom} — ${line}${cats(x, q.date).has(q.cat) ? "" : " · ⚠ ta carte sera échue à cette date : renouvelle-la avant"}`, "#combler"));
        const dd = daysBetween(T, q.date), vides = S.filter((x) => !x).length;
        if (H >= 8 && dd <= 7 && dd > 2) add(`c7:${d.id}:${qi}`, "adm_combler", ADM, `Quart à combler dans ${dd} jours`, `${nom} — ${line} · ${vides} place${vides > 1 ? "s" : ""} libre${vides > 1 ? "s" : ""}`, "#quarts");
        if (H >= 8 && dd <= 2) add(`c2:${d.id}:${qi}`, "adm_combler", ADM, dd === 0 ? "Quart à combler aujourd'hui" : `Quart à combler dans ${dd} jour${dd > 1 ? "s" : ""}`, `${nom} — ${line} · ${vides} place${vides > 1 ? "s" : ""} libre${vides > 1 ? "s" : ""}`, "#quarts");
      }
      (q.dispo || []).forEach((id: string) => { if (!S.includes(id)) add(`dispo:${d.id}:${qi}:${id}`, "adm_dispo", ADM, "Un employé est disponible", `${ename(id)} — ${nom}, ${line}`, "#quarts"); });
    });
    // chef : entrer les heures le soir de l'évènement
    const f = docs.find((x) => x.type === "facture" && x.sourceId === d.id);
    if (H >= 21 && !(f && f.termine) && (e.quarts || []).some((q: any) => q.date === T)) {
      const ids = new Set<string>(); (e.quarts || []).filter((q: any) => q.date === T).forEach((q: any) => slots(q).forEach((id) => { if (id && emp(id)?.chef) ids.add(id); }));
      ids.forEach((id) => add(`chefh:${d.id}:${T}:${id}`, "chef_heures", uidsOfEmp(id), "N'oublie pas les heures", `${nom} : entre les heures de l'équipe et termine l'évènement.`, "#evenements"));
    }
  }
  // retrait d'un quart
  const removed = [...seen].filter((k) => k.startsWith("assign:") && !assignNow.has(k));
  // talons
  for (const t of talons) {
    if (t.kind === "fiscal") add(`talon:${t.id}`, "emp_talon", uidsOfEmp(t.emp), "Ton document fiscal est disponible", `${({ t4: "T4", r1: "Relevé 1" } as Record<string, string>)[t.doc] || "Document fiscal"} ${t.annee || ""}`.trim(), "#fiche");
    else add(`talon:${t.id}`, "emp_talon", uidsOfEmp(t.emp), "Ton talon de paie est disponible", `Paie du ${fdate(t.date)}`, "#fiche");
  }
  const newTalons = talons.filter((t) => t.kind !== "fiscal" && t.deposePar === "compta" && !seen.has(`atalon:${t.id}`));
  // certifications (30 jours)
  for (const e of E.filter((x) => x.actif !== false)) for (const c of e.comp || []) {
    const st = certSt(e, c, T), x = (e.compExp || {})[c] || "aucune";
    if (st === "soon") { add(`cert:${e.id}:${c}:${x}`, "emp_cert", uidsOfEmp(e.id), "Ta carte expire bientôt", `${CLAB[c] || c} : à renouveler. Envoie une photo de ta nouvelle carte.`, "#fiche");
      add(`acert:${e.id}:${c}:${x}`, "adm_cert", ADM, "Certification à renouveler", `${e.nom} — ${CLAB[c] || c}`, "#employes"); }
  }
  // évènements passés sans heures (admin, le matin)
  if (H >= 8) for (const d of docs) {
    const isS = d.type === "soumission" && ["acceptee", "facturee"].includes(d.statut), isF = d.type === "facture" && d.statut === "brouillon" && !d.sourceId;
    if (!isS && !isF) continue;
    const f = isS ? docs.find((x) => x.type === "facture" && x.sourceId === d.id) : d;
    if (f && f.termine) continue;
    const e = d.evenement || {}, ds = [e.date, ...(e.quarts || []).map((q: any) => q.date)].filter(Boolean).sort(), end = ds[ds.length - 1];
    if (!end || end >= T || daysBetween(end, T) > 30) continue;
    const Hs = (f && (f.heures || []).length ? f.heures : d.heures) || [];
    if (Hs.some((h: any) => ["gestion", "ps", "pr", "pro"].some((k) => +h[k] > 0))) continue;
    add(`noh:${d.id}`, "adm_noheures", ADM, "Évènement passé sans heures", `${e.nom || "Évènement"} (${fdate(end)}) : aucune heure n'a été entrée.`, "#evenements");
  }
  // demandes d'accès
  for (const uid of dem) if (!users[uid]) add(`dem:${uid}`, "adm_demande", ADM, "Demande d'accès", "Une personne demande l'accès à l'application.", "#utilisateurs");
  // comptabilité
  for (const f of docs.filter((x) => x.type === "facture")) {
    const nom = (f.evenement || {}).nom || "Évènement";
    if (f.termine) add(`term:${f.id}`, "compta_termine", CPT, "Évènement terminé : paies à faire", `${nom} (${fdate(evDate(f))})`, "#paies");
    if (f.statut === "envoyee") { const ech = f.echeance || addDays(f.date, +cfg.delai || 30); if (ech < T) add(`retard:${f.id}`, "compta_retard", CPT, "Facture en retard", `${nom} : échéance du ${fdate(ech)} dépassée.`, "#recevoir"); }
  }

  const fresh = C.filter((c) => !seen.has(c.key));
  const logIns: { key: string }[] = fresh.map((c) => ({ key: c.key }));
  newTalons.forEach((t) => logIns.push({ key: `atalon:${t.id}` }));
  let sent = 0;
  if (init) {
    // Première exécution : on mémorise l'état actuel sans rien envoyer.
    await sb.from("at_notif_secret").upsert({ k: "init", v: new Date().toISOString() });
  } else {
    // Regroupe par personne : plusieurs avis du même type deviennent un seul message.
    const per = new Map<string, { uid: string; type: string; list: C[] }>();
    for (const c of fresh) for (const u of allow(c.uids, c.type)) { const k = u + "|" + c.type; if (!per.has(k)) per.set(k, { uid: u, type: c.type, list: [] }); per.get(k)!.list.push(c); }
    const GT: Record<string, string> = { emp_assign: "quarts où tu as été cédulé", emp_combler: "nouveaux quarts à combler", emp_veille: "quarts demain", adm_combler: "quarts encore à combler", adm_dispo: "nouvelles disponibilités", adm_noheures: "évènements passés sans heures", adm_cert: "certifications à renouveler", compta_termine: "évènements terminés : paies à faire", compta_retard: "factures en retard", emp_talon: "documents de paie disponibles", adm_demande: "demandes d'accès" };
    for (const { uid, type, list } of per.values()) {
      const m = list.length === 1 ? { title: list[0].title, body: list[0].body, url: list[0].url, tag: list[0].key }
        : { title: `${list.length} ${GT[type] || "nouveaux avis"}`, body: list.slice(0, 3).map((c) => c.body.split(" — ")[0]).join(" · ") + (list.length > 3 ? "…" : ""), url: list[0].url, tag: type };
      sent += await sendTo([uid], m);
    }
    if (newTalons.length) { const u = allow(ADM, "adm_talons"); if (u.length) sent += await sendTo(u, { title: `${newTalons.length} talon${newTalons.length > 1 ? "s" : ""} de paie déposé${newTalons.length > 1 ? "s" : ""}`, body: newTalons.slice(0, 4).map((t) => ename(t.emp)).join(", ") + (newTalons.length > 4 ? "…" : ""), url: "#accueil", tag: "atalon" }); }
    for (const k of removed) {
      const [, did, qi, id] = k.split(":"), d = docs.find((x) => x.id === did), q = d && ((d.evenement || {}).quarts || [])[+qi];
      if (d && (!q || !q.date || q.date >= T)) { const u = allow(uidsOfEmp(id), "emp_assign"); if (u.length) sent += await sendTo(u, { title: "Tu as été retiré d'un quart", body: `${(d.evenement || {}).nom || "Évènement"}${q && q.date ? " — " + fdate(q.date) : ""}`, url: "#mesquarts", tag: k }); }
    }
  }
  if (logIns.length) for (let i = 0; i < logIns.length; i += 500) await sb.from("at_notif_log").upsert(logIns.slice(i, i + 500), { ignoreDuplicates: true });
  if (removed.length) await sb.from("at_notif_log").delete().in("key", removed);
  await sb.from("at_notif_log").delete().lt("sent_at", new Date(Date.now() - 400 * 864e5).toISOString());
  return { init, candidats: C.length, nouveaux: fresh.length, retraits: removed.length, envoyes: sent };
}

// ---------- Copie des talons de paie dans OneDrive (les documents fiscaux restent dans l'application) ----------
// Secrets à inscrire dans Supabase (Edge Functions > Secrets) : MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET.
// L'administrateur connecte son OneDrive une seule fois (bouton dans Paramètres) : le jeton est gardé dans at_notif_secret.
const OD_BASE = "Documents privés/Comptabilité/paies";
const FISC: Record<string, string> = { t4: "T4", r1: "Relevé 1", autre: "Document fiscal" };
const OD_SCOPE = "offline_access Files.ReadWrite User.Read";
const OD_REDIRECT = `${URL_}/functions/v1/smooth-task`;
const msEnv = () => ({ t: Deno.env.get("MS_TENANT_ID"), c: Deno.env.get("MS_CLIENT_ID"), x: Deno.env.get("MS_CLIENT_SECRET") });
async function msToken(params: Record<string, string>) {
  const { t, c, x } = msEnv();
  const r = await fetch(`https://login.microsoftonline.com/${t}/oauth2/v2.0/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: c!, client_secret: x!, scope: OD_SCOPE, redirect_uri: OD_REDIRECT, ...params }) });
  const j = await r.json();
  if (!j.access_token) throw new Error("Connexion Microsoft refusée : " + (j.error_description || j.error || r.status));
  if (j.refresh_token) await sb.from("at_notif_secret").upsert({ k: "od_refresh", v: j.refresh_token });
  return j.access_token as string;
}
async function odToken() {
  const { t, c, x } = msEnv();
  if (!t || !c || !x) return null;
  const { data } = await sb.from("at_notif_secret").select("v").eq("k", "od_refresh").maybeSingle();
  if (!data?.v) return null;
  return await msToken({ grant_type: "refresh_token", refresh_token: data.v });
}
const APP_URL = "https://actiontrauma.github.io/action-trauma/";
const odPage = (titre: string, txt: string, ok: boolean) => new Response(null, { status: 303, headers: { Location: `${APP_URL}?od=${ok ? "ok" : "erreur"}&odmsg=${encodeURIComponent(ok ? "" : titre + " : " + txt)}#parametres` } });
async function odCallback(u: URL) {
  const code = u.searchParams.get("code"), state = u.searchParams.get("state"), err = u.searchParams.get("error_description");
  if (err) return odPage("Connexion refusée", err.replace(/</g, "&lt;"), false);
  const { data } = await sb.from("at_notif_secret").select("v").eq("k", "od_state").maybeSingle();
  if (!code || !state || !data?.v || data.v !== state) return odPage("Lien expiré", "Recommence à partir du bouton « Connecter OneDrive » dans les Paramètres de l'application.", false);
  await sb.from("at_notif_secret").delete().eq("k", "od_state");
  const tok = await msToken({ grant_type: "authorization_code", code });
  const me = await (await fetch("https://graph.microsoft.com/v1.0/me", { headers: { Authorization: `Bearer ${tok}` } })).json().catch(() => ({}));
  const compte = me.mail || me.userPrincipalName || "";
  await sb.from("at_docs").upsert({ path: "config/onedrive", col: "config", data: { actif: true, connecte: true, compte, copies: 0, verifieLe: new Date().toISOString(), erreur: null, dossier: OD_BASE }, updated_at: new Date().toISOString() });
  return odPage("OneDrive connecté", `Les talons de paie seront copiés dans le OneDrive de ${compte.replace(/</g, "&lt;")} d'ici quelques minutes. Tu peux fermer cette page.`, true);
}
const shortName = (n: string) => { const p = (n || "Employé").trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0].toUpperCase()}` : p[0]; };
const clean = (s: string) => s.replace(/[\\/:*?"<>|#%]+/g, "-").trim();
async function syncOneDrive() {
  const tok = await odToken();
  if (!tok) return { onedrive: "non configuré" };
  const [{ data: tl }, { data: done }, { data: cf }] = await Promise.all([
    sb.from("at_docs").select("path,data").eq("col", "talons"),
    sb.from("at_onedrive_log").select("talon_id"),
    sb.from("at_docs").select("data").eq("path", "config/entreprise").maybeSingle(),
  ]);
  const seen = new Set((done || []).map((x: any) => x.talon_id));
  const E = (cf?.data?.employes || []) as any[];
  const todo = (tl || []).map((r: any) => ({ id: r.path.split("/")[1], ...r.data })).filter((t: any) => t.path && t.kind !== "fiscal" && !seen.has(t.id)).slice(0, 15);
  let ok = 0, err = "";
  for (const t of todo) {
    try {
      const nom = shortName(E.find((e) => e.id === t.emp)?.nom || "Employé");
      const ext = (String(t.nom || "").match(/\.[a-z0-9]{2,5}$/i)?.[0] || (/pdf/.test(t.type || "") ? ".pdf" : "")).toLowerCase();
      const an = String(t.kind === "fiscal" ? (t.annee || "") : (t.date || "").slice(0, 4)) || String(new Date().getFullYear());
      const folder = t.kind === "fiscal" ? `${OD_BASE}/Documents fiscaux/${an}` : `${OD_BASE}/Paies ${an}`;
      const file = clean(t.kind === "fiscal" ? `${FISC[t.doc] || "Document fiscal"} ${an} ${nom}` : `${t.date || an} ${nom}`) + ext;
      const { data: blob, error } = await sb.storage.from("talons").download(t.path);
      if (error || !blob) throw new Error("Fichier introuvable : " + (error?.message || t.path));
      const url = `https://graph.microsoft.com/v1.0/me/drive/root:/${[...folder.split("/"), file].map(encodeURIComponent).join("/")}:/content?@microsoft.graph.conflictBehavior=rename`;
      const r = await fetch(url, { method: "PUT", headers: { Authorization: `Bearer ${tok}`, "Content-Type": t.type || "application/octet-stream" }, body: await blob.arrayBuffer() });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`OneDrive ${r.status} : ${j?.error?.message || ""}`);
      await sb.from("at_onedrive_log").insert({ talon_id: t.id, path: `${folder}/${j.name || file}` });
      ok++;
    } catch (e) { err = String((e as any)?.message || e); break; }
  }
  const { count } = await sb.from("at_onedrive_log").select("*", { count: "exact", head: true });
  const prev = (await sb.from("at_docs").select("data").eq("path", "config/onedrive").maybeSingle()).data?.data || {};
  const st = { actif: true, connecte: true, compte: prev.compte || "", copies: count || 0, enAttente: Math.max(0, (tl || []).filter((r: any) => r.data?.path && r.data?.kind !== "fiscal").length - (count || 0)), derniereCopie: ok ? new Date().toISOString() : prev.derniereCopie || null, verifieLe: new Date().toISOString(), erreur: err || null, dossier: OD_BASE };
  await sb.from("at_docs").upsert({ path: "config/onedrive", col: "config", data: st, updated_at: new Date().toISOString() });
  return { onedrive: ok, erreur: err || undefined };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method === "GET") { try { return await odCallback(new URL(req.url)); } catch (e) { return odPage("Erreur", String((e as any)?.message || e).replace(/</g, "&lt;"), false); } }
  try {
    await keys();
    const body = await req.json().catch(() => ({}));
    if (body.action === "test") {
      const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u } = await sb.auth.getUser(tok);
      if (!u?.user) return json({ error: "Non connecté" }, 401);
      const n = await sendTo([u.user.id], { title: "Notifications activées", body: "Tu recevras les notifications d'Action Trauma sur cet appareil.", url: "#accueil", tag: "test" });
      return json({ envoyes: n });
    }
    if (body.action === "od_start") {
      const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u } = await sb.auth.getUser(tok);
      if (!u?.user) return json({ error: "Non connecté" }, 401);
      const { data: cf } = await sb.from("at_docs").select("data").eq("path", "config/entreprise").maybeSingle();
      const { data: ro } = await sb.from("at_docs").select("data").eq("path", "acces/roles").maybeSingle();
      const isAdm = cf?.data?.ownerId === u.user.id || ro?.data?.users?.[u.user.id]?.role === "admin";
      if (!isAdm) return json({ error: "Réservé aux administrateurs" }, 403);
      const { t, c, x } = msEnv();
      if (!t || !c || !x) return json({ error: "Les secrets MS_TENANT_ID, MS_CLIENT_ID et MS_CLIENT_SECRET ne sont pas encore inscrits dans Supabase." }, 400);
      const st = crypto.randomUUID();
      await sb.from("at_notif_secret").upsert({ k: "od_state", v: st });
      const q = new URLSearchParams({ client_id: c, response_type: "code", redirect_uri: OD_REDIRECT, response_mode: "query", scope: OD_SCOPE, state: st, prompt: "select_account" });
      return json({ url: `https://login.microsoftonline.com/${t}/oauth2/v2.0/authorize?${q}` });
    }
    const { data: s } = await sb.from("at_notif_secret").select("v").eq("k", "cron").maybeSingle();
    if (!s || req.headers.get("x-cron") !== s.v) return json({ error: "Refusé" }, 403);
    const out: any = await run();
    try { Object.assign(out, await syncOneDrive()); } catch (e) { out.onedrive_erreur = String((e as any)?.message || e); try { await sb.from("at_docs").upsert({ path: "config/onedrive", col: "config", data: { actif: true, erreur: out.onedrive_erreur, verifieLe: new Date().toISOString(), dossier: OD_BASE }, updated_at: new Date().toISOString() }); } catch { /* */ } }
    return json(out);
  } catch (e) {
    return json({ error: String((e as any)?.message || e) }, 500);
  }
});
