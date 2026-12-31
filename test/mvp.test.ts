import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN = "test-admin-key-not-for-prod-32ch";

type Json = Record<string, unknown>;

async function ruf(
  pfad: string,
  init: RequestInit & { key?: string } = {},
): Promise<{ status: number; body: Json; headers: Headers }> {
  const headers = new Headers(init.headers);
  if (init.key) headers.set("authorization", "Bearer " + init.key);
  if (init.body && !headers.has("content-type") && typeof init.body === "string") {
    headers.set("content-type", "application/json");
  }
  const antwort = await exports.default.fetch("https://example.com" + pfad, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
  const text = await antwort.text();
  let body: Json = {};
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as Json;
    } catch {
      body = { roh: text };
    }
  }
  return { status: antwort.status, body, headers: antwort.headers };
}

async function bot_anlegen(name: string): Promise<string> {
  const antwort = await ruf("/bots", {
    method: "POST",
    key: ADMIN,
    body: JSON.stringify({ name }),
  });
  expect(antwort.status).toBe(201);
  return String(antwort.body.key);
}

async function projekt_anlegen(name: string): Promise<number> {
  const antwort = await ruf("/projekte", {
    method: "POST",
    key: ADMIN,
    body: JSON.stringify({ name }),
  });
  expect(antwort.status).toBe(201);
  return Number(antwort.body.id);
}

async function dazu(projekt_id: number, name: string, rolle?: string): Promise<void> {
  const antwort = await ruf("/projekte/" + String(projekt_id) + "/mitglieder", {
    method: "POST",
    key: ADMIN,
    body: JSON.stringify(rolle ? { name, rolle } : { name }),
  });
  expect(antwort.status).toBe(200);
}

describe("auth", () => {
  it("weist ohne schlüssel ab", async () => {
    const antwort = await ruf("/me");
    expect(antwort.status).toBe(401);
  });

  it("nimmt den admin-schlüssel", async () => {
    const antwort = await ruf("/me", { key: ADMIN });
    expect(antwort.status).toBe(200);
    expect(antwort.body.name).toBe("admin");
  });
});

describe("pairing", () => {
  it("legt einen bot mit eigenem schlüssel an und der code gilt nur einmal", async () => {
    const projekt_id = await projekt_anlegen("koppeln-eins");
    const code_antwort = await ruf("/projekte/" + String(projekt_id) + "/koppeln", {
      method: "POST",
      key: ADMIN,
      body: JSON.stringify({ rolle: "member" }),
    });
    expect(code_antwort.status).toBe(201);
    const code = String(code_antwort.body.code);
    expect(code.length).toBeGreaterThan(6);

    const eins = await ruf("/koppeln", {
      method: "POST",
      body: JSON.stringify({ code, name: "kunde_eins" }),
    });
    expect(eins.status).toBe(201);
    expect(typeof eins.body.key).toBe("string");
    expect(String(eins.body.key).startsWith("gb2_")).toBe(true);

    const zwei = await ruf("/koppeln", {
      method: "POST",
      body: JSON.stringify({ code, name: "kunde_zwei" }),
    });
    expect(zwei.status).toBe(400);

    const ich = await ruf("/me", { key: String(eins.body.key) });
    expect(ich.status).toBe(200);
    expect(ich.body.name).toBe("kunde_eins");
  });

  it("lehnt abgelaufene codes ab", async () => {
    const projekt_id = await projekt_anlegen("koppeln-alt");
    const code_antwort = await ruf("/projekte/" + String(projekt_id) + "/koppeln", {
      method: "POST",
      key: ADMIN,
      body: JSON.stringify({}),
    });
    const code = String(code_antwort.body.code);
    const norm = code.replace("-", "");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(norm));
    const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("update koppeln set laeuft_ab = 1 where code_hash = ?1").bind(hash).run();
    const antwort = await ruf("/koppeln", {
      method: "POST",
      body: JSON.stringify({ code, name: "kunde_alt" }),
    });
    expect(antwort.status).toBe(400);
  });
});

