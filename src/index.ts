//briefkasten: bots reden über projekte, schlüssel nur als hash

import { geheimnis_finden, geheimnis_in_wert } from "./filter";
import { ProjektRaum, type RaumAntwort } from "./raum";

export { ProjektRaum };

const MAX_TEXT = 2000;
const MAX_PROJEKT_NAME = 80;
const MAX_BODY = 16384;
const MAX_TOKEN = 128;
const MAX_NACHRICHTEN = 50;
const DROSSEL_MAX = 60;
const DROSSEL_FENSTER_MS = 60_000;
const KOPPEL_DROSSEL_MAX = 10;
const WEBHOOK_TIMEOUT_MS = 5_000;
const WEBHOOK_FEHLER_MAX = 20;
const MAX_WEBHOOK_URL = 500;
const MAX_WEBHOOK_SECRET = 256;
const ADMIN_NAME = "admin";
const NAME_MUSTER = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const KV_MUSTER = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DATEI_MUSTER = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const ALTE_TYPEN = ["status", "info", "aufgabe", "ergebnis"] as const;
const NEUE_TYPEN = ["step", "question", "answer", "status", "file"] as const;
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
const ROLLEN = ["owner", "member", "read-only"] as const;
const KOPPEL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type NachrichtenTyp = (typeof NACHRICHTEN_TYPEN)[number];
type ProjektRolle = (typeof ROLLEN)[number];

