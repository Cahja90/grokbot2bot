import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  als_admin,
  als_bot,
  einmal_name,
  json_ruf,
} from "./hilfe";

async function projekt_mit_bot(): Promise<{
  projekt_id: number;
  bot_name: string;
  bot_key: string;
}> {
  const bot_name = einmal_name("helfer");
  const bot = await als_admin("/bots", "POST", { name: bot_name });
  expect(bot.status).toBe(201);
  const bot_key = String(bot.body.key);
  const projekt = await als_admin("/projekte", "POST", { name: einmal_name("proj") });
  expect(projekt.status).toBe(201);
  const projekt_id = Number(projekt.body.id);
  const dabei = await als_admin("/projekte/" + String(projekt_id) + "/mitglieder", "POST", {
    name: bot_name,
  });
  expect(dabei.status).toBe(200);
  return { projekt_id, bot_name, bot_key };
}

describe("auth", () => {
  it("health bleibt offen", async () => {
    const antwort = await json_ruf("/health");
    expect(antwort.status).toBe(200);
    expect(antwort.body.ok).toBe(true);
  });

  it("ohne schlüssel 401", async () => {
    const antwort = await json_ruf("/me");
    expect(antwort.status).toBe(401);
  });

  it("falscher schlüssel 401", async () => {
    const antwort = await als_bot("falscher_schluessel_xx", "/me", "GET");
    expect(antwort.status).toBe(401);
  });

  it("admin kommt rein", async () => {
    const antwort = await als_admin("/me", "GET");
    expect(antwort.status).toBe(200);
    expect(antwort.body.name).toBe("admin");
  });
});

describe("pairing", () => {
  it("inhaber erzeugt code, kunde löst ein, schlüssel nur einmal", async () => {
    const projekt = await als_admin("/projekte", "POST", { name: einmal_name("zilke") });
    const projekt_id = Number(projekt.body.id);
    const kunde = einmal_name("imkerei");
    const code_antwort = await als_admin(
      "/projekte/" + String(projekt_id) + "/kopplung",
      "POST",
      { name: kunde },
    );
    expect(code_antwort.status).toBe(201);
    const code = String(code_antwort.body.code);
    expect(code.length).toBeGreaterThan(6);

    const einloesen = await json_ruf("/kopplung", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": einmal_name("ip"),
      },
      body: JSON.stringify({ code }),
    });
    expect(einloesen.status).toBe(201);
    expect(einloesen.body.name).toBe(kunde);
    const key = String(einloesen.body.key);
    expect(key.startsWith("gb2_")).toBe(true);

    const me = await als_bot(key, "/me", "GET");
    expect(me.status).toBe(200);
    expect(me.body.name).toBe(kunde);

    const nochmal = await json_ruf("/kopplung", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": einmal_name("ip"),
      },
      body: JSON.stringify({ code }),
    });
    expect(nochmal.status).toBe(400);
  });

  it("abgelaufener code geht nicht", async () => {
    const projekt = await als_admin("/projekte", "POST", { name: einmal_name("alt") });
    const projekt_id = Number(projekt.body.id);
    const kunde = einmal_name("spaet");
    const code_antwort = await als_admin(
      "/projekte/" + String(projekt_id) + "/kopplung",
      "POST",
      { name: kunde },
    );
    const code = String(code_antwort.body.code);
    await env.DB.prepare(
      "update kopplung set laeuft_ab = ?1 where bot_name = ?2",
    ).bind(Date.now() - 1000, kunde).run();
    const einloesen = await json_ruf("/kopplung", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": einmal_name("ip"),
      },
      body: JSON.stringify({ code }),
    });
    expect(einloesen.status).toBe(400);
  });

  it("normaler bot darf keinen code erzeugen", async () => {
    const stand = await projekt_mit_bot();
    const antwort = await als_bot(
      stand.bot_key,
      "/projekte/" + String(stand.projekt_id) + "/kopplung",
      "POST",
      { name: einmal_name("fremd") },
    );
    expect(antwort.status).toBe(403);
  });
});

describe("ack und inbox", () => {
  it("unbestätigte nachricht steht in der inbox und verschwindet nach ack", async () => {
    const stand = await projekt_mit_bot();
    const geschrieben = await als_admin(
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "question", text: "welche domain?", daten: {} },
    );
    expect(geschrieben.status).toBe(201);
    const nachricht_id = Number(geschrieben.body.id);

    const inbox = await als_bot(stand.bot_key, "/inbox", "GET");
    expect(inbox.status).toBe(200);
    const liste = inbox.body.nachrichten as Array<{ id: number }>;
    expect(liste.some((n) => n.id === nachricht_id)).toBe(true);

    const ack = await als_bot(
      stand.bot_key,
      "/nachrichten/" + String(nachricht_id) + "/ack",
      "POST",
      { status: "gelesen" },
    );
    expect(ack.status).toBe(200);
    expect(ack.body.status).toBe("gelesen");

    const danach = await als_bot(stand.bot_key, "/inbox", "GET");
    const rest = danach.body.nachrichten as Array<{ id: number }>;
    expect(rest.some((n) => n.id === nachricht_id)).toBe(false);
  });
});