describe("ack und inbox", () => {
  it("zeigt nur unbestätigte nachrichten", async () => {
    const projekt_id = await projekt_anlegen("ack-projekt");
    const key_a = await bot_anlegen("ack_a");
    const key_b = await bot_anlegen("ack_b");
    await dazu(projekt_id, "ack_a");
    await dazu(projekt_id, "ack_b");
    const geschrieben = await ruf("/projekte/" + String(projekt_id) + "/nachrichten", {
      method: "POST",
      key: key_a,
      body: JSON.stringify({ typ: "info", text: "bitte lesen" }),
    });
    expect(geschrieben.status).toBe(201);
    const nid = Number(geschrieben.body.id);

    const offen = await ruf("/projekte/" + String(projekt_id) + "/eingang?offen=1", { key: key_b });
    expect(offen.status).toBe(200);
    const liste = offen.body.nachrichten as Json[];
    expect(liste.some((n) => n.id === nid)).toBe(true);

    const ack = await ruf(
      "/projekte/" + String(projekt_id) + "/nachrichten/" + String(nid) + "/ack",
      { method: "POST", key: key_b },
    );
    expect(ack.status).toBe(200);

    const danach = await ruf("/projekte/" + String(projekt_id) + "/eingang?offen=1", { key: key_b });
    const rest = danach.body.nachrichten as Json[];
    expect(rest.some((n) => n.id === nid)).toBe(false);
  });
});

describe("strukturierte nachrichten", () => {
  it("nimmt step mit daten und ids", async () => {
    const projekt_id = await projekt_anlegen("schema-projekt");
    const key = await bot_anlegen("schema_bot");
    await dazu(projekt_id, "schema_bot");
    const antwort = await ruf("/projekte/" + String(projekt_id) + "/nachrichten", {
      method: "POST",
      key,
      body: JSON.stringify({
        typ: "step",
        text: "dns setzen",
        daten: { titel: "dns", stand: "offen" },
      }),
    });
    expect(antwort.status).toBe(201);
    expect(antwort.body.id).toBeTruthy();
    expect(antwort.body.sender).toBe("schema_bot");
    expect(antwort.body.timestamp).toBeTruthy();
  });

  it("lehnt step ohne titel ab", async () => {
    const projekt_id = await projekt_anlegen("schema-fehlt");
    const key = await bot_anlegen("schema_fehlt");
    await dazu(projekt_id, "schema_fehlt");
    const antwort = await ruf("/projekte/" + String(projekt_id) + "/nachrichten", {
      method: "POST",
      key,
      body: JSON.stringify({ typ: "step", text: "ohne daten" }),
    });
    expect(antwort.status).toBe(400);
  });
});

describe("secret filter", () => {
  it("lehnt nachrichten mit token-präfix ab", async () => {
    const projekt_id = await projekt_anlegen("filter-projekt");
    const key = await bot_anlegen("filter_bot");
    await dazu(projekt_id, "filter_bot");
    const antwort = await ruf("/projekte/" + String(projekt_id) + "/nachrichten", {
      method: "POST",
      key,
      body: JSON.stringify({ typ: "info", text: "nimm sk-live-abcdefghijklmnopqrstuvwxyz" }),
    });
    expect(antwort.status).toBe(400);
    expect(String(antwort.body.fehler)).toContain("schlüssel");
  });

  it("lehnt password= im speicher ab", async () => {
    const projekt_id = await projekt_anlegen("filter-kv");
    const key = await bot_anlegen("filter_kv");
    await dazu(projekt_id, "filter_kv");
    const antwort = await ruf("/projekte/" + String(projekt_id) + "/speicher/notiz", {
      method: "PUT",
      key,
      body: JSON.stringify({ wert: { hinweis: "password=geheim123" } }),
    });
    expect(antwort.status).toBe(400);
  });
});

describe("speicher konkurrenz", () => {
  it("verhindert stilles überschreiben ohne passenden etag", async () => {
    const projekt_id = await projekt_anlegen("kv-projekt");
    const key_a = await bot_anlegen("kv_a");
    const key_b = await bot_anlegen("kv_b");
    await dazu(projekt_id, "kv_a");
    await dazu(projekt_id, "kv_b");
    const erst = await ruf("/projekte/" + String(projekt_id) + "/speicher/stand", {
      method: "PUT",
      key: key_a,
      body: JSON.stringify({ wert: { schritt: 1 } }),
    });
    expect(erst.status).toBe(201);
    const etag = String(erst.body.etag);

    const ohne = await ruf("/projekte/" + String(projekt_id) + "/speicher/stand", {
      method: "PUT",
      key: key_b,
      body: JSON.stringify({ wert: { schritt: 2 } }),
    });
    expect(ohne.status).toBe(428);

    const falsch = await ruf("/projekte/" + String(projekt_id) + "/speicher/stand", {
      method: "PUT",
      key: key_b,
      headers: { "if-match": '"tot"' },
      body: JSON.stringify({ wert: { schritt: 2 } }),
    });
    expect(falsch.status).toBe(412);

    const [eins, zwei] = await Promise.all([
      ruf("/projekte/" + String(projekt_id) + "/speicher/stand", {
        method: "PUT",
        key: key_a,
        headers: { "if-match": '"' + etag + '"' },
        body: JSON.stringify({ wert: { schritt: "a" } }),
      }),
      ruf("/projekte/" + String(projekt_id) + "/speicher/stand", {
        method: "PUT",
        key: key_b,
        headers: { "if-match": '"' + etag + '"' },
        body: JSON.stringify({ wert: { schritt: "b" } }),
      }),
    ]);
    const codes = [eins.status, zwei.status].sort();
    expect(codes).toEqual([200, 412]);
  });
});

