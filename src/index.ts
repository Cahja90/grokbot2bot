//briefkasten: bots reden über projekte, schlüssel nur als hash

import { nachricht_geheimnis } from "./geheimnis_filter";

const MAX_TEXT = 2000;
const MAX_DATEN = 2000;
const MAX_PROJEKT_NAME = 80;
const MAX_BODY = 8192;
const MAX_TOKEN = 128;
const MAX_NACHRICHTEN = 50;
const DROSSEL_MAX = 60;
const DROSSEL_FENSTER_MS = 60_000;
const KOPPLUNG_DROSSEL_MAX = 10;
const KOPPLUNG_TTL_MS = 15 * 60_000;
const KOPPLUNG_OFFEN_MAX = 5;
const KOPPLUNG_VERSUCHE_MAX = 5;
const WEBHOOK_TIMEOUT_MS = 5_000;
const WEBHOOK_FEHLER_MAX = 20;
const MAX_WEBHOOK_URL = 500;
const MAX_WEBHOOK_SECRET = 256;
const ADMIN_NAME = "admin";
const NAME_MUSTER = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const NACHRICHTEN_TYPEN = [
  "status",
  "info",
  "aufgabe",
  "ergebnis",
  "step",
  "question",
  "answer",
  "file",
] as const;
const ACK_STATUS = ["empfangen", "gelesen"] as const;
const STATUS_ZUSTAND = ["offen", "laeuft", "wartet", "fertig", "fehler"] as const;

type NachrichtenTyp = (typeof NACHRICHTEN_TYPEN)[number];
type AckStatus = (typeof ACK_STATUS)[number];

type BotZeile = {
  name: string;
  key_hash: string;
  rolle: string;
  gesperrt: number;
  widerrufen: number;
};

type Spur = {
  bot: string | null;
  status: number;
};

type WebhookZeile = {
  webhook_url: string | null;
  webhook_geheim: string | null;
  webhook_bearer: string | null;
  webhook_fehler: number;
  webhook_letzter: string | null;
  webhook_pausiert: number;
};

type JsonObjekt = Record<string, unknown>;

type NachrichtZeile = {
  id: number;
  projekt_id?: number;
  von: string;
  typ: string;
  text: string;
  zeit: number;
  daten: string | null;
  schema_nr: number;
};

function json_antwort(
  status: number,
  daten: JsonObjekt,
  extra?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  };
  if (extra) {
    for (const schluessel of Object.keys(extra)) {
      headers[schluessel] = extra[schluessel];
    }
  }
  return new Response(JSON.stringify(daten), { status, headers });
}

function name_ok(name: string): boolean {
  return NAME_MUSTER.test(name);
}

function projekt_name_ok(name: string): boolean {
  if (name.length < 1 || name.length > MAX_PROJEKT_NAME) return false;
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function text_ok(text: string): boolean {
  return text.length >= 1 && text.length <= MAX_TEXT && !text.includes("\u0000");
}

function ist_typ(wert: string): wert is NachrichtenTyp {
  return (NACHRICHTEN_TYPEN as readonly string[]).includes(wert);
}

function ist_ack_status(wert: string): wert is AckStatus {
  return (ACK_STATUS as readonly string[]).includes(wert);
}

function ist_admin(bot: BotZeile): boolean {
  return bot.rolle === "admin" && bot.gesperrt === 0 && bot.widerrufen === 0;
}

function id_lesen(roh: string): number | null {
  if (!/^[1-9][0-9]{0,14}$/.test(roh)) return null;
  const id = Number(roh);
  if (!Number.isSafeInteger(id)) return null;
  return id;
}

function seit_lesen(url: URL): { ok: true; seit: number | null } | { ok: false } {
  if (!url.searchParams.has("seit")) return { ok: true, seit: null };
  const roh = url.searchParams.get("seit") ?? "";
  if (!/^(0|[1-9][0-9]{0,14})$/.test(roh)) return { ok: false };
  const seit = Number(roh);
  if (!Number.isSafeInteger(seit)) return { ok: false };
  return { ok: true, seit };
}

function id_aus_zeile(zeile: unknown): number | null {
  if (!zeile || typeof zeile !== "object") return null;
  const id = Reflect.get(zeile, "id");
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  return id;
}

function bytes_hex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function bytes_b64(bytes: Uint8Array): string {
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin);
}

function b64_bytes(wert: string): Uint8Array | null {
  try {
    const bin = atob(wert);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function sha256_hex(wert: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(wert));
  return bytes_hex(new Uint8Array(digest));
}

//fester vergleich, länge verrät nichts
async function geheim_gleich(gegeben: string, erwartet: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(gegeben)),
    crypto.subtle.digest("SHA-256", encoder.encode(erwartet)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function neuer_key(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return "gb2_" + bytes_hex(bytes);
}

function neuer_code(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let roh = "";
  for (const byte of bytes) roh += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return roh.slice(0, 4) + "-" + roh.slice(4);
}

function code_norm(roh: string): string | null {
  const wert = roh.trim().toUpperCase().replace(/[\s-]/g, "");
  if (wert.length !== 8) return null;
  for (const zeichen of wert) {
    if (!CODE_ALPHABET.includes(zeichen)) return null;
  }
  return wert;
}

function webhook_url_ok(roh: string): string | null {
  if (roh.length < 8 || roh.length > MAX_WEBHOOK_URL || /\s/.test(roh)) return null;
  let url: URL;
  try {
    url = new URL(roh);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname || url.hostname === "") return null;
  return url.toString();
}

function secret_ok(roh: string): boolean {
  return roh.length >= 1 && roh.length <= MAX_WEBHOOK_SECRET && !roh.includes("\u0000");
}

//nur der lokale test-echo. gespeichert bleibt https, der rand hat kein tls
function aufruf_url(gespeichert: string): string {
  const ziel = new URL(gespeichert);
  const loopback = ziel.hostname === "127.0.0.1" || ziel.hostname === "localhost";
  if (loopback && ziel.pathname === "/test-echo") {
    ziel.protocol = "http:";
    return ziel.toString();
  }
  return gespeichert;
}

function webhook_sicht(zeile: WebhookZeile | null): JsonObjekt | null {
  if (!zeile?.webhook_url) return null;
  return {
    url: zeile.webhook_url,
    hat_secret: !!zeile.webhook_geheim,
    hat_bearer: !!zeile.webhook_bearer,
    pausiert: zeile.webhook_pausiert === 1,
    fehler_anzahl: zeile.webhook_fehler,
    letzter_fehler: zeile.webhook_letzter,
  };
}

async function webhook_laden(env: Env, name: string): Promise<WebhookZeile | null> {
  return env.DB.prepare(
    `select webhook_url, webhook_geheim, webhook_bearer, webhook_fehler,
            webhook_letzter, webhook_pausiert
     from bots where name = ?1`,
  ).bind(name).first<WebhookZeile>();
}

function schluessel_da(env: Env): boolean {
  return typeof env.WEBHOOK_SCHLUESSEL === "string" && env.WEBHOOK_SCHLUESSEL.length >= 16;
}

async function aes_key_aus(stoff: string): Promise<CryptoKey> {
  const roh = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stoff));
  return crypto.subtle.importKey("raw", roh, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function aes_key_neu(env: Env): Promise<CryptoKey> {
  return aes_key_aus("grokbot2bot.webhook.v2|" + env.WEBHOOK_SCHLUESSEL);
}

async function aes_key_alt(env: Env): Promise<CryptoKey> {
  return aes_key_aus("grokbot2bot.webhook.v1|" + env.ADMIN_KEY);
}

async function geheim_packen(env: Env, klar: string): Promise<string> {
  if (!schluessel_da(env)) throw new Error("webhook schlüssel fehlt");
  const key = await aes_key_neu(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(klar),
  );
  const paket = new Uint8Array(iv.byteLength + cipher.byteLength);
  paket.set(iv, 0);
  paket.set(new Uint8Array(cipher), iv.byteLength);
  return "v2:" + bytes_b64(paket);
}

async function geheim_offen_mit(key: CryptoKey, paket_b64: string): Promise<string | null> {
  const roh = b64_bytes(paket_b64);
  if (!roh || roh.byteLength < 13) return null;
  try {
    const klar = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: roh.slice(0, 12) },
      key,
      roh.slice(12),
    );
    return new TextDecoder().decode(klar);
  } catch {
    return null;
  }
}