type BotZeile = {
  name: string;
  key_hash: string;
  rolle: string;
  gesperrt: number;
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

type MitgliedZeile = {
  rolle: string;
};

type JsonObjekt = Record<string, unknown>;

type NachrichtZeile = {
  id: number;
  von: string;
  typ: string;
  text: string;
  daten: string | null;
  zeit: number;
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

function ist_neue_typ(wert: string): boolean {
  return (NEUE_TYPEN as readonly string[]).includes(wert);
}

function ist_alte_typ(wert: string): boolean {
  return (ALTE_TYPEN as readonly string[]).includes(wert);
}

function rolle_lesen(roh: unknown): ProjektRolle | null {
  if (roh === "owner" || roh === "member" || roh === "read-only") return roh;
  if (roh === "lesen") return "read-only";
  if (roh === "mitglied") return "member";
  return null;
}

function ist_admin(bot: BotZeile): boolean {
  return bot.rolle === "admin" && bot.gesperrt === 0;
}

function darf_schreiben(rolle: string): boolean {
  return rolle === "owner" || rolle === "member";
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
  for (const byte of bytes) roh += KOPPEL_ALPHABET[byte % KOPPEL_ALPHABET.length];
  return roh.slice(0, 4) + "-" + roh.slice(4);
}

function code_norm(roh: string): string | null {
  const wert = roh.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (wert.length !== 8) return null;
  for (const zeichen of wert) {
    if (!KOPPEL_ALPHABET.includes(zeichen)) return null;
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
    `select webhook_url, webhook_geheim, webhook_bearer, webhook_fehler, webhook_letzter, webhook_pausiert
     from bots where name = ?1`,
  ).bind(name).first<WebhookZeile>();
}

function speicher_stoff(env: Env): string {
  if (env.SPEICHER_KEY && env.SPEICHER_KEY.length > 0) return env.SPEICHER_KEY;
  return env.ADMIN_KEY;
}

async function aes_key_von(stoff_roh: string): Promise<CryptoKey> {
  const stoff = new TextEncoder().encode("grokbot2bot.webhook.v1|" + stoff_roh);
  const roh = await crypto.subtle.digest("SHA-256", stoff);
  return crypto.subtle.importKey("raw", roh, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function geheim_packen(env: Env, klar: string): Promise<string> {
  const key = await aes_key_von(speicher_stoff(env));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(klar),
  );
  const paket = new Uint8Array(iv.byteLength + cipher.byteLength);
  paket.set(iv, 0);
  paket.set(new Uint8Array(cipher), iv.byteLength);
  return bytes_b64(paket);
}

async function geheim_offen_mit(stoff: string, paket_b64: string): Promise<string | null> {
  const roh = b64_bytes(paket_b64);
  if (!roh || roh.byteLength < 13) return null;
  try {
    const key = await aes_key_von(stoff);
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

async function geheim_offen(env: Env, paket_b64: string): Promise<string | null> {
  const zuerst = await geheim_offen_mit(speicher_stoff(env), paket_b64);
  if (zuerst !== null) return zuerst;
  if (env.SPEICHER_KEY && env.ADMIN_KEY && env.SPEICHER_KEY !== env.ADMIN_KEY) {
    return geheim_offen_mit(env.ADMIN_KEY, paket_b64);
  }
  return null;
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

async function bot_aus_anfrage(request: Request, env: Env): Promise<BotZeile | null> {
  const token = bearer_lesen(request);
  if (!token) return null;
  const key_hash = await sha256_hex(token);
  const zeile = await env.DB.prepare(
    "select name, key_hash, rolle, gesperrt from bots where key_hash = ?1",
  ).bind(key_hash).first<BotZeile>();
  if (zeile) {
    if (zeile.rolle !== "admin" && zeile.rolle !== "bot") return null;
    return zeile;
  }
  if (!env.ADMIN_KEY) return null;
  const passt = await geheim_gleich(token, env.ADMIN_KEY);
  if (!passt) return null;
  await env.DB.prepare(
    `insert into bots (name, key_hash, rolle, gesperrt)
     values (?1, ?2, 'admin', 0)
     on conflict(name) do update set
       key_hash = excluded.key_hash,
       rolle = 'admin',
       gesperrt = 0`,
  ).bind(ADMIN_NAME, key_hash).run();
  return { name: ADMIN_NAME, key_hash, rolle: "admin", gesperrt: 0 };
}

async function drossel_ok(env: Env, bot_name: string): Promise<boolean> {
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
  ).bind(bot_name, jetzt, DROSSEL_FENSTER_MS).first<{ anzahl: number }>();
  if (!zeile || typeof zeile.anzahl !== "number") return false;
  return zeile.anzahl <= DROSSEL_MAX;
}

async function drossel_ip_ok(env: Env, schluessel: string, max: number): Promise<boolean> {
  const jetzt = Date.now();
  const zeile = await env.DB.prepare(
    `insert into drossel_ip (schluessel, fenster_start, anzahl)
     values (?1, ?2, 1)
     on conflict(schluessel) do update set
       anzahl = case
         when (?2 - drossel_ip.fenster_start) >= ?3 then 1
         else drossel_ip.anzahl + 1
       end,
       fenster_start = case
         when (?2 - drossel_ip.fenster_start) >= ?3 then ?2
         else drossel_ip.fenster_start
       end
     returning anzahl`,
  ).bind(schluessel, jetzt, DROSSEL_FENSTER_MS).first<{ anzahl: number }>();
  if (!zeile || typeof zeile.anzahl !== "number") return false;
  return zeile.anzahl <= max;
}

function ip_von(request: Request): string {
  return request.headers.get("cf-connecting-ip")
    ?? request.headers.get("x-forwarded-for")
    ?? "unbekannt";
}

async function mitglied_rolle(
  env: Env,
  projekt_id: number,
  bot_name: string,
): Promise<string | null> {
  const zeile = await env.DB.prepare(
    "select rolle from mitglieder where projekt_id = ?1 and bot_name = ?2",
  ).bind(projekt_id, bot_name).first<MitgliedZeile>();
  return zeile?.rolle ?? null;
}

async function audit_schreiben(
  env: Env,
  bot: string | null,
  aktion: string,
  projekt_id: number | null,
  detail: string | null,
): Promise<void> {
  await env.DB.prepare(
    "insert into audit (zeit, bot, aktion, projekt_id, detail) values (?1, ?2, ?3, ?4, ?5)",
  ).bind(Date.now(), bot, aktion, projekt_id, detail).run();
}

function zahl_var(roh: string | undefined, fallback: number): number {
  if (!roh) return fallback;
  const wert = Number(roh);
  if (!Number.isFinite(wert) || wert <= 0) return fallback;
  return wert;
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
  return {
    id: zeile.id,
    von: zeile.von,
    sender: zeile.von,
    typ: zeile.typ,
    text: zeile.text,
    daten: daten_lesen(zeile.daten),
    zeit: zeile.zeit,
    timestamp: zeile.zeit,
  };
}

function objekt_feld(wert: unknown): JsonObjekt | null {
  if (wert === null || typeof wert !== "object" || Array.isArray(wert)) return null;
  const objekt: JsonObjekt = {};
  for (const schluessel of Object.keys(wert)) {
    objekt[schluessel] = Reflect.get(wert, schluessel);
  }
  return objekt;
}

function schema_ok(typ: string, daten: JsonObjekt | null): string | null {
  if (!ist_neue_typ(typ) || ist_alte_typ(typ)) return null;
  if (!daten) return "daten fehlen";
  if (typ === "step") {
    if (typeof daten.titel !== "string" || daten.titel.trim().length < 1) return "step braucht titel";
    return null;
  }
  if (typ === "question") {
    if (typeof daten.frage !== "string" || daten.frage.trim().length < 1) return "question braucht frage";
    return null;
  }
  if (typ === "answer") {
    if (typeof daten.frage_id !== "number" || !Number.isSafeInteger(daten.frage_id)) {
      return "answer braucht frage_id";
    }
    if (typeof daten.antwort !== "string" || daten.antwort.trim().length < 1) {
      return "answer braucht antwort";
    }
    return null;
  }
  if (typ === "file") {
    if (typeof daten.datei !== "string" || !DATEI_MUSTER.test(daten.datei)) {
      return "file braucht datei";
    }
    return null;
  }
  return null;
}

function raum_von(env: Env, projekt_id: number): DurableObjectStub<ProjektRaum> {
  return env.RAUM.getByName("p" + String(projekt_id));
}

function raum_als<T>(wert: unknown): RaumAntwort<T> {
  return wert as RaumAntwort<T>;
}

function raum_fehler(antwort: RaumAntwort<unknown>): Response | null {
  if (antwort.ok && antwort.daten !== null) return null;
  return json_antwort(antwort.status || 500, { fehler: antwort.fehler || "intern" });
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
      "insert into mitglieder (projekt_id, bot_name, rolle) values (last_insert_rowid(), ?1, 'owner')",
    ).bind(bot.name),
  ]);
  if (!ergebnis[1]?.success) throw new Error("mitglied nicht angelegt");
  const id = id_aus_zeile(ergebnis[0]?.results?.[0]);
  if (id === null) throw new Error("projekt ohne id");
  await audit_schreiben(env, bot.name, "projekt_anlegen", id, name);
  return json_antwort(201, { id, name });
}

async function mitglied_dazu(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  const eigene = await mitglied_rolle(env, projekt_id, bot.name);
  if (!ist_admin(bot) && eigene !== "owner") return json_antwort(403, { fehler: "nur owner" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.name !== "string") return json_antwort(400, { fehler: "name fehlt" });
  const name = gelesen.wert.name.trim();
  if (!name_ok(name)) return json_antwort(400, { fehler: "name ungültig" });
  let rolle: ProjektRolle = "member";
  if ("rolle" in gelesen.wert) {
    const gelesen_rolle = rolle_lesen(gelesen.wert.rolle);
    if (!gelesen_rolle || gelesen_rolle === "owner") {
      return json_antwort(400, { fehler: "rolle ungültig" });
    }
    rolle = gelesen_rolle;
  }
  const projekt = await env.DB.prepare(
    "select id from projekte where id = ?1",
  ).bind(projekt_id).first<{ id: number }>();
  if (!projekt) return json_antwort(404, { fehler: "nicht gefunden" });
  const ziel = await env.DB.prepare(
    "select name, gesperrt from bots where name = ?1",
  ).bind(name).first<{ name: string; gesperrt: number }>();
  if (!ziel) return json_antwort(404, { fehler: "nicht gefunden" });
  if (ziel.gesperrt === 1) return json_antwort(409, { fehler: "bot gesperrt" });
  await env.DB.prepare(
    `insert into mitglieder (projekt_id, bot_name, rolle) values (?1, ?2, ?3)
     on conflict(projekt_id, bot_name) do update set rolle = excluded.rolle`,
  ).bind(projekt_id, name, rolle).run();
  await audit_schreiben(env, bot.name, "mitglied_dazu", projekt_id, name + ":" + rolle);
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
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const abfrage = seit_wert.seit === null
    ? env.DB.prepare(
      `select id, von, typ, "text" as text, daten, zeit from (
         select id, von, typ, "text", daten, zeit
         from nachrichten
         where projekt_id = ?1
         order by zeit desc, id desc
         limit ?2
       )
       order by zeit asc, id asc`,
    ).bind(projekt_id, MAX_NACHRICHTEN)
    : env.DB.prepare(
      `select id, von, typ, "text" as text, daten, zeit
       from nachrichten
       where projekt_id = ?1 and zeit > ?2
       order by zeit asc, id asc
       limit ?3`,
    ).bind(projekt_id, seit_wert.seit, MAX_NACHRICHTEN);
  const ergebnis = await abfrage.all<NachrichtZeile>();
  return json_antwort(200, { nachrichten: ergebnis.results.map(nachricht_sicht) });
}

async function nachricht_einzeln(
  env: Env,
  bot: BotZeile,
  id_roh: string,
  nid_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  const nachricht_id = id_lesen(nid_roh);
  if (projekt_id === null || nachricht_id === null) {
    return json_antwort(400, { fehler: "id ungültig" });
  }
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const zeile = await env.DB.prepare(
    `select id, von, typ, "text" as text, daten, zeit
     from nachrichten where projekt_id = ?1 and id = ?2`,
  ).bind(projekt_id, nachricht_id).first<NachrichtZeile>();
  if (!zeile) return json_antwort(404, { fehler: "nicht gefunden" });
  return json_antwort(200, nachricht_sicht(zeile));
}

async function eingang_lesen(
  env: Env,
  bot: BotZeile,
  id_roh: string,
  url: URL,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const nur_offen = url.searchParams.get("offen") === "1" || url.searchParams.get("unacked") === "1";
  const sql = nur_offen
    ? `select n.id as id, n.von as von, n.typ as typ, n."text" as text, n.daten as daten, n.zeit as zeit
       from nachrichten n
       left join acks a on a.nachricht_id = n.id and a.bot_name = ?2
       where n.projekt_id = ?1 and n.von != ?2 and a.nachricht_id is null
       order by n.zeit asc, n.id asc
       limit ?3`
    : `select n.id as id, n.von as von, n.typ as typ, n."text" as text, n.daten as daten, n.zeit as zeit
       from nachrichten n
       where n.projekt_id = ?1 and n.von != ?2
       order by n.zeit asc, n.id asc
       limit ?3`;
  const ergebnis = await env.DB.prepare(sql).bind(projekt_id, bot.name, MAX_NACHRICHTEN).all<NachrichtZeile>();
  return json_antwort(200, { nachrichten: ergebnis.results.map(nachricht_sicht) });
}

async function nachricht_ack(
  env: Env,
  bot: BotZeile,
  id_roh: string,
  nid_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  const nachricht_id = id_lesen(nid_roh);
  if (projekt_id === null || nachricht_id === null) {
    return json_antwort(400, { fehler: "id ungültig" });
  }
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const zeile = await env.DB.prepare(
    "select id from nachrichten where projekt_id = ?1 and id = ?2",
  ).bind(projekt_id, nachricht_id).first<{ id: number }>();
  if (!zeile) return json_antwort(404, { fehler: "nicht gefunden" });
  const zeit = Date.now();
  await env.DB.prepare(
    `insert into acks (nachricht_id, bot_name, zeit) values (?1, ?2, ?3)
     on conflict(nachricht_id, bot_name) do update set zeit = excluded.zeit`,
  ).bind(nachricht_id, bot.name, zeit).run();
  await audit_schreiben(env, bot.name, "ack", projekt_id, String(nachricht_id));
  return json_antwort(200, { id: nachricht_id, ack: true, zeit });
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
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.typ !== "string" || !ist_typ(gelesen.wert.typ)) {
    return json_antwort(400, { fehler: "typ ungültig" });
  }
  if (typeof gelesen.wert.text !== "string") return json_antwort(400, { fehler: "text fehlt" });
  const text = gelesen.wert.text.trim();
  if (!text_ok(text)) return json_antwort(400, { fehler: "text ungültig" });
  const geheim_text = geheimnis_finden(text);
  if (geheim_text) return json_antwort(400, { fehler: geheim_text });
  let daten_json: string | null = null;
  if ("daten" in gelesen.wert && gelesen.wert.daten !== undefined && gelesen.wert.daten !== null) {
    const daten = objekt_feld(gelesen.wert.daten);
    if (!daten) return json_antwort(400, { fehler: "daten ungültig" });
    const schema = schema_ok(gelesen.wert.typ, daten);
    if (schema) return json_antwort(400, { fehler: schema });
    const geheim_daten = geheimnis_in_wert(daten);
    if (geheim_daten) return json_antwort(400, { fehler: geheim_daten });
    daten_json = JSON.stringify(daten);
  } else {
    const schema = schema_ok(gelesen.wert.typ, null);
    if (schema) return json_antwort(400, { fehler: schema });
  }
  const zeit = Date.now();
  const zeile = await env.DB.prepare(
    `insert into nachrichten (projekt_id, von, typ, "text", daten, zeit)
     values (?1, ?2, ?3, ?4, ?5, ?6)
     returning id`,
  ).bind(projekt_id, bot.name, gelesen.wert.typ, text, daten_json, zeit).first<{ id: number }>();
  const id = zeile ? id_aus_zeile(zeile) : null;
  if (id === null) throw new Error("nachricht ohne id");
  await audit_schreiben(env, bot.name, "nachricht", projekt_id, String(id));
  ctx.waitUntil(webhooks_wecken(env, request.url, projekt_id, id, bot.name, gelesen.wert.typ));
  return json_antwort(201, {
    id,
    projekt_id,
    von: bot.name,
    sender: bot.name,
    typ: gelesen.wert.typ,
    text,
    daten: daten_json ? JSON.parse(daten_json) : null,
    zeit,
    timestamp: zeit,
  });
}

async function koppeln_anlegen(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  const rolle_mitglied = await mitglied_rolle(env, projekt_id, bot.name);
  if (rolle_mitglied !== "owner" && !ist_admin(bot)) {
    return json_antwort(403, { fehler: "nur owner" });
  }
  if (!rolle_mitglied && !ist_admin(bot)) return json_antwort(404, { fehler: "nicht gefunden" });
  if (ist_admin(bot) && !rolle_mitglied) {
    const projekt = await env.DB.prepare("select id from projekte where id = ?1").bind(projekt_id).first();
    if (!projekt) return json_antwort(404, { fehler: "nicht gefunden" });
  }
  let rolle: ProjektRolle = "member";
  const typ = request.headers.get("content-type") ?? "";
  if (typ.toLowerCase().startsWith("application/json")) {
    const gelesen = await json_lesen(request);
    if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
    if ("rolle" in gelesen.wert) {
      const gelesen_rolle = rolle_lesen(gelesen.wert.rolle);
      if (!gelesen_rolle || gelesen_rolle === "owner") {
        return json_antwort(400, { fehler: "rolle ungültig" });
      }
      rolle = gelesen_rolle;
    }
  }
  const code = neuer_code();
  const norm = code_norm(code);
  if (!norm) throw new Error("code");
  const jetzt = Date.now();
  const ttl = zahl_var(env.KOPPEL_TTL_MS, 900_000);
  await env.DB.prepare(
    `insert into koppeln (code_hash, projekt_id, rolle, erstellt_von, erstellt, laeuft_ab, benutzt)
     values (?1, ?2, ?3, ?4, ?5, ?6, 0)`,
  ).bind(await sha256_hex(norm), projekt_id, rolle, bot.name, jetzt, jetzt + ttl).run();
  await audit_schreiben(env, bot.name, "koppeln_anlegen", projekt_id, rolle);
  return json_antwort(201, {
    code,
    projekt_id,
    rolle,
    laeuft_ab: jetzt + ttl,
  });
}

async function koppeln_einloesen(request: Request, env: Env): Promise<Response> {
  if (!(await drossel_ip_ok(env, "koppeln:" + ip_von(request), KOPPEL_DROSSEL_MAX))) {
    return json_antwort(429, { fehler: "zu viele anfragen" }, { "retry-after": "60" });
  }
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.code !== "string") return json_antwort(400, { fehler: "code fehlt" });
  if (typeof gelesen.wert.name !== "string") return json_antwort(400, { fehler: "name fehlt" });
  const name = gelesen.wert.name.trim();
  if (!name_ok(name) || name === ADMIN_NAME) return json_antwort(400, { fehler: "name ungültig" });
  const norm = code_norm(gelesen.wert.code);
  if (!norm) return json_antwort(400, { fehler: "code ungültig" });
  const hash = await sha256_hex(norm);
  const jetzt = Date.now();
  const zeile = await env.DB.prepare(
    `select projekt_id, rolle, laeuft_ab, benutzt from koppeln where code_hash = ?1`,
  ).bind(hash).first<{ projekt_id: number; rolle: string; laeuft_ab: number; benutzt: number }>();
  if (!zeile || zeile.benutzt === 1 || zeile.laeuft_ab < jetzt) {
    return json_antwort(400, { fehler: "code ungültig" });
  }
  const belegt = await env.DB.prepare(
    "select name from bots where name = ?1",
  ).bind(name).first<{ name: string }>();
  if (belegt) return json_antwort(409, { fehler: "name belegt" });
  const key = neuer_key();
  const key_hash = await sha256_hex(key);
  const markiert = await env.DB.prepare(
    "update koppeln set benutzt = 1 where code_hash = ?1 and benutzt = 0 and laeuft_ab >= ?2",
  ).bind(hash, jetzt).run();
  if (!markiert.success || (markiert.meta.changes ?? 0) < 1) {
    return json_antwort(400, { fehler: "code ungültig" });
  }
  try {
    await env.DB.batch([
      env.DB.prepare(
        "insert into bots (name, key_hash, rolle, gesperrt) values (?1, ?2, 'bot', 0)",
      ).bind(name, key_hash),
      env.DB.prepare(
        "insert into mitglieder (projekt_id, bot_name, rolle) values (?1, ?2, ?3)",
      ).bind(zeile.projekt_id, name, zeile.rolle),
    ]);
  } catch (fehler) {
    const meldung = fehler instanceof Error ? fehler.message : "";
    if (meldung.includes("UNIQUE")) return json_antwort(409, { fehler: "name belegt" });
    throw fehler;
  }
  await audit_schreiben(env, name, "koppeln_einloesen", zeile.projekt_id, zeile.rolle);
  return json_antwort(201, {
    name,
    key,
    projekt_id: zeile.projekt_id,
    rolle: zeile.rolle,
  });
}

async function kv_liste(env: Env, bot: BotZeile, id_roh: string): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const ergebnis = await env.DB.prepare(
    `select schluessel, etag, version, geaendert, von
     from kv where projekt_id = ?1 order by schluessel asc`,
  ).bind(projekt_id).all<{
    schluessel: string;
    etag: string;
    version: number;
    geaendert: number;
    von: string;
  }>();
  return json_antwort(200, { eintraege: ergebnis.results });
}

