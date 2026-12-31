import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index";

export const ADMIN_KEY = "test_admin_key_32chars_ok";
export const BASIS = "https://grokbot2bot.test";

let lauf = 0;

export function einmal_name(prefix: string): string {
  lauf += 1;
  return prefix + "_" + String(lauf);
}

export async function ruf(
  pfad: string,
  init: RequestInit = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const headers = new Headers(init.headers);
  const antwort = await worker.fetch(
    new Request(BASIS + pfad, { ...init, headers }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return antwort;
}

export async function json_ruf(
  pfad: string,
  init: RequestInit = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const antwort = await ruf(pfad, init);
  const body = await antwort.json() as Record<string, unknown>;
  return { status: antwort.status, body };
}

export function auth(key: string, extra?: Record<string, string>): Headers {
  const headers = new Headers(extra);
  headers.set("authorization", "Bearer " + key);
  return headers;
}

export async function als_admin(
  pfad: string,
  methode: string,
  daten?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = auth(ADMIN_KEY);
  let body: string | undefined;
  if (daten !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(daten);
  }
  return json_ruf(pfad, { method: methode, headers, body });
}

export async function als_bot(
  key: string,
  pfad: string,
  methode: string,
  daten?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = auth(key);
  let body: string | undefined;
  if (daten !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(daten);
  }
  return json_ruf(pfad, { method: methode, headers, body });
}