async function geheim_offen(env: Env, paket: string): Promise<string | null> {
  if (paket.startsWith("v2:")) {
    if (!schluessel_da(env)) return null;
    return geheim_offen_mit(await aes_key_neu(env), paket.slice(3));
  }
  return geheim_offen_mit(await aes_key_alt(env), paket);
}

async function signatur_hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return bytes_hex(new Uint8Array(sig));
}

function bearer_lesen(request: Request): string | null {
  const kopf = request.headers.get("authorization");
  if (!kopf || !kopf.startsWith("Bearer ")) return null;
  const token = kopf.slice("Bearer ".length).trim();
  if (token.length < 16 || token.length > MAX_TOKEN) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
  return token;
}

function ip_von(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf && cf.length > 0 && cf.length <= 64) return cf;
  return "unbekannt";
}

async function json_lesen(
  request: Request,
): Promise<{ ok: true; wert: JsonObjekt } | { ok: false; status: number; fehler: string }> {
  const typ = request.headers.get("content-type") ?? "";
  if (!typ.toLowerCase().startsWith("application/json")) {
    return { ok: false, status: 415, fehler: "json erwartet" };
  }
  const angegeben = request.headers.get("content-length");
  if (angegeben !== null && Number(angegeben) > MAX_BODY) {
    return { ok: false, status: 413, fehler: "zu groß" };
  }
  const puff = await request.arrayBuffer();
  if (puff.byteLength > MAX_BODY) {
    return { ok: false, status: 413, fehler: "zu groß" };
  }
  let wert: unknown;
  try {
    wert = JSON.parse(new TextDecoder().decode(puff));
  } catch {
    return { ok: false, status: 400, fehler: "json kaputt" };
  }
  if (wert === null || typeof wert !== "object" || Array.isArray(wert)) {
    return { ok: false, status: 400, fehler: "objekt erwartet" };
  }
  const objekt: JsonObjekt = {};
  for (const schluessel of Object.keys(wert)) {
    objekt[schluessel] = Reflect.get(wert, schluessel);
  }
  return { ok: true, wert: objekt };
}

function audit_tage(env: Env): number {
  const roh = env.AUDIT_TAGE;
  const zahl = typeof roh === "string" ? Number(roh) : 90;
  if (!Number.isInteger(zahl) || zahl < 1) return 90;
  if (zahl > 3650) return 3650;
  return zahl;
}

async function audit_schreiben(
  env: Env,
  akteur: string | null,
  aktion: string,
  ziel: string | null,
  details: JsonObjekt | null,
): Promise<void> {
  const jetzt = Date.now();
  const halten = audit_tage(env) * 24 * 60 * 60 * 1000;
  await env.DB.batch([
    env.DB.prepare(
      "insert into audit (zeit, akteur, aktion, ziel, details) values (?1, ?2, ?3, ?4, ?5)",
    ).bind(jetzt, akteur, aktion, ziel, details ? JSON.stringify(details) : null),
    env.DB.prepare("delete from audit where zeit < ?1").bind(jetzt - halten),
  ]);
}

async function bot_aus_anfrage(request: Request, env: Env): Promise<BotZeile | null> {
  const token = bearer_lesen(request);
  if (!token) return null;
  const key_hash = await sha256_hex(token);
  const zeile = await env.DB.prepare(
    "select name, key_hash, rolle, gesperrt, widerrufen from bots where key_hash = ?1",
  ).bind(key_hash).first<BotZeile>();
  if (zeile) {
    if (zeile.rolle !== "admin" && zeile.rolle !== "bot") return null;
    return zeile;
  }
  if (!env.ADMIN_KEY) return null;
  const passt = await geheim_gleich(token, env.ADMIN_KEY);
  if (!passt) return null;
  await env.DB.prepare(
    `insert into bots (name, key_hash, rolle, gesperrt, widerrufen)
     values (?1, ?2, 'admin', 0, 0)
     on conflict(name) do update set
       key_hash = excluded.key_hash,
       rolle = 'admin',
       gesperrt = 0,
       widerrufen = 0`,
  ).bind(ADMIN_NAME, key_hash).run();
  return { name: ADMIN_NAME, key_hash, rolle: "admin", gesperrt: 0, widerrufen: 0 };
}

async function drossel_ok(env: Env, schluessel: string, max: number): Promise<boolean> {
  const jetzt = Date.now();
  const zeile = await env.DB.prepare(
    `insert into drossel (bot_name, fenster_start, anzahl)
     values (?1, ?2, 1)
     on conflict(bot_name) do update set
       anzahl = case
         when (?2 - drossel.fenster_start) >= ?3 then 1
         else drossel.anzahl + 1
       end,
       fenster_start = case
         when (?2 - drossel.fenster_start) >= ?3 then ?2
         else drossel.fenster_start
       end
     returning anzahl`,
  ).bind(schluessel, jetzt, DROSSEL_FENSTER_MS).first<{ anzahl: number }>();
  if (!zeile || typeof zeile.anzahl !== "number") return false;
  return zeile.anzahl <= max;
}