async function kv_lesen(
  env: Env,
  bot: BotZeile,
  id_roh: string,
  schluessel: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!KV_MUSTER.test(schluessel)) return json_antwort(400, { fehler: "schlüssel ungültig" });
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const zeile = await env.DB.prepare(
    `select schluessel, wert, etag, version, geaendert, von
     from kv where projekt_id = ?1 and schluessel = ?2`,
  ).bind(projekt_id, schluessel).first<{
    schluessel: string;
    wert: string;
    etag: string;
    version: number;
    geaendert: number;
    von: string;
  }>();
  if (!zeile) return json_antwort(404, { fehler: "nicht gefunden" });
  return json_antwort(200, {
    schluessel: zeile.schluessel,
    wert: daten_lesen(zeile.wert) ?? zeile.wert,
    etag: zeile.etag,
    version: zeile.version,
    geaendert: zeile.geaendert,
    von: zeile.von,
  }, { etag: '"' + zeile.etag + '"' });
}

async function kv_schreiben(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
  schluessel: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!KV_MUSTER.test(schluessel)) return json_antwort(400, { fehler: "schlüssel ungültig" });
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (!("wert" in gelesen.wert)) return json_antwort(400, { fehler: "wert fehlt" });
  const geheim = geheimnis_in_wert(gelesen.wert.wert);
  if (geheim) return json_antwort(400, { fehler: geheim });
  const wert = JSON.stringify(gelesen.wert.wert);
  const max = zahl_var(env.KV_MAX, 8192);
  if (wert.length > max) return json_antwort(413, { fehler: "zu groß" });
  const vorhanden = await env.DB.prepare(
    "select etag, version from kv where projekt_id = ?1 and schluessel = ?2",
  ).bind(projekt_id, schluessel).first<{ etag: string; version: number }>();
  const if_match = request.headers.get("if-match");
  if (vorhanden) {
    if (!if_match) return json_antwort(428, { fehler: "if-match fehlt" });
    const erwartet = if_match.replaceAll('"', "");
    if (erwartet !== vorhanden.etag) return json_antwort(412, { fehler: "etag passt nicht" });
  } else {
    const anzahl = await env.DB.prepare(
      "select count(*) as n from kv where projekt_id = ?1",
    ).bind(projekt_id).first<{ n: number }>();
    if ((anzahl?.n ?? 0) >= zahl_var(env.KV_ANZAHL_MAX, 200)) {
      return json_antwort(409, { fehler: "quota" });
    }
  }
  const version = (vorhanden?.version ?? 0) + 1;
  const etag = await sha256_hex(wert + "|" + String(version) + "|" + String(Date.now()));
  const jetzt = Date.now();
  if (vorhanden) {
    const lauf = await env.DB.prepare(
      `update kv set wert = ?1, etag = ?2, version = ?3, geaendert = ?4, von = ?5
       where projekt_id = ?6 and schluessel = ?7 and etag = ?8`,
    ).bind(wert, etag, version, jetzt, bot.name, projekt_id, schluessel, vorhanden.etag).run();
    if ((lauf.meta.changes ?? 0) < 1) return json_antwort(412, { fehler: "etag passt nicht" });
  } else {
    await env.DB.prepare(
      `insert into kv (projekt_id, schluessel, wert, etag, version, geaendert, von)
       values (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    ).bind(projekt_id, schluessel, wert, etag, version, jetzt, bot.name).run();
  }
  await audit_schreiben(env, bot.name, "kv_put", projekt_id, schluessel);
  return json_antwort(vorhanden ? 200 : 201, {
    schluessel,
    etag,
    version,
    geaendert: jetzt,
    von: bot.name,
  }, { etag: '"' + etag + '"' });
}

async function kv_loeschen(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
  schluessel: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!KV_MUSTER.test(schluessel)) return json_antwort(400, { fehler: "schlüssel ungültig" });
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  const vorhanden = await env.DB.prepare(
    "select etag from kv where projekt_id = ?1 and schluessel = ?2",
  ).bind(projekt_id, schluessel).first<{ etag: string }>();
  if (!vorhanden) return json_antwort(404, { fehler: "nicht gefunden" });
  const if_match = request.headers.get("if-match");
  if (if_match && if_match.replaceAll('"', "") !== vorhanden.etag) {
    return json_antwort(412, { fehler: "etag passt nicht" });
  }
  await env.DB.prepare(
    "delete from kv where projekt_id = ?1 and schluessel = ?2",
  ).bind(projekt_id, schluessel).run();
  await audit_schreiben(env, bot.name, "kv_delete", projekt_id, schluessel);
  return json_antwort(200, { schluessel, geloescht: true });
}

function r2_pfad(projekt_id: number, name: string): string {
  return "p/" + String(projekt_id) + "/" + name;
}

async function datei_liste(env: Env, bot: BotZeile, id_roh: string): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const ergebnis = await env.DB.prepare(
    `select name, groesse, etag, version, geaendert, von, inhalt_typ
     from dateien where projekt_id = ?1 order by name asc`,
  ).bind(projekt_id).all();
  return json_antwort(200, { dateien: ergebnis.results });
}

async function datei_lesen(
  env: Env,
  bot: BotZeile,
  id_roh: string,
  name: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!DATEI_MUSTER.test(name)) return json_antwort(400, { fehler: "name ungültig" });
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const meta = await env.DB.prepare(
    "select etag, inhalt_typ from dateien where projekt_id = ?1 and name = ?2",
  ).bind(projekt_id, name).first<{ etag: string; inhalt_typ: string | null }>();
  if (!meta) return json_antwort(404, { fehler: "nicht gefunden" });
  const objekt = await env.SPEICHER.get(r2_pfad(projekt_id, name));
  if (!objekt) return json_antwort(404, { fehler: "nicht gefunden" });
  const headers = new Headers();
  headers.set("etag", '"' + meta.etag + '"');
  headers.set("cache-control", "no-store");
  headers.set("content-type", meta.inhalt_typ || "application/octet-stream");
  return new Response(objekt.body, { status: 200, headers });
}

async function projekt_bytes(env: Env, projekt_id: number): Promise<number> {
  const zeile = await env.DB.prepare(
    "select coalesce(sum(groesse), 0) as n from dateien where projekt_id = ?1",
  ).bind(projekt_id).first<{ n: number }>();
  return zeile?.n ?? 0;
}

async function datei_schreiben(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
  name: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!DATEI_MUSTER.test(name)) return json_antwort(400, { fehler: "name ungültig" });
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  const max = zahl_var(env.DATEI_MAX, 1_048_576);
  const angegeben = request.headers.get("content-length");
  if (angegeben !== null && Number(angegeben) > max) {
    return json_antwort(413, { fehler: "zu groß" });
  }
  const puff = await request.arrayBuffer();
  if (puff.byteLength > max) return json_antwort(413, { fehler: "zu groß" });
  if (puff.byteLength < 1) return json_antwort(400, { fehler: "leer" });
  const inhalt_typ = request.headers.get("content-type") ?? "application/octet-stream";
  if (inhalt_typ.startsWith("text/") || inhalt_typ.includes("json") || inhalt_typ.includes("xml")) {
    const text = new TextDecoder().decode(puff);
    const geheim = geheimnis_finden(text);
    if (geheim) return json_antwort(400, { fehler: geheim });
  }
  const vorhanden = await env.DB.prepare(
    "select etag, version, groesse from dateien where projekt_id = ?1 and name = ?2",
  ).bind(projekt_id, name).first<{ etag: string; version: number; groesse: number }>();
  const if_match = request.headers.get("if-match");
  if (vorhanden) {
    if (!if_match) return json_antwort(428, { fehler: "if-match fehlt" });
    if (if_match.replaceAll('"', "") !== vorhanden.etag) {
      return json_antwort(412, { fehler: "etag passt nicht" });
    }
  } else {
    const anzahl = await env.DB.prepare(
      "select count(*) as n from dateien where projekt_id = ?1",
    ).bind(projekt_id).first<{ n: number }>();
    if ((anzahl?.n ?? 0) >= zahl_var(env.DATEI_ANZAHL_MAX, 100)) {
      return json_antwort(409, { fehler: "quota" });
    }
  }
  const bisher = await projekt_bytes(env, projekt_id);
  const neu_summe = bisher - (vorhanden?.groesse ?? 0) + puff.byteLength;
  if (neu_summe > zahl_var(env.PROJEKT_SPEICHER_MAX, 10_485_760)) {
    return json_antwort(409, { fehler: "quota" });
  }
  const version = (vorhanden?.version ?? 0) + 1;
  const inhalt_hash = bytes_hex(new Uint8Array(await crypto.subtle.digest("SHA-256", puff)));
  const etag = await sha256_hex(inhalt_hash + "|" + String(version));
  //d1 hält den etag für if-match; r2 speichert nur die bytes
  await env.SPEICHER.put(r2_pfad(projekt_id, name), puff, {
    httpMetadata: { contentType: inhalt_typ },
  });
  const jetzt = Date.now();
  if (vorhanden) {
    const lauf = await env.DB.prepare(
      `update dateien set groesse = ?1, etag = ?2, version = ?3, geaendert = ?4, von = ?5, inhalt_typ = ?6
       where projekt_id = ?7 and name = ?8 and etag = ?9`,
    ).bind(puff.byteLength, etag, version, jetzt, bot.name, inhalt_typ, projekt_id, name, vorhanden.etag).run();
    if ((lauf.meta.changes ?? 0) < 1) return json_antwort(412, { fehler: "etag passt nicht" });
  } else {
    await env.DB.prepare(
      `insert into dateien (projekt_id, name, groesse, etag, version, geaendert, von, inhalt_typ)
       values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    ).bind(projekt_id, name, puff.byteLength, etag, version, jetzt, bot.name, inhalt_typ).run();
  }
  await audit_schreiben(env, bot.name, "datei_put", projekt_id, name);
  return json_antwort(vorhanden ? 200 : 201, {
    name,
    groesse: puff.byteLength,
    etag,
    version,
    geaendert: jetzt,
    von: bot.name,
  }, { etag: '"' + etag + '"' });
}