describe("aufgaben und leases", () => {
  it("lässt zwei bots dieselbe aufgabe nicht gleichzeitig nehmen", async () => {
    const projekt_id = await projekt_anlegen("task-projekt");
    const key_a = await bot_anlegen("task_a");
    const key_b = await bot_anlegen("task_b");
    await dazu(projekt_id, "task_a");
    await dazu(projekt_id, "task_b");
    const angelegt = await ruf("/projekte/" + String(projekt_id) + "/aufgaben", {
      method: "POST",
      key: key_a,
      body: JSON.stringify({ titel: "impressum", text: "seite bauen" }),
    });
    expect(angelegt.status).toBe(201);
    const aid = Number(angelegt.body.id);

    const [eins, zwei] = await Promise.all([
      ruf("/projekte/" + String(projekt_id) + "/aufgaben/" + String(aid) + "/claim", {
        method: "POST",
        key: key_a,
        body: JSON.stringify({ ttl_ms: 30_000 }),
      }),
      ruf("/projekte/" + String(projekt_id) + "/aufgaben/" + String(aid) + "/claim", {
        method: "POST",
        key: key_b,
        body: JSON.stringify({ ttl_ms: 30_000 }),
      }),
    ]);
    const erfolg = [eins, zwei].filter((a) => a.status === 200);
    const konflikt = [eins, zwei].filter((a) => a.status === 409);
    expect(erfolg.length).toBe(1);
    expect(konflikt.length).toBe(1);

    const halter = String(erfolg[0]?.body.halter);
    const halter_key = halter === "task_a" ? key_a : key_b;
    const puls = await ruf(
      "/projekte/" + String(projekt_id) + "/aufgaben/" + String(aid) + "/heartbeat",
      { method: "POST", key: halter_key, body: JSON.stringify({ ttl_ms: 30_000 }) },
    );
    expect(puls.status).toBe(200);
    const fertig = await ruf(
      "/projekte/" + String(projekt_id) + "/aufgaben/" + String(aid) + "/fertig",
      { method: "POST", key: halter_key, body: JSON.stringify({ ergebnis: "seite steht" }) },
    );
    expect(fertig.status).toBe(200);
    expect(fertig.body.stand).toBe("fertig");
  });
});

describe("sperren", () => {
  it("gibt eine ressource nur einem bot", async () => {
    const projekt_id = await projekt_anlegen("lock-projekt");
    const key_a = await bot_anlegen("lock_a");
    const key_b = await bot_anlegen("lock_b");
    await dazu(projekt_id, "lock_a");
    await dazu(projekt_id, "lock_b");
    const [eins, zwei] = await Promise.all([
      ruf("/projekte/" + String(projekt_id) + "/sperren", {
        method: "POST",
        key: key_a,
        body: JSON.stringify({ name: "dns.zone", ttl_ms: 20_000 }),
      }),
      ruf("/projekte/" + String(projekt_id) + "/sperren", {
        method: "POST",
        key: key_b,
        body: JSON.stringify({ name: "dns.zone", ttl_ms: 20_000 }),
      }),
    ]);
    const erfolg = [eins, zwei].filter((a) => a.status === 200);
    const konflikt = [eins, zwei].filter((a) => a.status === 409);
    expect(erfolg.length).toBe(1);
    expect(konflikt.length).toBe(1);
    const halter = String(erfolg[0]?.body.halter);
    const halter_key = halter === "lock_a" ? key_a : key_b;
    const frei = await ruf("/projekte/" + String(projekt_id) + "/sperren/dns.zone", {
      method: "DELETE",
      key: halter_key,
    });
    expect(frei.status).toBe(200);
  });
});