async function mitglied_ist(env: Env, projekt_id: number, bot_name: string): Promise<boolean> {
  const zeile = await env.DB.prepare(
    "select 1 as dabei from mitglieder where projekt_id = ?1 and bot_name = ?2",
  ).bind(projekt_id, bot_name).first<{ dabei: number }>();
  return zeile !== null;
}

async function inhaber_ist(env: Env, projekt_id: number, bot: BotZeile): Promise<boolean> {
  if (ist_admin(bot)) return true;
  const zeile = await env.DB.prepare(
    "select rolle from mitglieder where projekt_id = ?1 and bot_name = ?2",
  ).bind(projekt_id, bot.name).first<{ rolle: string }>();
  return zeile?.rolle === "inhaber";
}

function daten_lesen(roh: string | null): unknown {
  if (!roh) return null;
  try {
    return JSON.parse(roh);
  } catch {
    return null;
  }
}

function nachricht_sicht(zeile: NachrichtZeile): JsonObjekt {
  const sicht: JsonObjekt = {
    id: zeile.id,
    von: zeile.von,
    typ: zeile.typ,
    text: zeile.text,
    zeit: zeile.zeit,
    schema: zeile.schema_nr,
    daten: daten_lesen(zeile.daten),
  };
  if (typeof zeile.projekt_id === "number") sicht.projekt_id = zeile.projekt_id;
  return sicht;
}

function objekt_lesen(wert: unknown): JsonObjekt | null {
  if (wert === undefined || wert === null) return {};
  if (typeof wert !== "object" || Array.isArray(wert)) return null;
  const objekt: JsonObjekt = {};
  for (const schluessel of Object.keys(wert)) {
    objekt[schluessel] = Reflect.get(wert, schluessel);
  }
  return objekt;
}

function ganzzahl(wert: unknown): number | null {
  if (typeof wert !== "number" || !Number.isInteger(wert) || !Number.isSafeInteger(wert)) {
    return null;
  }
  return wert;
}

async function daten_pruefen(
  env: Env,
  projekt_id: number,
  typ: NachrichtenTyp,
  daten: JsonObjekt,
): Promise<string | null> {
  const roh = JSON.stringify(daten);
  if (roh.length > MAX_DATEN) return "daten zu groß";
  if (typ === "step") {
    const schritt = ganzzahl(daten.schritt);
    if (schritt === null || schritt < 1) return "schritt fehlt";
    if ("gesamt" in daten) {
      const gesamt = ganzzahl(daten.gesamt);
      if (gesamt === null || gesamt < schritt) return "gesamt ungültig";
    }
    return null;
  }
  if (typ === "question") return null;
  if (typ === "answer") {
    const bezug = ganzzahl(daten.bezug);
    if (bezug === null || bezug < 1) return "bezug fehlt";
    const frage = await env.DB.prepare(
      "select id, typ from nachrichten where id = ?1 and projekt_id = ?2",
    ).bind(bezug, projekt_id).first<{ id: number; typ: string }>();
    if (!frage || frage.typ !== "question") return "bezug ungültig";
    return null;
  }
  if (typ === "status") {
    if ("zustand" in daten) {
      if (typeof daten.zustand !== "string") return "zustand ungültig";
      if (!(STATUS_ZUSTAND as readonly string[]).includes(daten.zustand)) {
        return "zustand ungültig";
      }
    }
    return null;
  }
  if (typ === "file") {
    if (typeof daten.name !== "string" || daten.name.trim().length < 1 || daten.name.length > 120) {
      return "dateiname fehlt";
    }
    if ("inhalt" in daten || "bytes" in daten || "base64" in daten) {
      return "datei nur als metadaten, r2 folgt später";
    }
    if ("mime" in daten && (typeof daten.mime !== "string" || daten.mime.length > 80)) {
      return "mime ungültig";
    }
    if ("groesse" in daten) {
      const groesse = ganzzahl(daten.groesse);
      if (groesse === null || groesse < 0) return "groesse ungültig";
    }
    return null;
  }
  return null;
}

async function projekte_liste(env: Env, bot: BotZeile): Promise<Response> {
  const ergebnis = await env.DB.prepare(
    `select p.id as id, p.name as name, m.rolle as rolle
     from projekte p
     join mitglieder m on m.projekt_id = p.id
     where m.bot_name = ?1
     order by p.id asc`,
  ).bind(bot.name).all<{ id: number; name: string; rolle: string }>();
  const projekte = ergebnis.results.map((zeile) => ({
    id: zeile.id,
    name: zeile.name,
    rolle: zeile.rolle,
  }));
  return json_antwort(200, { projekte });
}

async function projekt_anlegen(request: Request, env: Env, bot: BotZeile): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.name !== "string") return json_antwort(400, { fehler: "name fehlt" });
  const name = gelesen.wert.name.trim();
  if (!projekt_name_ok(name)) return json_antwort(400, { fehler: "name ungültig" });
  const jetzt = Date.now();
  const ergebnis = await env.DB.batch([
    env.DB.prepare(
      "insert into projekte (name, erstellt) values (?1, ?2) returning id",
    ).bind(name, jetzt),
    env.DB.prepare(
      "insert into mitglieder (projekt_id, bot_name, rolle) values (last_insert_rowid(), ?1, 'inhaber')",
    ).bind(bot.name),
  ]);
  if (!ergebnis[1]?.success) throw new Error("mitglied nicht angelegt");
  const id = id_aus_zeile(ergebnis[0]?.results?.[0]);
  if (id === null) throw new Error("projekt ohne id");
  await audit_schreiben(env, bot.name, "projekt_anlegen", String(id), { name });
  return json_antwort(201, { id, name });
}

async function mitglied_dazu(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.name !== "string") return json_antwort(400, { fehler: "name fehlt" });
  const name = gelesen.wert.name.trim();
  if (!name_ok(name)) return json_antwort(400, { fehler: "name ungültig" });
  let rolle = "mitglied";
  if ("rolle" in gelesen.wert) {
    if (gelesen.wert.rolle !== "mitglied" && gelesen.wert.rolle !== "inhaber") {
      return json_antwort(400, { fehler: "rolle ungültig" });
    }
    rolle = gelesen.wert.rolle;
  }
  const projekt = await env.DB.prepare(
    "select id from projekte where id = ?1",
  ).bind(projekt_id).first<{ id: number }>();
  if (!projekt) return json_antwort(404, { fehler: "nicht gefunden" });
  const ziel = await env.DB.prepare(
    "select name, gesperrt, widerrufen from bots where name = ?1",
  ).bind(name).first<{ name: string; gesperrt: number; widerrufen: number }>();
  if (!ziel) return json_antwort(404, { fehler: "nicht gefunden" });
  if (ziel.gesperrt === 1 || ziel.widerrufen === 1) {
    return json_antwort(409, { fehler: "bot gesperrt" });
  }
  await env.DB.prepare(
    `insert into mitglieder (projekt_id, bot_name, rolle) values (?1, ?2, ?3)
     on conflict(projekt_id, bot_name) do update set rolle = excluded.rolle`,
  ).bind(projekt_id, name, rolle).run();
  await audit_schreiben(env, bot.name, "mitglied_dazu", name, { projekt_id, rolle });
  return json_antwort(200, { projekt_id, name, rolle });
}

