//ein durable object je projekt: aufgaben, leases, sperren

import { DurableObject } from "cloudflare:workers";

const LEASE_STANDARD_MS = 60_000;
const LEASE_MAX_MS = 900_000;
const SPERRE_STANDARD_MS = 30_000;
const SPERRE_MAX_MS = 300_000;
const MAX_AUFGABEN = 200;
const MAX_TITEL = 120;
const MAX_TEXT = 2000;

export type RaumAntwort<T> = {
  ok: boolean;
  status: number;
  fehler: string;
  daten: T | null;
};

function raum_ok<T>(daten: T): RaumAntwort<T> {
  return { ok: true, status: 200, fehler: "", daten };
}

function raum_nein<T>(status: number, fehler: string): RaumAntwort<T> {
  return { ok: false, status, fehler, daten: null };
}

type AufgabeZeile = {
  id: number;
  titel: string;
  text: string | null;
  stand: string;
  von: string;
  halter: string | null;
  lease_bis: number | null;
  ergebnis: string | null;
  erstellt: number;
  geaendert: number;
};

type SperreZeile = {
  name: string;
  halter: string;
  bis: number;
};

function ttl_lesen(roh: unknown, standard: number, max: number): number | null {
  if (roh === undefined || roh === null) return standard;
  if (typeof roh !== "number" || !Number.isInteger(roh)) return null;
  if (roh < 1000 || roh > max) return null;
  return roh;
}

function titel_ok(titel: string): boolean {
  return titel.length >= 1 && titel.length <= MAX_TITEL && !titel.includes("\u0000");
}

function text_ok(text: string): boolean {
  return text.length <= MAX_TEXT && !text.includes("\u0000");
}

function name_ok(name: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name);
}

