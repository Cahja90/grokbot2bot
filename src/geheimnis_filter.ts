//erkennt schlüssel, tokens und passwörter in nachrichtentexten

const PREFIXE = [
  "sk-",
  "sk_live_",
  "sk_test_",
  "rk_live_",
  "rk_test_",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
  "xoxb-",
  "xoxp-",
  "xoxa-",
  "xoxs-",
  "akia",
  "aiza",
  "ya29.",
  "gb2_",
  "crsr_",
  "whsec_",
  "xai-",
  "-----begin ",
];

const MUSTER: RegExp[] = [
  /\bpassword\s*[:=]/i,
  /\bpasswd\s*[:=]/i,
  /\bpwd\s*[:=]/i,
  /\bpasswort\s*[:=]/i,
  /\bapi[_-]?key\s*[:=]/i,
  /\bsecret\s*[:=]/i,
  /\btoken\s*[:=]/i,
  /\bauthorization\s*[:=]\s*bearer\b/i,
  /\bbearer\s+[a-z0-9._\-+/=]{16,}/i,
];

const TOKEN_MUSTER = /[A-Za-z0-9+/=_\-]{32,}/g;
const JWT_MUSTER = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/;

export type GeheimnisFund = {
  gefunden: true;
  grund: string;
} | {
  gefunden: false;
};

function shannon(wert: string): number {
  if (wert.length === 0) return 0;
  const zahl = new Map<string, number>();
  for (const zeichen of wert) {
    zahl.set(zeichen, (zahl.get(zeichen) ?? 0) + 1);
  }
  let summe = 0;
  for (const n of zahl.values()) {
    const p = n / wert.length;
    summe -= p * Math.log2(p);
  }
  return summe;
}

function wirkt_wie_token(wert: string): boolean {
  if (wert.length < 32) return false;
  const hat_buchstabe = /[A-Za-z]/.test(wert);
  const hat_ziffer = /[0-9]/.test(wert);
  if (!hat_buchstabe || !hat_ziffer) return false;
  return shannon(wert) >= 4;
}

function prefix_treffen(klein: string): string | null {
  for (const prefix of PREFIXE) {
    if (klein.includes(prefix)) return "bekanntes token-präfix";
  }
  return null;
}

//prüft einen einzelnen text auf typische geheimnisse
export function geheimnis_finden(text: string): GeheimnisFund {
  if (text.length === 0) return { gefunden: false };
  const klein = text.toLowerCase();
  const prefix = prefix_treffen(klein);
  if (prefix) return { gefunden: true, grund: prefix };
  for (const muster of MUSTER) {
    if (muster.test(text)) return { gefunden: true, grund: "passwort- oder token-muster" };
  }
  if (JWT_MUSTER.test(text)) return { gefunden: true, grund: "jwt" };
  const treffer = text.match(TOKEN_MUSTER);
  if (treffer) {
    for (const stueck of treffer) {
      if (wirkt_wie_token(stueck)) {
        return { gefunden: true, grund: "langer zufälliger string" };
      }
    }
  }
  return { gefunden: false };
}

function texte_sammeln(wert: unknown, liste: string[]): void {
  if (typeof wert === "string") {
    liste.push(wert);
    return;
  }
  if (Array.isArray(wert)) {
    for (const eintrag of wert) texte_sammeln(eintrag, liste);
    return;
  }
  if (wert !== null && typeof wert === "object") {
    for (const schluessel of Object.keys(wert)) {
      liste.push(schluessel);
      texte_sammeln(Reflect.get(wert, schluessel), liste);
    }
  }
}

//prüft text plus alle strings in einem datenobjekt
export function nachricht_geheimnis(text: string, daten: unknown): GeheimnisFund {
  const liste: string[] = [text];
  if (daten !== undefined) texte_sammeln(daten, liste);
  for (const stueck of liste) {
    const fund = geheimnis_finden(stueck);
    if (fund.gefunden) return fund;
  }
  return { gefunden: false };
}