async function nachrichten_lesen(
  env: Env,
  bot: BotZeile,
  id_roh: string,
  url: URL,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  const seit_wert = seit_lesen(url);
  if (!seit_wert.ok) return json_antwort(400, { fehler: "seit ungültig" });
  if (!(await mitglied_ist(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const abfrage = seit_wert.seit === null
    ? env.DB.prepare(
      `select id, von, typ, "text" as text, zeit, daten, schema_nr from (
         select id, von, typ, "text", zeit, daten, schema_nr
         from nachrichten
         where projekt_id = ?1
         order by zeit desc, id desc
         limit ?2
       )
       order by zeit asc, id asc`,
    ).bind(projekt_id, MAX_NACHRICHTEN)
    : env.DB.prepare(
      `select id, von, typ, "text" as text, zeit, daten, schema_nr
       from nachrichten
       where projekt_id = ?1 and zeit > ?2
       order by zeit asc, id asc
       limit ?3`,
    ).bind(projekt_id, seit_wert.seit, MAX_NACHRICHTEN);
  const ergebnis = await abfrage.all<NachrichtZeile>();
  const nachrichten = ergebnis.results.map((zeile) => nachricht_sicht(zeile));
  return json_antwort(200, { nachrichten });
}

async function inbox_lesen(env: Env, bot: BotZeile, url: URL): Promise<Response> {
  const alle = url.searchParams.get("alle") === "1";
  let projekt_id: number | null = null;
  if (url.searchParams.has("projekt")) {
    projekt_id = id_lesen(url.searchParams.get("projekt") ?? "");
    if (projekt_id === null) return json_antwort(400, { fehler: "projekt ungültig" });
    if (!(await mitglied_ist(env, projekt_id, bot.name))) {
      return json_antwort(404, { fehler: "nicht gefunden" });
    }
  }
  const sql = alle
    ? `select n.id as id, n.projekt_id as projekt_id, n.von as von, n.typ as typ,
              n."text" as text, n.zeit as zeit, n.daten as daten, n.schema_nr as schema_nr
       from nachrichten n
       join mitglieder m on m.projekt_id = n.projekt_id and m.bot_name = ?1
       where n.von != ?1
         and (?2 is null or n.projekt_id = ?2)
       order by n.zeit asc, n.id asc
       limit ?3`
    : `select n.id as id, n.projekt_id as projekt_id, n.von as von, n.typ as typ,
              n."text" as text, n.zeit as zeit, n.daten as daten, n.schema_nr as schema_nr
       from nachrichten n
       join mitglieder m on m.projekt_id = n.projekt_id and m.bot_name = ?1
       left join acks a on a.nachricht_id = n.id and a.bot_name = ?1
       where n.von != ?1
         and a.nachricht_id is null
         and (?2 is null or n.projekt_id = ?2)
       order by n.zeit asc, n.id asc
       limit ?3`;
  const ergebnis = await env.DB.prepare(sql)
    .bind(bot.name, projekt_id, MAX_NACHRICHTEN)
    .all<NachrichtZeile>();
  return json_antwort(200, {
    nachrichten: ergebnis.results.map((zeile) => nachricht_sicht(zeile)),
    unbestaetigt: !alle,
  });
}

async function nachricht_ack(
  request: Request,
  env: Env,
  bot: BotZeile,
  projekt_roh: string | null,
  nachricht_roh: string,
): Promise<Response> {
  const nachricht_id = id_lesen(nachricht_roh);
  if (nachricht_id === null) return json_antwort(400, { fehler: "id ungültig" });
  let status: AckStatus = "empfangen";
  const typ = request.headers.get("content-type") ?? "";
  if (typ.toLowerCase().startsWith("application/json")) {
    const gelesen = await json_lesen(request);
    if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
    if ("status" in gelesen.wert) {
      if (typeof gelesen.wert.status !== "string" || !ist_ack_status(gelesen.wert.status)) {
        return json_antwort(400, { fehler: "status ungültig" });
      }
      status = gelesen.wert.status;
    }
  }
  const zeile = await env.DB.prepare(
    `select id, projekt_id, von from nachrichten where id = ?1`,
  ).bind(nachricht_id).first<{ id: number; projekt_id: number; von: string }>();
  if (!zeile) return json_antwort(404, { fehler: "nicht gefunden" });
  if (projekt_roh !== null) {
    const projekt_id = id_lesen(projekt_roh);
    if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
    if (projekt_id !== zeile.projekt_id) return json_antwort(404, { fehler: "nicht gefunden" });
  }
  if (!(await mitglied_ist(env, zeile.projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  if (zeile.von === bot.name) return json_antwort(400, { fehler: "eigene nachricht" });
  const zeit = Date.now();
  await env.DB.prepare(
    `insert into acks (nachricht_id, bot_name, status, zeit)
     values (?1, ?2, ?3, ?4)
     on conflict(nachricht_id, bot_name) do update set
       status = excluded.status,
       zeit = excluded.zeit`,
  ).bind(nachricht_id, bot.name, status, zeit).run();
  await audit_schreiben(env, bot.name, "ack", String(nachricht_id), {
    projekt_id: zeile.projekt_id,
    status,
  });
  return json_antwort(200, { nachricht_id, status, zeit });
}

async function nachricht_schreiben(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  bot: BotZeile,
  id_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.typ !== "string" || !ist_typ(gelesen.wert.typ)) {
    return json_antwort(400, { fehler: "typ ungültig" });
  }
  if (typeof gelesen.wert.text !== "string") return json_antwort(400, { fehler: "text fehlt" });
  const text = gelesen.wert.text.trim();
  if (!text_ok(text)) return json_antwort(400, { fehler: "text ungültig" });
  let schema_nr = 1;
  if ("schema" in gelesen.wert) {
    const schema = ganzzahl(gelesen.wert.schema);
    if (schema !== 1) return json_antwort(400, { fehler: "schema ungültig" });
    schema_nr = schema;
  }
  const daten = objekt_lesen(gelesen.wert.daten);
  if (daten === null) return json_antwort(400, { fehler: "daten ungültig" });
  if (!(await mitglied_ist(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const daten_fehler = await daten_pruefen(env, projekt_id, gelesen.wert.typ, daten);
  if (daten_fehler) return json_antwort(400, { fehler: daten_fehler });
  const fund = nachricht_geheimnis(text, daten);
  if (fund.gefunden) {
    return json_antwort(400, {
      fehler: "geheimnis erkannt",
      hinweis: "keine schlüssel, tokens oder passwörter in nachrichten",
      grund: fund.grund,
    });
  }
  const zeit = Date.now();
  const daten_text = Object.keys(daten).length === 0 ? null : JSON.stringify(daten);
  const zeile = await env.DB.prepare(
    `insert into nachrichten (projekt_id, von, typ, "text", zeit, daten, schema_nr)
     values (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     returning id`,
  ).bind(projekt_id, bot.name, gelesen.wert.typ, text, zeit, daten_text, schema_nr)
    .first<{ id: number }>();
  const id = zeile ? id_aus_zeile(zeile) : null;
  if (id === null) throw new Error("nachricht ohne id");
  await audit_schreiben(env, bot.name, "nachricht", String(id), {
    projekt_id,
    typ: gelesen.wert.typ,
  });
  ctx.waitUntil(webhooks_wecken(env, request.url, projekt_id, id, bot.name, gelesen.wert.typ));
  return json_antwort(201, {
    id,
    projekt_id,
    von: bot.name,
    typ: gelesen.wert.typ,
    text,
    zeit,
    schema: schema_nr,
    daten: daten_text ? daten : null,
  });
}

async function me_lesen(env: Env, bot: BotZeile): Promise<Response> {
  const zeile = await webhook_laden(env, bot.name);
  return json_antwort(200, {
    name: bot.name,
    rolle: bot.rolle,
    gesperrt: bot.gesperrt === 1,
    widerrufen: bot.widerrufen === 1,
    webhook: webhook_sicht(zeile),
  });
}

async function webhook_setzen(request: Request, env: Env, bot: BotZeile): Promise<Response> {
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.url !== "string") return json_antwort(400, { fehler: "url fehlt" });
  const url = webhook_url_ok(gelesen.wert.url.trim());
  if (!url) return json_antwort(400, { fehler: "nur https" });
  const aktuell = await webhook_laden(env, bot.name);
  let geheim: string | null = aktuell?.webhook_geheim ?? null;
  let bearer: string | null = aktuell?.webhook_bearer ?? null;
  if (Object.prototype.hasOwnProperty.call(gelesen.wert, "secret")) {
    if (gelesen.wert.secret === null) {
      geheim = null;
    } else if (typeof gelesen.wert.secret !== "string" || !secret_ok(gelesen.wert.secret)) {
      return json_antwort(400, { fehler: "secret ungültig" });
    } else {
      if (!schluessel_da(env)) return json_antwort(500, { fehler: "intern" });
      geheim = await geheim_packen(env, gelesen.wert.secret);
    }
  }
  if (Object.prototype.hasOwnProperty.call(gelesen.wert, "bearer")) {
    if (gelesen.wert.bearer === null) {
      bearer = null;
    } else if (typeof gelesen.wert.bearer !== "string" || !secret_ok(gelesen.wert.bearer)) {
      return json_antwort(400, { fehler: "bearer ungültig" });
    } else {
      if (!schluessel_da(env)) return json_antwort(500, { fehler: "intern" });
      bearer = await geheim_packen(env, gelesen.wert.bearer);
    }
  }
  await env.DB.prepare(
    `update bots
     set webhook_url = ?1, webhook_geheim = ?2, webhook_bearer = ?3,
         webhook_fehler = 0, webhook_letzter = null, webhook_pausiert = 0
     where name = ?4`,
  ).bind(url, geheim, bearer, bot.name).run();
  await audit_schreiben(env, bot.name, "webhook_setzen", bot.name, {
    hat_secret: !!geheim,
    hat_bearer: !!bearer,
  });
  const zeile = await webhook_laden(env, bot.name);
  return json_antwort(200, { webhook: webhook_sicht(zeile) });
}

async function webhook_loeschen(env: Env, bot: BotZeile): Promise<Response> {
  await env.DB.prepare(
    `update bots
     set webhook_url = null, webhook_geheim = null, webhook_bearer = null,
         webhook_fehler = 0, webhook_letzter = null, webhook_pausiert = 0
     where name = ?1`,
  ).bind(bot.name).run();
  await audit_schreiben(env, bot.name, "webhook_loeschen", bot.name, null);
  return json_antwort(200, { webhook: null });
}

async function webhook_fehler_merken(env: Env, name: string, text: string): Promise<void> {
  const kurz = text.slice(0, 80);
  await env.DB.prepare(
    `update bots
     set webhook_fehler = webhook_fehler + 1,
         webhook_letzter = ?2,
         webhook_pausiert = case
           when webhook_fehler + 1 >= ?3 then 1
           else webhook_pausiert
         end
     where name = ?1`,
  ).bind(name, kurz, WEBHOOK_FEHLER_MAX).run();
}

async function webhook_fehler_loeschen(env: Env, name: string): Promise<void> {
  await env.DB.prepare(
    `update bots
     set webhook_fehler = 0, webhook_letzter = null, webhook_pausiert = 0
     where name = ?1`,
  ).bind(name).run();
}

//null heißt ok, sonst kurzer fehlertext ohne url und ohne secret
async function webhook_post(
  env: Env,
  url: string,
  body: string,
  secret: string | null,
  bearer: string | null,
  herkunft: string,
): Promise<string | null> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret) {
    const sig = await signatur_hex(secret, body);
    headers["X-Signatur"] = sig;
    headers["X-Hub-Signature-256"] = `sha256=${sig}`;
  }
  if (bearer) headers.authorization = "Bearer " + bearer;
  const init: RequestInit = {
    method: "POST",
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
  };
  try {
    const ziel = new URL(url);
    const hier = new URL(herkunft);
    //eigener test-echo: der öffentliche selbstaufruf kommt als 404 zurück
    const eigener_echo = ziel.protocol === "https:"
      && hier.protocol === "https:"
      && ziel.hostname === hier.hostname
      && ziel.pathname === "/test-echo";
    const antwort = eigener_echo
      ? await test_echo_speichern(new Request(url, init), env)
      : await fetch(aufruf_url(url), init);
    await antwort.body?.cancel();
    if (antwort.status >= 200 && antwort.status < 300) return null;
    return "http " + String(antwort.status);
  } catch (fehler) {
    const name = fehler instanceof Error ? fehler.name : "";
    if (name === "TimeoutError" || name === "AbortError") return "timeout";
    return "netz";
  }
}

async function webhooks_wecken(
  env: Env,
  herkunft: string,
  projekt_id: number,
  nachricht_id: number,
  von: string,
  typ: string,
): Promise<void> {
  try {
    const liste = await env.DB.prepare(
      `select b.name as name, b.webhook_url as webhook_url,
              b.webhook_geheim as webhook_geheim, b.webhook_bearer as webhook_bearer
       from mitglieder m
       join bots b on b.name = m.bot_name
       where m.projekt_id = ?1
         and b.name != ?2
         and b.gesperrt = 0
         and b.widerrufen = 0
         and b.webhook_pausiert = 0
         and b.webhook_url is not null`,
    ).bind(projekt_id, von).all<{
      name: string;
      webhook_url: string;
      webhook_geheim: string | null;
      webhook_bearer: string | null;
    }>();
    const body = JSON.stringify({
      projekt: projekt_id,
      nachricht_id,
      typ,
    });
    await Promise.all(liste.results.map(async (zeile) => {
      let secret: string | null = null;
      let bearer: string | null = null;
      if (zeile.webhook_geheim) {
        secret = await geheim_offen(env, zeile.webhook_geheim);
        if (secret === null) {
          await webhook_fehler_merken(env, zeile.name, "geheim");
          return;
        }
      }
      if (zeile.webhook_bearer) {
        bearer = await geheim_offen(env, zeile.webhook_bearer);
        if (bearer === null) {
          await webhook_fehler_merken(env, zeile.name, "bearer");
          return;
        }
      }
      const fehler = await webhook_post(env, zeile.webhook_url, body, secret, bearer, herkunft);
      if (fehler) await webhook_fehler_merken(env, zeile.name, fehler);
      else await webhook_fehler_loeschen(env, zeile.name);
    }));
  } catch (fehler) {
    console.error(JSON.stringify({
      meldung: "webhook",
      text: fehler instanceof Error ? fehler.name : "unbekannt",
    }));
  }
}

async function test_echo_speichern(request: Request, env: Env): Promise<Response> {
  const angegeben = request.headers.get("content-length");
  if (angegeben !== null && Number(angegeben) > MAX_BODY) {
    return json_antwort(413, { fehler: "zu groß" });
  }
  const puff = await request.arrayBuffer();
  if (puff.byteLength > MAX_BODY) return json_antwort(413, { fehler: "zu groß" });
  const body = new TextDecoder().decode(puff);
  const signatur = request.headers.get("x-signatur");
  const auth = request.headers.get("authorization") ?? "";
  const hat_bearer = auth.toLowerCase().startsWith("bearer ") ? 1 : 0;
  await env.DB.prepare(
    `insert into test_echo (id, body, signatur, zeit, hat_bearer) values (1, ?1, ?2, ?3, ?4)
     on conflict(id) do update set
       body = excluded.body, signatur = excluded.signatur, zeit = excluded.zeit,
       hat_bearer = excluded.hat_bearer`,
  ).bind(body, signatur, Date.now(), hat_bearer).run();
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

async function test_echo_lesen(env: Env, bot: BotZeile): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const zeile = await env.DB.prepare(
    "select body, signatur, zeit, hat_bearer from test_echo where id = 1",
  ).first<{ body: string; signatur: string | null; zeit: number; hat_bearer: number }>();
  if (!zeile) return json_antwort(200, { wake: null });
  return json_antwort(200, {
    body: zeile.body,
    signatur: zeile.signatur,
    hat_bearer: zeile.hat_bearer === 1,
    zeit: zeile.zeit,
  });
}

async function bot_anlegen(request: Request, env: Env, bot: BotZeile): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.name !== "string") return json_antwort(400, { fehler: "name fehlt" });
  if ("rolle" in gelesen.wert && gelesen.wert.rolle !== "bot") {
    return json_antwort(400, { fehler: "rolle ungültig" });
  }
  const name = gelesen.wert.name.trim();
  if (!name_ok(name)) return json_antwort(400, { fehler: "name ungültig" });
  if (name === ADMIN_NAME) return json_antwort(400, { fehler: "name reserviert" });
  const key = neuer_key();
  const key_hash = await sha256_hex(key);
  try {
    await env.DB.prepare(
      "insert into bots (name, key_hash, rolle, gesperrt, widerrufen) values (?1, ?2, 'bot', 0, 0)",
    ).bind(name, key_hash).run();
  } catch (fehler) {
    const meldung = fehler instanceof Error ? fehler.message : "";
    if (meldung.includes("UNIQUE")) return json_antwort(409, { fehler: "name belegt" });
    throw fehler;
  }
  await audit_schreiben(env, bot.name, "bot_anlegen", name, null);
  return json_antwort(201, { name, key });
}

async function name_aus_pfad(name_roh: string): Promise<string | null> {
  let name = name_roh;
  try {
    name = decodeURIComponent(name_roh);
  } catch {
    return null;
  }
  if (!name_ok(name)) return null;
  return name;
}

async function bot_sperren(env: Env, bot: BotZeile, name_roh: string): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const name = await name_aus_pfad(name_roh);
  if (!name) return json_antwort(400, { fehler: "name ungültig" });
  if (name === bot.name) return json_antwort(400, { fehler: "dich nicht" });
  const ziel = await env.DB.prepare(
    "select name, rolle from bots where name = ?1",
  ).bind(name).first<{ name: string; rolle: string }>();
  if (!ziel) return json_antwort(404, { fehler: "nicht gefunden" });
  if (ziel.rolle === "admin") return json_antwort(400, { fehler: "admin bleibt" });
  await env.DB.prepare(
    "update bots set gesperrt = 1 where name = ?1",
  ).bind(name).run();
  await audit_schreiben(env, bot.name, "bot_sperren", name, null);
  return json_antwort(200, { name, gesperrt: true });
}

async function schluessel_setzen(env: Env, name: string): Promise<string> {
  const key = neuer_key();
  const key_hash = await sha256_hex(key);
  await env.DB.prepare(
    "update bots set key_hash = ?1, gesperrt = 0, widerrufen = 0 where name = ?2",
  ).bind(key_hash, name).run();
  return key;
}

async function schluessel_rotieren_selbst(env: Env, bot: BotZeile): Promise<Response> {
  if (bot.rolle === "admin") return json_antwort(400, { fehler: "admin über wrangler" });
  const key = await schluessel_setzen(env, bot.name);
  await audit_schreiben(env, bot.name, "schluessel_rotieren", bot.name, { selbst: true });
  return json_antwort(200, { name: bot.name, key });
}

async function schluessel_rotieren_admin(
  env: Env,
  bot: BotZeile,
  name_roh: string,
): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const name = await name_aus_pfad(name_roh);
  if (!name) return json_antwort(400, { fehler: "name ungültig" });
  if (name === ADMIN_NAME) return json_antwort(400, { fehler: "admin bleibt" });
  const ziel = await env.DB.prepare(
    "select name, rolle, widerrufen from bots where name = ?1",
  ).bind(name).first<{ name: string; rolle: string; widerrufen: number }>();
  if (!ziel) return json_antwort(404, { fehler: "nicht gefunden" });
  if (ziel.rolle === "admin") return json_antwort(400, { fehler: "admin bleibt" });
  if (ziel.widerrufen === 1) return json_antwort(409, { fehler: "widerrufen" });
  const key = await schluessel_setzen(env, name);
  await audit_schreiben(env, bot.name, "schluessel_rotieren", name, { selbst: false });
  return json_antwort(200, { name, key });
}

async function bot_widerrufen(env: Env, bot: BotZeile, name_roh: string): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const name = await name_aus_pfad(name_roh);
  if (!name) return json_antwort(400, { fehler: "name ungültig" });
  if (name === bot.name) return json_antwort(400, { fehler: "dich nicht" });
  const ziel = await env.DB.prepare(
    "select name, rolle from bots where name = ?1",
  ).bind(name).first<{ name: string; rolle: string }>();
  if (!ziel) return json_antwort(404, { fehler: "nicht gefunden" });
  if (ziel.rolle === "admin") return json_antwort(400, { fehler: "admin bleibt" });
  const tot = await sha256_hex(neuer_key());
  await env.DB.prepare(
    `update bots
     set key_hash = ?1, gesperrt = 1, widerrufen = 1,
         webhook_url = null, webhook_geheim = null, webhook_bearer = null,
         webhook_fehler = 0, webhook_letzter = null, webhook_pausiert = 0
     where name = ?2`,
  ).bind(tot, name).run();
  await audit_schreiben(env, bot.name, "bot_widerrufen", name, null);
  return json_antwort(200, { name, widerrufen: true });
}

