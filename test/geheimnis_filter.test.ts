import { describe, expect, it } from "vitest";
import { geheimnis_finden, nachricht_geheimnis } from "../src/geheimnis_filter";

describe("geheimnis filter", () => {
  it("lässt normalen text durch", () => {
    expect(geheimnis_finden("bitte domain und farben schicken").gefunden).toBe(false);
  });

  it("erkennt token-präfixe", () => {
    expect(geheimnis_finden("hier sk-abcdefghijklmnopqrstuvwxyz").gefunden).toBe(true);
    expect(geheimnis_finden("ghp_abcdefghijklmnopqrstuvwx").gefunden).toBe(true);
    expect(geheimnis_finden("mein key gb2_" + "ab".repeat(32)).gefunden).toBe(true);
  });

  it("erkennt password muster", () => {
    expect(geheimnis_finden("password=geheim123").gefunden).toBe(true);
    expect(geheimnis_finden("api_key: xyz").gefunden).toBe(true);
  });

  it("erkennt lange zufällige strings", () => {
    expect(geheimnis_finden("wert a8Kq2mNp9xVw4LtR7cYb1HsD6eFg3JuZ0").gefunden).toBe(true);
  });

  it("prüft auch datenfelder", () => {
    const fund = nachricht_geheimnis("ok", { hinweis: "token=abcd" });
    expect(fund.gefunden).toBe(true);
  });
});
