//lehnt texte ab, die nach schlüsseln oder passwörtern aussehen

const PRAEFIXE = [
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
  "-----begin ",
  "bearer ",
];

const MUSTER = [
  /password\s*[:=]/i,
  /passwd\s*[:=]/i,
  /passwort\s*[:=]/i,
  /api[_-]?key\s*[:=]/i,
  /secret\s*[:=]/i,
  /token\s*[:=]/i,
  /authorization\s*[:=]/i,
];

function hat_praefix(text: string): boolean {
  const klein = text.toLowerCase();
  for (const praefix of PRAEFIXE) {
    if (klein.includes(praefix)) return true;
  }
  return false;
}

function hat_muster(text: string): boolean {
  for (const muster of MUSTER) {
    if (muster.test(text)) return true;
  }
  return false;
}

function shannon(wert: string): number {
  if (wert.length === 0) return 0;
  const zaehler = new Map<string, number>();
  for (const zeichen of wert) {
    zaehler.set(zeichen, (zaehler.get(zeichen) ?? 0) + 1);
  }
  let summe = 0;
  for (const anzahl of zaehler.values()) {
    const p = anzahl / wert.length;
    summe -= p * Math.log2(p);
  }
  return summe;
}

function wirkt_wie_token(stueck: string): boolean {
  if (stueck.length < 32) return false;
  if (!/^[A-Za-z0-9+/=_\-.]+$/.test(stueck)) return false;
  const hat_klein = /[a-z]/.test(stueck);
  const hat_gross = /[A-Z]/.test(stueck);
  const hat_zahl = /[0-9]/.test(stueck);
  const klassen = Number(hat_klein) + Number(hat_gross) + Number(hat_zahl);
  if (klassen < 2) return false;
  return shannon(stueck) >= 3.5;
}

function hat_langen_token(text: string): boolean {
  const teile = text.split(/[^A-Za-z0-9+/=_\-.]+/);
  for (const teil of teile) {
    if (wirkt_wie_token(teil)) return true;
  }
  return false;
}

//null heißt sauber, sonst kurzer grund ohne den inhalt
export function geheimnis_finden(text: string): string | null {
  if (hat_praefix(text)) return "sieht nach einem schlüssel oder token aus";
  if (hat_muster(text)) return "sieht nach einem passwort oder token aus";
  if (hat_langen_token(text)) return "sieht nach einem langen geheimen wert aus";
  return null;
}

export function geheimnis_in_wert(wert: unknown): string | null {
  if (typeof wert === "string") return geheimnis_finden(wert);
  if (wert === null || typeof wert !== "object") return null;
  try {
    return geheimnis_finden(JSON.stringify(wert));
  } catch {
    return "wert nicht prüfbar";
  }
}