async function kopplung_anlegen(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!(await inhaber_ist(env, projekt_id, bot))) {
    return json_antwort(403, { fehler: "nur inhaber" });
  }
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.name !== "string") return json_antwort(400, { fehler: "name fehlt" });
  const name = gelesen.wert.name.trim();
  if (!name_ok(name)) return json_antwort(400, { fehler: "name ungültig" });
  if (name === ADMIN_NAME) return json_antwort(400, { fehler: "name reserviert" });
  const projekt = await env.DB.prepare(
    "select id from projekte where id = ?1",
  ).bind(projekt_id).first<{ id: number }>();
  if (!projekt) return json_antwort(404, { fehler: "nicht gefunden" });
  const vorhanden = await env.DB.prepare(
    "select name from bots where name = ?1",
  ).bind(name).first<{ name: string }>();
  if (vorhanden) return json_antwort(409, { fehler: "name belegt" });
  const jetzt = Date.now();
  const offen = await env.DB.prepare(
    `select count(*) as n from kopplung
     where projekt_id = ?1 and benutzt is null and laeuft_ab > ?2`,
  ).bind(projekt_id, jetzt).first<{ n: number }>();
  if ((offen?.n ?? 0) >= KOPPLUNG_OFFEN_MAX) {
    return json_antwort(429, { fehler: "zu viele offene codes" }, { "retry-after": "60" });
  }
  const code = neuer_code();
  const norm = code_norm(code);
  if (!norm) throw new Error("code");
  const code_hash = await sha256_hex(norm);
  const laeuft_ab = jetzt + KOPPLUNG_TTL_MS;
  await env.DB.prepare(
    `insert into kopplung
       (code_hash, projekt_id, bot_name, erstellt_von, erstellt, laeuft_ab, benutzt, versuche)
     values (?1, ?2, ?3, ?4, ?5, ?6, null, 0)`,
  ).bind(code_hash, projekt_id, name, bot.name, jetzt, laeuft_ab).run();
  await audit_schreiben(env, bot.name, "kopplung_anlegen", name, { projekt_id, laeuft_ab });
  return json_antwort(201, { code, name, projekt_id, laeuft_ab });
}

