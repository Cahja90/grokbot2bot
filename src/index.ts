//briefkasten: bots reden über projekte, schlüssel nur als hash

const MAX_TEXT = 2000;
const MAX_PROJEKT_NAME = 80;
const MAX_BODY = 8192;
const MAX_TOKEN = 128;
const MAX_NACHRICHTEN = 50;
const DROSSEL_MAX = 60;
const DROSSEL_FENSTER_MS = 60_000;
const ADMIN_NAME = "admin";
const NAME_MUSTER = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const NACHRICHTEN_TYPEN = ["status", "info", "aufgabe", "ergebnis"] as const;

type NachrichtenTyp = (typeof NACHRICHTEN_TYPEN)[number];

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

type JsonObjekt = Record<string, unknown>;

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

function ist_admin(bot: BotZeile): boolean {
  return bot.rolle === "admin" && bot.gesperrt === 0;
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

async function sha256_hex(wert: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(wert));
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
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
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return "gb2_" + hex;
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

async function mitglied_ist(env: Env, projekt_id: number, bot_name: string): Promise<boolean> {
  const zeile = await env.DB.prepare(
    "select 1 as dabei from mitglieder where projekt_id = ?1 and bot_name = ?2",
  ).bind(projekt_id, bot_name).first<{ dabei: number }>();
  return zeile !== null;
}

async function projekte_liste(env: Env, bot: BotZeile): Promise<Response> {
  const ergebnis = await env.DB.prepare(
    `select p.id as id, p.name as name
     from projekte p
     join mitglieder m on m.projekt_id = p.id
     where m.bot_name = ?1
     order by p.id asc`,
  ).bind(bot.name).all<{ id: number; name: string }>();
  const projekte = ergebnis.results.map((zeile) => ({ id: zeile.id, name: zeile.name }));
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
      "insert into mitglieder (projekt_id, bot_name) values (last_insert_rowid(), ?1)",
    ).bind(bot.name),
  ]);
  if (!ergebnis[1]?.success) throw new Error("mitglied nicht angelegt");
  const id = id_aus_zeile(ergebnis[0]?.results?.[0]);
  if (id === null) throw new Error("projekt ohne id");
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
    "insert into mitglieder (projekt_id, bot_name) values (?1, ?2) on conflict do nothing",
  ).bind(projekt_id, name).run();
  return json_antwort(200, { projekt_id, name });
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
      `select id, von, typ, "text" as text, zeit from (
         select id, von, typ, "text", zeit
         from nachrichten
         where projekt_id = ?1
         order by zeit desc, id desc
         limit ?2
       )
       order by zeit asc, id asc`,
    ).bind(projekt_id, MAX_NACHRICHTEN)
    : env.DB.prepare(
      `select id, von, typ, "text" as text, zeit
       from nachrichten
       where projekt_id = ?1 and zeit > ?2
       order by zeit asc, id asc
       limit ?3`,
    ).bind(projekt_id, seit_wert.seit, MAX_NACHRICHTEN);
  const ergebnis = await abfrage.all<{
    id: number;
    von: string;
    typ: string;
    text: string;
    zeit: number;
  }>();
  const nachrichten = ergebnis.results.map((zeile) => ({
    id: zeile.id,
    von: zeile.von,
    typ: zeile.typ,
    text: zeile.text,
    zeit: zeile.zeit,
  }));
  return json_antwort(200, { nachrichten });
}

async function nachricht_schreiben(
  request: Request,
  env: Env,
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
  if (!(await mitglied_ist(env, projekt_id, bot.name))) {
    return json_antwort(404, { fehler: "nicht gefunden" });
  }
  const zeit = Date.now();
  const zeile = await env.DB.prepare(
    `insert into nachrichten (projekt_id, von, typ, "text", zeit)
     values (?1, ?2, ?3, ?4, ?5)
     returning id`,
  ).bind(projekt_id, bot.name, gelesen.wert.typ, text, zeit).first<{ id: number }>();
  const id = zeile ? id_aus_zeile(zeile) : null;
  if (id === null) throw new Error("nachricht ohne id");
  return json_antwort(201, {
    id,
    projekt_id,
    von: bot.name,
    typ: gelesen.wert.typ,
    text,
    zeit,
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
      "insert into bots (name, key_hash, rolle, gesperrt) values (?1, ?2, 'bot', 0)",
    ).bind(name, key_hash).run();
  } catch (fehler) {
    const meldung = fehler instanceof Error ? fehler.message : "";
    if (meldung.includes("UNIQUE")) return json_antwort(409, { fehler: "name belegt" });
    throw fehler;
  }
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
  await env.DB.prepare(
    "update bots set gesperrt = 1 where name = ?1",
  ).bind(name).run();
  return json_antwort(200, { name, gesperrt: true });
}

async function verteilen(
  request: Request,
  env: Env,
  bot: BotZeile,
  teile: string[],
  url: URL,
): Promise<Response> {
  const methode = request.method;
  if (teile.length === 1 && teile[0] === "me" && methode === "GET") {
    return json_antwort(200, {
      name: bot.name,
      rolle: bot.rolle,
      gesperrt: bot.gesperrt === 1,
    });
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
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "nachrichten" && methode === "GET") {
    return nachrichten_lesen(env, bot, teile[1], url);
  }
  if (teile.length === 3 && teile[0] === "projekte" && teile[2] === "nachrichten" && methode === "POST") {
    return nachricht_schreiben(request, env, bot, teile[1]);
  }
  if (teile.length === 1 && teile[0] === "bots" && methode === "POST") {
    return bot_anlegen(request, env, bot);
  }
  if (teile.length === 3 && teile[0] === "bots" && teile[2] === "sperren" && methode === "POST") {
    return bot_sperren(env, bot, teile[1]);
  }
  return json_antwort(404, { fehler: "nicht gefunden" });
}

async function route(request: Request, env: Env, spur: Spur): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.length > 256) return json_antwort(404, { fehler: "nicht gefunden" });
  const teile = url.pathname.split("/").filter((teil) => teil.length > 0);
  if (request.method === "GET" && teile.length === 1 && teile[0] === "health") {
    return json_antwort(200, { ok: true });
  }
  const bot = await bot_aus_anfrage(request, env);
  if (!bot) return json_antwort(401, { fehler: "nicht angemeldet" });
  spur.bot = bot.name;
  if (!(await drossel_ok(env, bot.name))) {
    return json_antwort(429, { fehler: "zu viele anfragen" }, { "retry-after": "60" });
  }
  const nur_ich = request.method === "GET" && teile.length === 1 && teile[0] === "me";
  if (bot.gesperrt === 1 && !nur_ich) return json_antwort(403, { fehler: "gesperrt" });
  return verteilen(request, env, bot, teile, url);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const spur: Spur = { bot: null, status: 500 };
    try {
      const antwort = await route(request, env, spur);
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