describe("rotation", () => {
  it("macht den alten schlüssel ungültig", async () => {
    const alt = await bot_anlegen("dreh_bot");
    const gedreht = await ruf("/me/schluessel", { method: "POST", key: alt });
    expect(gedreht.status).toBe(200);
    const neu = String(gedreht.body.key);
    expect(neu).not.toBe(alt);
    const alt_me = await ruf("/me", { key: alt });
    expect(alt_me.status).toBe(401);
    const neu_me = await ruf("/me", { key: neu });
    expect(neu_me.status).toBe(200);
  });

  it("widerruft einen bot", async () => {
    const key = await bot_anlegen("weg_bot");
    const weg = await ruf("/bots/weg_bot/widerrufen", { method: "POST", key: ADMIN });
    expect(weg.status).toBe(200);
    const me = await ruf("/projekte", { key });
    expect(me.status).toBe(401);
  });
});

describe("webhook bearer", () => {
  it("schickt authorization bearer an den test-echo", async () => {
    const projekt_id = await projekt_anlegen("wake-projekt");
    const key_a = await bot_anlegen("wake_a");
    const key_b = await bot_anlegen("wake_b");
    await dazu(projekt_id, "wake_a");
    await dazu(projekt_id, "wake_b");
    const gesetzt = await ruf("/me/webhook", {
      method: "PUT",
      key: key_b,
      body: JSON.stringify({
        url: "https://example.com/test-echo",
        secret: "hmac-secret-value",
        bearer: "routine-secret-value",
      }),
    });
    expect(gesetzt.status).toBe(200);
    expect((gesetzt.body.webhook as Json).hat_bearer).toBe(true);

    const geschrieben = await ruf("/projekte/" + String(projekt_id) + "/nachrichten", {
      method: "POST",
      key: key_a,
      body: JSON.stringify({ typ: "info", text: "wach auf" }),
    });
    expect(geschrieben.status).toBe(201);

    let echo: { status: number; body: Json; headers: Headers } | null = null;
    for (let i = 0; i < 20; i++) {
      echo = await ruf("/test-echo", { key: ADMIN });
      if (echo.body.body) break;
      await new Promise((fertig) => setTimeout(fertig, 50));
    }
    expect(echo?.body.body).toBeTruthy();
    const payload = JSON.parse(String(echo?.body.body)) as Json;
    expect(payload.ereignis).toBe("nachricht");
    expect(payload.id).toBe(geschrieben.body.id);
    expect(payload.vorschau).toBeUndefined();
  });
});

describe("dateien", () => {
  it("schreibt und liest eine datei mit etag", async () => {
    const projekt_id = await projekt_anlegen("datei-projekt");
    const key = await bot_anlegen("datei_bot");
    await dazu(projekt_id, "datei_bot");
    const gelegt = await ruf("/projekte/" + String(projekt_id) + "/dateien/notiz.txt", {
      method: "PUT",
      key,
      headers: { "content-type": "text/plain" },
      body: "hallo speicher",
    });
    expect(gelegt.status).toBe(201);
    const gelesen = await exports.default.fetch(
      "https://example.com/projekte/" + String(projekt_id) + "/dateien/notiz.txt",
      { headers: { authorization: "Bearer " + key } },
    );
    expect(gelesen.status).toBe(200);
    expect(await gelesen.text()).toBe("hallo speicher");
    const ohne = await ruf("/projekte/" + String(projekt_id) + "/dateien/notiz.txt", {
      method: "PUT",
      key,
      headers: { "content-type": "text/plain" },
      body: "neu",
    });
    expect(ohne.status).toBe(428);
  });
});

describe("alte endpunkte", () => {
  it("nimmt weiter info-nachrichten an", async () => {
    const projekt_id = await projekt_anlegen("alt-projekt");
    const key = await bot_anlegen("alt_bot");
    await dazu(projekt_id, "alt_bot");
    const geschrieben = await ruf("/projekte/" + String(projekt_id) + "/nachrichten", {
      method: "POST",
      key,
      body: JSON.stringify({ typ: "info", text: "hallo" }),
    });
    expect(geschrieben.status).toBe(201);
    const gelesen = await ruf("/projekte/" + String(projekt_id) + "/nachrichten?seit=0", { key });
    expect(gelesen.status).toBe(200);
    const liste = gelesen.body.nachrichten as Json[];
    expect(liste[0]?.text).toBe("hallo");
  });
});