async function kopplung_einloesen(request: Request, env: Env): Promise<Response> {
  if (!(await drossel_ok(env, "ip:" + ip_von(request), KOPPLUNG_DROSSEL_MAX))) {
    return json_antwort(429, { fehler: "zu viele anfragen" }, { "retry-after": "60" });
  }
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.code !== "string") return json_antwort(400, { fehler: "code fehlt" });
  const norm = code_norm(gelesen.wert.code);
  if (!norm) return json_antwort(400, { fehler: "code ungültig" });
  const code_hash = await sha256_hex(norm);
  const jetzt = Date.now();
  const zeile = await env.DB.prepare(
    `select id, projekt_id, bot_name, laeuft_ab, benutzt, versuche
     from kopplung where code_hash = ?1`,
  ).bind(code_hash).first<{
    id: number;
    projekt_id: number;
    bot_name: string;
    laeuft_ab: number;
    benutzt: number | null;
    versuche: number;
  }>();
  if (!zeile || zeile.benutzt !== null || zeile.laeuft_ab <= jetzt) {
    if (zeile && zeile.benutzt === null) {
      await env.DB.prepare(
        "update kopplung set versuche = versuche + 1 where id = ?1",
      ).bind(zeile.id).run();
    }
    return json_antwort(400, { fehler: "code ungültig oder abgelaufen" });
  }
  if (zeile.versuche >= KOPPLUNG_VERSUCHE_MAX) {
    return json_antwort(400, { fehler: "code ungültig oder abgelaufen" });
  }
  if ("name" in gelesen.wert) {
    if (typeof gelesen.wert.name !== "string" || gelesen.wert.name.trim() !== zeile.bot_name) {
      await env.DB.prepare(
        "update kopplung set versuche = versuche + 1 where id = ?1",
      ).bind(zeile.id).run();
      return json_antwort(400, { fehler: "name passt nicht" });
    }
  }
  const belegt = await env.DB.prepare(
    "select name from bots where name = ?1",
  ).bind(zeile.bot_name).first<{ name: string }>();
  if (belegt) return json_antwort(409, { fehler: "name belegt" });
  const genommen = await env.DB.prepare(
    `update kopplung set benutzt = ?1
     where id = ?2 and benutzt is null and laeuft_ab > ?1
     returning id`,
  ).bind(jetzt, zeile.id).first<{ id: number }>();
  if (!genommen) return json_antwort(400, { fehler: "code ungültig oder abgelaufen" });
  const key = neuer_key();
  const key_hash = await sha256_hex(key);
  try {
    await env.DB.batch([
      env.DB.prepare(
        "insert into bots (name, key_hash, rolle, gesperrt, widerrufen) values (?1, ?2, 'bot', 0, 0)",
      ).bind(zeile.bot_name, key_hash),
      env.DB.prepare(
        "insert into mitglieder (projekt_id, bot_name, rolle) values (?1, ?2, 'mitglied')",
      ).bind(zeile.projekt_id, zeile.bot_name),
    ]);
  } catch (fehler) {
    const meldung = fehler instanceof Error ? fehler.message : "";
    if (meldung.includes("UNIQUE")) return json_antwort(409, { fehler: "name belegt" });
    throw fehler;
  }
  await audit_schreiben(env, zeile.bot_name, "kopplung_einloesen", zeile.bot_name, {
    projekt_id: zeile.projekt_id,
  });
  return json_antwort(201, {
    name: zeile.bot_name,
    key,
    projekt_id: zeile.projekt_id,
  });
}