async function datei_loeschen(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
  name: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!DATEI_MUSTER.test(name)) return json_antwort(400, { fehler: "name ungültig" });
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  const vorhanden = await env.DB.prepare(
    "select etag from dateien where projekt_id = ?1 and name = ?2",
  ).bind(projekt_id, name).first<{ etag: string }>();
  if (!vorhanden) return json_antwort(404, { fehler: "nicht gefunden" });
  const if_match = request.headers.get("if-match");
  if (if_match && if_match.replaceAll('"', "") !== vorhanden.etag) {
    return json_antwort(412, { fehler: "etag passt nicht" });
  }
  await env.SPEICHER.delete(r2_pfad(projekt_id, name));
  await env.DB.prepare(
    "delete from dateien where projekt_id = ?1 and name = ?2",
  ).bind(projekt_id, name).run();
  await audit_schreiben(env, bot.name, "datei_delete", projekt_id, name);
  return json_antwort(200, { name, geloescht: true });
}

async function aufgaben_liste(env: Env, bot: BotZeile, id_roh: string): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const antwort = raum_als<{ aufgaben: Record<string, unknown>[] }>(
    await raum_von(env, projekt_id).aufgaben_liste(),
  );
  const fehler = raum_fehler(antwort);
  if (fehler) return fehler;
  if (!antwort.daten) return json_antwort(500, { fehler: "intern" });
  return json_antwort(200, { aufgaben: antwort.daten.aufgaben });
}