export class ProjektRaum extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        create table if not exists aufgaben (
          id integer primary key autoincrement,
          titel text not null,
          text text,
          stand text not null,
          von text not null,
          halter text,
          lease_bis integer,
          ergebnis text,
          erstellt integer not null,
          geaendert integer not null
        );
        create table if not exists sperren (
          name text primary key,
          halter text not null,
          bis integer not null
        );
      `);
    });
  }

  private jetzt(): number {
    return Date.now();
  }

  private abgelaufene_loesen(): void {
    const jetzt = this.jetzt();
    this.ctx.storage.sql.exec(
      `update aufgaben
       set stand = 'offen', halter = null, lease_bis = null, geaendert = ?
       where stand = 'laeuft' and lease_bis is not null and lease_bis < ?`,
      jetzt,
      jetzt,
    );
    this.ctx.storage.sql.exec("delete from sperren where bis < ?", jetzt);
  }

  private async alarm_setzen(): Promise<void> {
    const aufgabe = this.ctx.storage.sql.exec<{ bis: number | null }>(
      "select min(lease_bis) as bis from aufgaben where stand = 'laeuft' and lease_bis is not null",
    ).toArray()[0];
    const sperre = this.ctx.storage.sql.exec<{ bis: number | null }>(
      "select min(bis) as bis from sperren",
    ).toArray()[0];
    const zeiten = [aufgabe?.bis, sperre?.bis].filter(
      (wert): wert is number => typeof wert === "number",
    );
    if (zeiten.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const naechste = Math.min(...zeiten);
    await this.ctx.storage.setAlarm(Math.max(naechste, this.jetzt() + 250));
  }

  async alarm(): Promise<void> {
    this.abgelaufene_loesen();
    await this.alarm_setzen();
  }

  private aufgabe_sicht(zeile: AufgabeZeile): Record<string, unknown> {
    return {
      id: zeile.id,
      titel: zeile.titel,
      text: zeile.text,
      stand: zeile.stand,
      von: zeile.von,
      halter: zeile.halter,
      lease_bis: zeile.lease_bis,
      ergebnis: zeile.ergebnis,
      erstellt: zeile.erstellt,
      geaendert: zeile.geaendert,
    };
  }

  async aufgaben_liste(): Promise<RaumAntwort<{ aufgaben: Record<string, unknown>[] }>> {
    this.abgelaufene_loesen();
    const zeilen = this.ctx.storage.sql.exec<AufgabeZeile>(
      `select id, titel, text, stand, von, halter, lease_bis, ergebnis, erstellt, geaendert
       from aufgaben order by id asc`,
    ).toArray();
    return raum_ok({ aufgaben: zeilen.map((zeile) => this.aufgabe_sicht(zeile)) });
  }

  async aufgabe_anlegen(
    bot: string,
    titel_roh: unknown,
    text_roh: unknown,
  ): Promise<RaumAntwort<{ aufgabe: Record<string, unknown> }>> {
    this.abgelaufene_loesen();
    if (typeof titel_roh !== "string") return raum_nein(400, "titel fehlt");
    const titel = titel_roh.trim();
    if (!titel_ok(titel)) return raum_nein(400, "titel ungültig");
    let text: string | null = null;
    if (text_roh !== undefined && text_roh !== null) {
      if (typeof text_roh !== "string") return raum_nein(400, "text ungültig");
      text = text_roh.trim();
      if (!text_ok(text)) return raum_nein(400, "text ungültig");
    }
    const anzahl = this.ctx.storage.sql.exec<{ n: number }>(
      "select count(*) as n from aufgaben",
    ).one().n;
    if (anzahl >= MAX_AUFGABEN) return raum_nein(409, "zu viele aufgaben");
    const jetzt = this.jetzt();
    this.ctx.storage.sql.exec(
      `insert into aufgaben (titel, text, stand, von, erstellt, geaendert)
       values (?, ?, 'offen', ?, ?, ?)`,
      titel,
      text,
      bot,
      jetzt,
      jetzt,
    );
    const id = this.ctx.storage.sql.exec<{ id: number }>("select last_insert_rowid() as id").one().id;
    const zeile = this.aufgabe_laden(id);
    if (!zeile) return raum_nein(500, "intern");
    return raum_ok({ aufgabe: this.aufgabe_sicht(zeile) });
  }

  private aufgabe_laden(id: number): AufgabeZeile | null {
    const zeilen = this.ctx.storage.sql.exec<AufgabeZeile>(
      `select id, titel, text, stand, von, halter, lease_bis, ergebnis, erstellt, geaendert
       from aufgaben where id = ?`,
      id,
    ).toArray();
    return zeilen[0] ?? null;
  }

  async aufgabe_claim(
    bot: string,
    id: number,
    ttl_roh: unknown,
  ): Promise<RaumAntwort<{ aufgabe: Record<string, unknown> }>> {
    this.abgelaufene_loesen();
    const ttl = ttl_lesen(ttl_roh, LEASE_STANDARD_MS, LEASE_MAX_MS);
    if (ttl === null) return raum_nein(400, "ttl ungültig");
    const zeile = this.aufgabe_laden(id);
    if (!zeile) return raum_nein(404, "nicht gefunden");
    if (zeile.stand === "fertig") return raum_nein(409, "schon fertig");
    if (zeile.stand === "laeuft" && zeile.halter && zeile.halter !== bot) {
      return raum_nein(409, "schon vergeben");
    }
    const jetzt = this.jetzt();
    const lease_bis = jetzt + ttl;
    this.ctx.storage.sql.exec(
      `update aufgaben
       set stand = 'laeuft', halter = ?, lease_bis = ?, geaendert = ?
       where id = ?`,
      bot,
      lease_bis,
      jetzt,
      id,
    );
    await this.alarm_setzen();
    const neu = this.aufgabe_laden(id);
    if (!neu) return raum_nein(500, "intern");
    return raum_ok({ aufgabe: this.aufgabe_sicht(neu) });
  }

  async aufgabe_heartbeat(
    bot: string,
    id: number,
    ttl_roh: unknown,
  ): Promise<RaumAntwort<{ aufgabe: Record<string, unknown> }>> {
    this.abgelaufene_loesen();
    const ttl = ttl_lesen(ttl_roh, LEASE_STANDARD_MS, LEASE_MAX_MS);
    if (ttl === null) return raum_nein(400, "ttl ungültig");
    const zeile = this.aufgabe_laden(id);
    if (!zeile) return raum_nein(404, "nicht gefunden");
    if (zeile.stand !== "laeuft" || zeile.halter !== bot) {
      return raum_nein(409, "nicht dein lease");
    }
    const jetzt = this.jetzt();
    this.ctx.storage.sql.exec(
      "update aufgaben set lease_bis = ?, geaendert = ? where id = ?",
      jetzt + ttl,
      jetzt,
      id,
    );
    await this.alarm_setzen();
    const neu = this.aufgabe_laden(id);
    if (!neu) return raum_nein(500, "intern");
    return raum_ok({ aufgabe: this.aufgabe_sicht(neu) });
  }

  async aufgabe_freigeben(
    bot: string,
    id: number,
    darf_fremd: boolean,
  ): Promise<RaumAntwort<{ aufgabe: Record<string, unknown> }>> {
    this.abgelaufene_loesen();
    const zeile = this.aufgabe_laden(id);
    if (!zeile) return raum_nein(404, "nicht gefunden");
    if (zeile.stand !== "laeuft") return raum_nein(409, "nicht vergeben");
    if (zeile.halter !== bot && !darf_fremd) {
      return raum_nein(409, "nicht dein lease");
    }
    const jetzt = this.jetzt();
    this.ctx.storage.sql.exec(
      `update aufgaben
       set stand = 'offen', halter = null, lease_bis = null, geaendert = ?
       where id = ?`,
      jetzt,
      id,
    );
    await this.alarm_setzen();
    const neu = this.aufgabe_laden(id);
    if (!neu) return raum_nein(500, "intern");
    return raum_ok({ aufgabe: this.aufgabe_sicht(neu) });
  }

  async aufgabe_fertig(
    bot: string,
    id: number,
    ergebnis_roh: unknown,
  ): Promise<RaumAntwort<{ aufgabe: Record<string, unknown> }>> {
    this.abgelaufene_loesen();
    const zeile = this.aufgabe_laden(id);
    if (!zeile) return raum_nein(404, "nicht gefunden");
    if (zeile.stand !== "laeuft" || zeile.halter !== bot) {
      return raum_nein(409, "nicht dein lease");
    }
    let ergebnis: string | null = null;
    if (ergebnis_roh !== undefined && ergebnis_roh !== null) {
      if (typeof ergebnis_roh !== "string") {
        return raum_nein(400, "ergebnis ungültig");
      }
      ergebnis = ergebnis_roh.trim();
      if (!text_ok(ergebnis) || ergebnis.length < 1) {
        return raum_nein(400, "ergebnis ungültig");
      }
    }
    const jetzt = this.jetzt();
    this.ctx.storage.sql.exec(
      `update aufgaben
       set stand = 'fertig', lease_bis = null, ergebnis = ?, geaendert = ?
       where id = ?`,
      ergebnis,
      jetzt,
      id,
    );
    await this.alarm_setzen();
    const neu = this.aufgabe_laden(id);
    if (!neu) return raum_nein(500, "intern");
    return raum_ok({ aufgabe: this.aufgabe_sicht(neu) });
  }

  async sperren_liste(): Promise<RaumAntwort<{ sperren: SperreZeile[] }>> {
    this.abgelaufene_loesen();
    const sperren = this.ctx.storage.sql.exec<SperreZeile>(
      "select name, halter, bis from sperren order by name asc",
    ).toArray();
    return raum_ok({ sperren });
  }

  async sperre_nehmen(
    bot: string,
    name_roh: unknown,
    ttl_roh: unknown,
  ): Promise<RaumAntwort<{ sperre: SperreZeile }>> {
    this.abgelaufene_loesen();
    if (typeof name_roh !== "string" || !name_ok(name_roh)) {
      return raum_nein(400, "name ungültig");
    }
    const ttl = ttl_lesen(ttl_roh, SPERRE_STANDARD_MS, SPERRE_MAX_MS);
    if (ttl === null) return raum_nein(400, "ttl ungültig");
    const jetzt = this.jetzt();
    const vorhanden = this.ctx.storage.sql.exec<SperreZeile>(
      "select name, halter, bis from sperren where name = ?",
      name_roh,
    ).toArray()[0];
    if (vorhanden && vorhanden.halter !== bot) {
      return raum_nein(409, "schon gesperrt");
    }
    const bis = jetzt + ttl;
    this.ctx.storage.sql.exec(
      `insert into sperren (name, halter, bis) values (?, ?, ?)
       on conflict(name) do update set halter = excluded.halter, bis = excluded.bis`,
      name_roh,
      bot,
      bis,
    );
    await this.alarm_setzen();
    return raum_ok({ sperre: { name: name_roh, halter: bot, bis } });
  }

  async sperre_frei(
    bot: string,
    name: string,
    darf_fremd: boolean,
  ): Promise<RaumAntwort<{ name: string }>> {
    this.abgelaufene_loesen();
    if (!name_ok(name)) return raum_nein(400, "name ungültig");
    const vorhanden = this.ctx.storage.sql.exec<SperreZeile>(
      "select name, halter, bis from sperren where name = ?",
      name,
    ).toArray()[0];
    if (!vorhanden) return raum_nein(404, "nicht gefunden");
    if (vorhanden.halter !== bot && !darf_fremd) {
      return raum_nein(409, "nicht deine sperre");
    }
    this.ctx.storage.sql.exec("delete from sperren where name = ?", name);
    await this.alarm_setzen();
    return raum_ok({ name });
  }
}