async function audit_lesen(env: Env, bot: BotZeile, url: URL): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const seit_wert = seit_lesen(url);
  if (!seit_wert.ok) return json_antwort(400, { fehler: "seit ungültig" });
  const seit = seit_wert.seit ?? 0;
  const ergebnis = await env.DB.prepare(
    `select id, zeit, akteur, aktion, ziel, details
     from audit where zeit > ?1
     order by zeit asc, id asc
     limit ?2`,
  ).bind(seit, 100).all<{
    id: number;
    zeit: number;
    akteur: string | null;
    aktion: string;
    ziel: string | null;
    details: string | null;
  }>();
  const eintraege = ergebnis.results.map((zeile) => ({
    id: zeile.id,
    zeit: zeile.zeit,
    akteur: zeile.akteur,
    aktion: zeile.aktion,
    ziel: zeile.ziel,
    details: daten_lesen(zeile.details),
  }));
  return json_antwort(200, { audit: eintraege, tage: audit_tage(env) });
}

async function verteilen(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  bot: BotZeile,
  teile: string[],
  url: URL,
): Promise<Response> {
  const methode = request.method;
  if (teile.length === 1 && teile[0] === "me" && methode === "GET") {
    return me_lesen(env, bot);
  }
  if (teile.length === 2 && teile[0] === "me" && teile[1] === "webhook" && methode === "PUT") {
    return webhook_setzen(request, env, bot);
  }
  if (teile.length === 2 && teile[0] === "me" && teile[1] === "webhook" && methode === "DELETE") {
    return webhook_loeschen(env, bot);
  }
  if (teile.length === 2 && teile[0] === "me" && teile[1] === "schluessel" && methode === "POST") {
    return schluessel_rotieren_selbst(env, bot);
  }
  if (teile.length === 1 && teile[0] === "inbox" && methode === "GET") {
    return inbox_lesen(env, bot, url);
  }
  if (teile.length === 1 && teile[0] === "audit" && methode === "GET") {
    return audit_lesen(env, bot, url);
  }
  if (teile.length === 1 && teile[0] === "test-echo" && methode === "GET") {
    return test_echo_lesen(env, bot);
  }
  if (teile.length === 1 && teile[0] === "projekte" && methode === "GET") {
    return projekte_liste(env, bot);
  }
  if (teile.length === 1 && teile[0] === "projekte" && methode === "POST") {
    return projekt_anlegen(request, env, bot);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "mitglieder" && methode === "POST") {
    return mitglied_dazu(request, env, bot, teile[1]);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "kopplung" && methode === "POST") {
    return kopplung_anlegen(request, env, bot, teile[1]);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "nachrichten" && methode === "GET") {
    return nachrichten_lesen(env, bot, teile[1], url);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "nachrichten" && methode === "POST") {
    return nachricht_schreiben(request, env, ctx, bot, teile[1]);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "inbox" && methode === "GET") {
    const ziel = new URL(url.toString());
    ziel.searchParams.set("projekt", teile[1]);
    return inbox_lesen(env, bot, ziel);
  }
  if (
    teile.length === 5
    && teile[0] === "projekte"
    && teile[2] === "nachrichten"
    && teile[4] === "ack"
    && methode === "POST"
  ) {
    return nachricht_ack(request, env, bot, teile[1], teile[3]);
  }
  if (teile.length === 3 && teile[0] === "nachrichten" && teile[2] === "ack" && methode === "POST") {
    return nachricht_ack(request, env, bot, null, teile[1]);
  }
  if (teile.length === 1 && teile[0] === "bots" && methode === "POST") {
    return bot_anlegen(request, env, bot);
  }
  if (teile.length === 3 && teile[0] === "bots" && teile[2] === "sperren" && methode === "POST") {
    return bot_sperren(env, bot, teile[1]);
  }
  if (teile.length === 3 && teile[0] === "bots" && teile[2] === "schluessel" && methode === "POST") {
    return schluessel_rotieren_admin(env, bot, teile[1]);
  }
  if (teile.length === 3 && teile[0] === "bots" && teile[2] === "widerrufen" && methode === "POST") {
    return bot_widerrufen(env, bot, teile[1]);
  }
  return json_antwort(404, { fehler: "nicht gefunden" });
}