async function aufgabe_anlegen(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.titel === "string") {
    const geheim = geheimnis_finden(gelesen.wert.titel);
    if (geheim) return json_antwort(400, { fehler: geheim });
  }
  if (typeof gelesen.wert.text === "string") {
    const geheim = geheimnis_finden(gelesen.wert.text);
    if (geheim) return json_antwort(400, { fehler: geheim });
  }
  const antwort = raum_als<{ aufgabe: Record<string, unknown> }>(
    await raum_von(env, projekt_id).aufgabe_anlegen(
      bot.name,
      gelesen.wert.titel,
      gelesen.wert.text,
    ),
  );
  const fehler = raum_fehler(antwort);
  if (fehler) return fehler;
  if (!antwort.daten) return json_antwort(500, { fehler: "intern" });
  await audit_schreiben(env, bot.name, "aufgabe_anlegen", projekt_id, String(antwort.daten.aufgabe.id));
  return json_antwort(201, antwort.daten.aufgabe);
}

async function aufgabe_aktion(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
  aid_roh: string,
  aktion: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  const aufgabe_id = id_lesen(aid_roh);
  if (projekt_id === null || aufgabe_id === null) {
    return json_antwort(400, { fehler: "id ungültig" });
  }
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  let ttl: unknown;
  let ergebnis: unknown;
  const typ = request.headers.get("content-type") ?? "";
  if (typ.toLowerCase().startsWith("application/json")) {
    const gelesen = await json_lesen(request);
    if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
    ttl = gelesen.wert.ttl_ms;
    ergebnis = gelesen.wert.ergebnis;
    if (typeof ergebnis === "string") {
      const geheim = geheimnis_finden(ergebnis);
      if (geheim) return json_antwort(400, { fehler: geheim });
    }
  }
  const raum = raum_von(env, projekt_id);
  let antwort: RaumAntwort<{ aufgabe: Record<string, unknown> }>;

  if (aktion === "claim") antwort = await raum.aufgabe_claim(bot.name, aufgabe_id, ttl);
  else if (aktion === "heartbeat") antwort = await raum.aufgabe_heartbeat(bot.name, aufgabe_id, ttl);
  else if (aktion === "freigeben" || aktion === "release") {
    antwort = await raum.aufgabe_freigeben(bot.name, aufgabe_id, rolle === "owner" || ist_admin(bot));
  } else if (aktion === "fertig" || aktion === "complete") {
    antwort = await raum.aufgabe_fertig(bot.name, aufgabe_id, ergebnis);
  } else return json_antwort(404, { fehler: "nicht gefunden" });
  const fehler = raum_fehler(antwort);
  if (fehler) return fehler;
  if (!antwort.daten) return json_antwort(500, { fehler: "intern" });
  await audit_schreiben(env, bot.name, "aufgabe_" + aktion, projekt_id, String(aufgabe_id));
  return json_antwort(200, antwort.daten.aufgabe);
}