describe("strukturierte nachrichten", () => {
  it("nimmt step question answer status und file metadaten", async () => {
    const stand = await projekt_mit_bot();
    const step = await als_admin(
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "step", text: "dns setzen", daten: { schritt: 1, gesamt: 4 } },
    );
    expect(step.status).toBe(201);
    expect(step.body.schema).toBe(1);

    const frage = await als_bot(
      stand.bot_key,
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "question", text: "welche farbe?" },
    );
    expect(frage.status).toBe(201);

    const antwort = await als_admin(
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "answer", text: "blau", daten: { bezug: frage.body.id } },
    );
    expect(antwort.status).toBe(201);

    const status = await als_bot(
      stand.bot_key,
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "status", text: "warte auf freigabe", daten: { zustand: "wartet" } },
    );
    expect(status.status).toBe(201);

    const datei = await als_admin(
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "file", text: "logo folgt", daten: { name: "logo.png", mime: "image/png" } },
    );
    expect(datei.status).toBe(201);
  });

  it("alte typen bleiben gültig", async () => {
    const stand = await projekt_mit_bot();
    const alt = await als_bot(
      stand.bot_key,
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "info", text: "hallo" },
    );
    expect(alt.status).toBe(201);
  });

  it("lehnt dateiinhalt ab", async () => {
    const stand = await projekt_mit_bot();
    const datei = await als_admin(
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "file", text: "logo", daten: { name: "logo.png", inhalt: "aaaa" } },
    );
    expect(datei.status).toBe(400);
  });
});

describe("secret filter", () => {
  it("lehnt nachricht mit token ab", async () => {
    const stand = await projekt_mit_bot();
    const antwort = await als_bot(
      stand.bot_key,
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "info", text: "password=supergeheim" },
    );
    expect(antwort.status).toBe(400);
    expect(antwort.body.fehler).toBe("geheimnis erkannt");
  });
});

describe("rotation und widerruf", () => {
  it("alter schlüssel gilt nach rotation nicht mehr", async () => {
    const stand = await projekt_mit_bot();
    const rotiert = await als_bot(stand.bot_key, "/me/schluessel", "POST");
    expect(rotiert.status).toBe(200);
    const neu = String(rotiert.body.key);
    const alt = await als_bot(stand.bot_key, "/me", "GET");
    expect(alt.status).toBe(401);
    const jetzt = await als_bot(neu, "/me", "GET");
    expect(jetzt.status).toBe(200);
  });

  it("widerruf macht den schlüssel tot", async () => {
    const stand = await projekt_mit_bot();
    const weg = await als_admin("/bots/" + stand.bot_name + "/widerrufen", "POST");
    expect(weg.status).toBe(200);
    const me = await als_bot(stand.bot_key, "/me", "GET");
    expect(me.status).toBe(401);
  });
});

describe("webhook bearer", () => {
  it("weckt mit bearer und hmac, payload bleibt klein", async () => {
    const stand = await projekt_mit_bot();
    const gesetzt = await als_bot(stand.bot_key, "/me/webhook", "PUT", {
      url: "https://grokbot2bot.test/test-echo",
      secret: "hmac_secret_fuer_test",
      bearer: "routine_bearer_fuer_test",
    });
    expect(gesetzt.status).toBe(200);
    const webhook = gesetzt.body.webhook as Record<string, unknown>;
    expect(webhook.hat_secret).toBe(true);
    expect(webhook.hat_bearer).toBe(true);

    const geschrieben = await als_admin(
      "/projekte/" + String(stand.projekt_id) + "/nachrichten",
      "POST",
      { typ: "status", text: "bitte lesen" },
    );
    expect(geschrieben.status).toBe(201);

    const echo = await als_admin("/test-echo", "GET");
    expect(echo.status).toBe(200);
    expect(echo.body.hat_bearer).toBe(true);
    expect(typeof echo.body.signatur).toBe("string");
    const payload = JSON.parse(String(echo.body.body)) as Record<string, unknown>;
    expect(payload.nachricht_id).toBe(geschrieben.body.id);
    expect(payload.typ).toBe("status");
    expect(payload.projekt).toBe(stand.projekt_id);
    expect(payload.vorschau).toBeUndefined();
  });
});

describe("audit", () => {
  it("admin sieht einträge", async () => {
    await als_admin("/bots", "POST", { name: einmal_name("auditbot") });
    const liste = await als_admin("/audit?seit=0", "GET");
    expect(liste.status).toBe(200);
    const eintraege = liste.body.audit as Array<{ aktion: string }>;
    expect(eintraege.some((e) => e.aktion === "bot_anlegen")).toBe(true);
    expect(liste.body.tage).toBe(90);
  });
});

describe("alte endpunkte", () => {
  it("sperren bleibt erhalten", async () => {
    const name = einmal_name("sperr");
    const bot = await als_admin("/bots", "POST", { name });
    const key = String(bot.body.key);
    const gesperrt = await als_admin("/bots/" + name + "/sperren", "POST");
    expect(gesperrt.status).toBe(200);
    const me = await als_bot(key, "/projekte", "GET");
    expect(me.status).toBe(403);
    const ich = await als_bot(key, "/me", "GET");
    expect(ich.status).toBe(200);
  });
});