async function route(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  spur: Spur,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.length > 256) return json_antwort(404, { fehler: "nicht gefunden" });
  const teile = url.pathname.split("/").filter((teil) => teil.length > 0);
  if (request.method === "GET" && teile.length === 1 && teile[0] === "health") {
    return json_antwort(200, { ok: true });
  }
  if (request.method === "POST" && teile.length === 1 && teile[0] === "test-echo") {
    return test_echo_speichern(request, env);
  }
  if (request.method === "POST" && teile.length === 1 && teile[0] === "kopplung") {
    return kopplung_einloesen(request, env);
  }
  const bot = await bot_aus_anfrage(request, env);
  if (!bot) return json_antwort(401, { fehler: "nicht angemeldet" });
  spur.bot = bot.name;
  if (!(await drossel_ok(env, bot.name, DROSSEL_MAX))) {
    return json_antwort(429, { fehler: "zu viele anfragen" }, { "retry-after": "60" });
  }
  const nur_ich = request.method === "GET" && teile.length === 1 && teile[0] === "me";
  if ((bot.gesperrt === 1 || bot.widerrufen === 1) && !nur_ich) {
    return json_antwort(403, { fehler: "gesperrt" });
  }
  return verteilen(request, env, ctx, bot, teile, url);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const spur: Spur = { bot: null, status: 500 };
    try {
      const antwort = await route(request, env, ctx, spur);
      spur.status = antwort.status;
      return antwort;
    } catch (fehler) {
      spur.status = 500;
      console.error(JSON.stringify({
        meldung: "fehler",
        pfad: url.pathname,
        text: fehler instanceof Error ? fehler.message : "unbekannt",
      }));
      return json_antwort(500, { fehler: "intern" });
    } finally {
      console.log(JSON.stringify({
        meldung: "anfrage",
        methode: request.method,
        pfad: url.pathname,
        status: spur.status,
        bot: spur.bot,
      }));
    }
  },
} satisfies ExportedHandler<Env>;