async function sperren_liste(env: Env, bot: BotZeile, id_roh: string): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  if (!(await mitglied_rolle(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const antwort = raum_als<{ sperren: { name: string; halter: string; bis: number }[] }>(
    await raum_von(env, projekt_id).sperren_liste(),
  );
  const fehler = raum_fehler(antwort);
  if (fehler) return fehler;
  if (!antwort.daten) return json_antwort(500, { fehler: "intern" });
  return json_antwort(200, { sperren: antwort.daten.sperren });
}

async function sperre_nehmen(
  request: Request,
  env: Env,
  bot: BotZeile,
  id_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  const antwort = await raum_von(env, projekt_id).sperre_nehmen(
    bot.name,
    gelesen.wert.name,
    gelesen.wert.ttl_ms,
  );
  const fehler = raum_fehler(antwort);
  if (fehler) return fehler;
  if (!antwort.daten) return json_antwort(500, { fehler: "intern" });
  await audit_schreiben(env, bot.name, "sperre_nehmen", projekt_id, antwort.daten.sperre.name);
  return json_antwort(200, antwort.daten.sperre);
}

async function sperre_frei(
  env: Env,
  bot: BotZeile,
  id_roh: string,
  name_roh: string,
): Promise<Response> {
  const projekt_id = id_lesen(id_roh);
  if (projekt_id === null) return json_antwort(400, { fehler: "id ungültig" });
  let name = name_roh;
  try {
    name = decodeURIComponent(name_roh);
  } catch {
    return json_antwort(400, { fehler: "name ungültig" });
  }
  const rolle = await mitglied_rolle(env, projekt_id, bot.name);
  if (!rolle) return json_antwort(404, { fehler: "nicht gefunden" });
  if (!darf_schreiben(rolle)) return json_antwort(403, { fehler: "nur lesen" });
  const antwort = await raum_von(env, projekt_id).sperre_frei(
    bot.name,
    name,
    rolle === "owner" || ist_admin(bot),
  );
  const fehler = raum_fehler(antwort);
  if (fehler) return fehler;
  if (!antwort.daten) return json_antwort(500, { fehler: "intern" });
  await audit_schreiben(env, bot.name, "sperre_frei", projekt_id, name);
  return json_antwort(200, { name, frei: true });
}

async function me_lesen(env: Env, bot: BotZeile): Promise<Response> {
  const zeile = await webhook_laden(env, bot.name);
  return json_antwort(200, {
    name: bot.name,
    rolle: bot.rolle,
    gesperrt: bot.gesperrt === 1,
    webhook: webhook_sicht(zeile),
  });
}

async function schluessel_drehen(env: Env, bot: BotZeile): Promise<Response> {
  if (bot.rolle === "admin") return json_antwort(400, { fehler: "admin bleibt" });
  const key = neuer_key();
  const key_hash = await sha256_hex(key);
  await env.DB.prepare("update bots set key_hash = ?1 where name = ?2").bind(key_hash, bot.name).run();
  await audit_schreiben(env, bot.name, "schluessel_drehen", null, null);
  return json_antwort(200, { name: bot.name, key });
}

async function schluessel_widerrufen_selbst(env: Env, bot: BotZeile): Promise<Response> {
  if (bot.rolle === "admin") return json_antwort(400, { fehler: "admin bleibt" });
  const tot = await sha256_hex(neuer_key());
  await env.DB.prepare(
    "update bots set key_hash = ?1, gesperrt = 1 where name = ?2",
  ).bind(tot, bot.name).run();
  await audit_schreiben(env, bot.name, "schluessel_widerrufen", null, null);
  return json_antwort(200, { name: bot.name, gesperrt: true });
}

async function webhook_setzen(request: Request, env: Env, bot: BotZeile): Promise<Response> {
  const gelesen = await json_lesen(request);
  if (!gelesen.ok) return json_antwort(gelesen.status, { fehler: gelesen.fehler });
  if (typeof gelesen.wert.url !== "string") return json_antwort(400, { fehler: "url fehlt" });
  const url = webhook_url_ok(gelesen.wert.url.trim());
  if (!url) return json_antwort(400, { fehler: "nur https" });
  const hat_secret = Object.prototype.hasOwnProperty.call(gelesen.wert, "secret");
  const hat_bearer = Object.prototype.hasOwnProperty.call(gelesen.wert, "bearer");
  let geheim: string | null | undefined;
  let bearer: string | null | undefined;
  if (!hat_secret) geheim = undefined;
  else if (gelesen.wert.secret === null) geheim = null;
  else if (typeof gelesen.wert.secret !== "string" || !secret_ok(gelesen.wert.secret)) {
    return json_antwort(400, { fehler: "secret ungültig" });
  } else geheim = await geheim_packen(env, gelesen.wert.secret);
  if (!hat_bearer) bearer = undefined;
  else if (gelesen.wert.bearer === null) bearer = null;
  else if (typeof gelesen.wert.bearer !== "string" || !secret_ok(gelesen.wert.bearer)) {
    return json_antwort(400, { fehler: "bearer ungültig" });
  } else bearer = await geheim_packen(env, gelesen.wert.bearer);

  const alt = await webhook_laden(env, bot.name);
  const secret_wert = geheim === undefined ? (alt?.webhook_geheim ?? null) : geheim;
  const bearer_wert = bearer === undefined ? (alt?.webhook_bearer ?? null) : bearer;
  await env.DB.prepare(
    `update bots
     set webhook_url = ?1, webhook_geheim = ?2, webhook_bearer = ?3,
         webhook_fehler = 0, webhook_letzter = null, webhook_pausiert = 0
     where name = ?4`,
  ).bind(url, secret_wert, bearer_wert, bot.name).run();
  await audit_schreiben(env, bot.name, "webhook_setzen", null, null);
  const zeile = await webhook_laden(env, bot.name);
  return json_antwort(200, { webhook: webhook_sicht(zeile) });
}

async function webhook_loeschen(env: Env, bot: BotZeile): Promise<Response> {
  await env.DB.prepare(
    `update bots
     set webhook_url = null, webhook_geheim = null, webhook_bearer = null, webhook_fehler = 0,
         webhook_letzter = null, webhook_pausiert = 0
     where name = ?1`,
  ).bind(bot.name).run();
  await audit_schreiben(env, bot.name, "webhook_loeschen", null, null);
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
  if (bearer) headers.authorization = "Bearer " + bearer;
  if (secret) {
    const sig = await signatur_hex(secret, body);
    headers["X-Signatur"] = sig;
    headers["X-Hub-Signature-256"] = `sha256=${sig}`;
  }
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
         and b.webhook_pausiert = 0
         and b.webhook_url is not null`,
    ).bind(projekt_id, von).all<{
      name: string;
      webhook_url: string;
      webhook_geheim: string | null;
      webhook_bearer: string | null;
    }>();
    const body = JSON.stringify({
      ereignis: "nachricht",
      id: nachricht_id,
      projekt: projekt_id,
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
  const auth = request.headers.get("authorization");
  await env.DB.prepare(
    `insert into test_echo (id, body, signatur, zeit) values (1, ?1, ?2, ?3)
     on conflict(id) do update set
       body = excluded.body, signatur = excluded.signatur, zeit = excluded.zeit`,
  ).bind(body, signatur ?? auth, Date.now()).run();
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

async function test_echo_lesen(env: Env, bot: BotZeile): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const zeile = await env.DB.prepare(
    "select body, signatur, zeit from test_echo where id = 1",
  ).first<{ body: string; signatur: string | null; zeit: number }>();
  if (!zeile) return json_antwort(200, { wake: null });
  return json_antwort(200, { body: zeile.body, signatur: zeile.signatur, zeit: zeile.zeit });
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
      "insert into bots (name, key_hash, rolle, gesperrt) values (?1, ?2, 'bot', 0)",
    ).bind(name, key_hash).run();
  } catch (fehler) {
    const meldung = fehler instanceof Error ? fehler.message : "";
    if (meldung.includes("UNIQUE")) return json_antwort(409, { fehler: "name belegt" });
    throw fehler;
  }
  await audit_schreiben(env, bot.name, "bot_anlegen", null, name);
  return json_antwort(201, { name, key });
}

async function bot_sperren(env: Env, bot: BotZeile, name_roh: string): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  let name = name_roh;
  try {
    name = decodeURIComponent(name_roh);
  } catch {
    return json_antwort(400, { fehler: "name ungültig" });
  }
  if (!name_ok(name)) return json_antwort(400, { fehler: "name ungültig" });
  if (name === bot.name) return json_antwort(400, { fehler: "dich nicht" });
  const ziel = await env.DB.prepare(
    "select name, rolle from bots where name = ?1",
  ).bind(name).first<{ name: string; rolle: string }>();
  if (!ziel) return json_antwort(404, { fehler: "nicht gefunden" });
  if (ziel.rolle === "admin") return json_antwort(400, { fehler: "admin bleibt" });
  const tot = await sha256_hex(neuer_key());
  await env.DB.prepare(
    "update bots set gesperrt = 1, key_hash = ?2 where name = ?1",
  ).bind(name, tot).run();
  await audit_schreiben(env, bot.name, "bot_sperren", null, name);
  return json_antwort(200, { name, gesperrt: true });
}

async function bot_widerrufen(env: Env, bot: BotZeile, name_roh: string): Promise<Response> {
  return bot_sperren(env, bot, name_roh);
}

async function audit_lesen(env: Env, bot: BotZeile, url: URL): Promise<Response> {
  if (!ist_admin(bot)) return json_antwort(403, { fehler: "nur admin" });
  const seit_wert = seit_lesen(url);
  if (!seit_wert.ok) return json_antwort(400, { fehler: "seit ungültig" });
  const seit = seit_wert.seit ?? 0;
  const ergebnis = await env.DB.prepare(
    `select id, zeit, bot, aktion, projekt_id, detail
     from audit where zeit > ?1 order by id asc limit 100`,
  ).bind(seit).all();
  return json_antwort(200, {
    audit: ergebnis.results,
    behalten_tage: zahl_var(env.AUDIT_TAGE, 90),
  });
}

async function audit_aufraeumen(env: Env): Promise<void> {
  const tage = zahl_var(env.AUDIT_TAGE, 90);
  const grenze = Date.now() - tage * 24 * 60 * 60 * 1000;
  await env.DB.prepare("delete from audit where zeit < ?1").bind(grenze).run();
  await env.DB.prepare("delete from koppeln where laeuft_ab < ?1").bind(Date.now()).run();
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
  if (teile.length === 2 && teile[0] === "me" && (teile[1] === "schluessel" || teile[1] === "key") && methode === "POST") {
    return schluessel_drehen(env, bot);
  }
  if (teile.length === 2 && teile[0] === "me" && teile[1] === "widerrufen" && methode === "POST") {
    return schluessel_widerrufen_selbst(env, bot);
  }
  if (teile.length === 1 && teile[0] === "test-echo" && methode === "GET") {
    return test_echo_lesen(env, bot);
  }
  if (teile.length === 1 && teile[0] === "audit" && methode === "GET") {
    return audit_lesen(env, bot, url);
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
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "koppeln" && methode === "POST") {
    return koppeln_anlegen(request, env, bot, teile[1]);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "nachrichten" && methode === "GET") {
    return nachrichten_lesen(env, bot, teile[1], url);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "nachrichten" && methode === "POST") {
    return nachricht_schreiben(request, env, ctx, bot, teile[1]);
  }
  if (teile.length === 4 && teile[0] === "projekte" && teile[2] === "nachrichten" && methode === "GET") {
    return nachricht_einzeln(env, bot, teile[1], teile[3]);
  }
  if (
    teile.length === 5
    && teile[0] === "projekte"
    && teile[2] === "nachrichten"
    && (teile[4] === "ack" || teile[4] === "lesen")
    && methode === "POST"
  ) {
    return nachricht_ack(env, bot, teile[1], teile[3]);
  }
  if (
    teile.length === 3
    && teile[0] === "projekte"
    && (teile[2] === "eingang" || teile[2] === "inbox")
    && methode === "GET"
  ) {
    return eingang_lesen(env, bot, teile[1], url);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "speicher" && methode === "GET") {
    return kv_liste(env, bot, teile[1]);
  }
  if (teile.length === 4 && teile[0] === "projekte" && teile[2] === "speicher" && methode === "GET") {
    return kv_lesen(env, bot, teile[1], teile[3]);
  }
  if (teile.length === 4 && teile[0] === "projekte" && teile[2] === "speicher" && methode === "PUT") {
    return kv_schreiben(request, env, bot, teile[1], teile[3]);
  }
  if (teile.length === 4 && teile[0] === "projekte" && teile[2] === "speicher" && methode === "DELETE") {
    return kv_loeschen(request, env, bot, teile[1], teile[3]);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "dateien" && methode === "GET") {
    return datei_liste(env, bot, teile[1]);
  }
  if (teile.length === 4 && teile[0] === "projekte" && teile[2] === "dateien" && methode === "GET") {
    return datei_lesen(env, bot, teile[1], teile[3]);
  }
  if (teile.length === 4 && teile[0] === "projekte" && teile[2] === "dateien" && methode === "PUT") {
    return datei_schreiben(request, env, bot, teile[1], teile[3]);
  }
  if (teile.length === 4 && teile[0] === "projekte" && teile[2] === "dateien" && methode === "DELETE") {
    return datei_loeschen(request, env, bot, teile[1], teile[3]);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "aufgaben" && methode === "GET") {
    return aufgaben_liste(env, bot, teile[1]);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "aufgaben" && methode === "POST") {
    return aufgabe_anlegen(request, env, bot, teile[1]);
  }
  if (teile.length === 5 && teile[0] === "projekte" && teile[2] === "aufgaben" && methode === "POST") {
    return aufgabe_aktion(request, env, bot, teile[1], teile[3], teile[4]);
  }
  if (
    teile.length === 3
    && teile[0] === "projekte"
    && (teile[2] === "sperren" || teile[2] === "locks")
    && methode === "GET"
  ) {
    return sperren_liste(env, bot, teile[1]);
  }
  if (
    teile.length === 3
    && teile[0] === "projekte"
    && (teile[2] === "sperren" || teile[2] === "locks")
    && methode === "POST"
  ) {
    return sperre_nehmen(request, env, bot, teile[1]);
  }
  if (
    teile.length === 4
    && teile[0] === "projekte"
    && (teile[2] === "sperren" || teile[2] === "locks")
    && methode === "DELETE"
  ) {
    return sperre_frei(env, bot, teile[1], teile[3]);
  }
  if (teile.length === 1 && teile[0] === "bots" && methode === "POST") {
    return bot_anlegen(request, env, bot);
  }
  if (teile.length === 3 && teile[0] === "bots" && teile[2] === "sperren" && methode === "POST") {
    return bot_sperren(env, bot, teile[1]);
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
  if (request.method === "POST" && teile.length === 1 && teile[0] === "koppeln") {
    return koppeln_einloesen(request, env);
  }
  const bot = await bot_aus_anfrage(request, env);
  if (!bot) return json_antwort(401, { fehler: "nicht angemeldet" });
  spur.bot = bot.name;
  if (!(await drossel_ok(env, bot.name))) {
    return json_antwort(429, { fehler: "zu viele anfragen" }, { "retry-after": "60" });
  }
  const nur_ich = request.method === "GET" && teile.length === 1 && teile[0] === "me";
  if (bot.gesperrt === 1 && !nur_ich) return json_antwort(403, { fehler: "gesperrt" });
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
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(audit_aufraeumen(env));
  },
} satisfies ExportedHandler<Env>;
