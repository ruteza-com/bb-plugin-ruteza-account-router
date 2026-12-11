import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { apiProviders } from "./providers";
import { profileId } from "./policy";

// Identity display only: these claims never authorize requests or change routing.
export function loginEmail(tokens:{id_token?:unknown;access_token?:unknown}):string|null {
  for (const token of [tokens.id_token,tokens.access_token]) {
    if (typeof token!=="string" || token.length>64*1024) continue;
    try {
      const claims=JSON.parse(Buffer.from(token.split(".")[1] ?? "","base64url").toString("utf8"));
      const email=claims.email ?? claims["https://api.openai.com/profile"]?.email;
      if (typeof email==="string" && email.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) return email;
    } catch { /* Missing or non-JWT metadata has no display email. */ }
  }
  return null;
}

export type Credential = { kind:"anthropic"|"gemini"; token:string } | { kind:"api"; token:string } | { kind:"chatgpt"; token:string; account:string; email?:string|null };
export async function readCredential(root: string, id: string): Promise<Credential | null> {
  if (!profileId.safeParse(id).success) return null;
  try {
    const directory = join(root,id);
    if (!(await lstat(directory)).isDirectory()) return null;
    const filename = join(directory,"auth.json");
    const file = await lstat(filename);
    if (!file.isFile() || file.size > 64 * 1024 || (file.mode & 0o077) !== 0) return null;
    const raw = JSON.parse(await readFile(filename,"utf8"));
    if ((raw.provider==="anthropic" || raw.provider==="gemini") && typeof raw.key==="string" && raw.key) return {kind:raw.provider,token:raw.key};
    if ((raw.auth_mode === "chatgpt" || raw.auth_mode == null) &&
        typeof raw.tokens?.access_token === "string" && raw.tokens.access_token &&
        typeof raw.tokens?.account_id === "string" && raw.tokens.account_id) {
      return {kind:"chatgpt",token:raw.tokens.access_token,account:raw.tokens.account_id,email:loginEmail(raw.tokens)};
    }
    if ((raw.auth_mode === "apikey" || raw.auth_mode == null) && typeof raw.OPENAI_API_KEY === "string" && raw.OPENAI_API_KEY) {
      return {kind:"api",token:raw.OPENAI_API_KEY};
    }
  } catch {
    // Invalid profiles are shown as requiring sign-in. Never include file data in errors.
  }
  return null;
}

export async function profileNames(root:string) {
  try {
    return (await readdir(root,{withFileTypes:true}))
      .filter(entry => entry.isDirectory() && profileId.safeParse(entry.name).success)
      .map(entry => entry.name).sort().slice(0,128);
  } catch {
    return [];
  }
}

const allowRequest = new Set(["accept","content-encoding","content-type","openai-beta","originator","session-id","session_id","thread-id","user-agent","idempotency-key"]);
const allowResponse = new Set(["content-type","retry-after","x-request-id","openai-request-id","cache-control"]);
export async function send(credential: Credential, request:Request, path:string, body:ArrayBuffer | undefined, signal:AbortSignal) {
  const base = credential.kind === "gemini" ? apiProviders.Gemini.base : credential.kind === "anthropic" ? apiProviders.Claude.base : credential.kind === "api" ? "https://api.openai.com/v1" : "https://chatgpt.com/backend-api/codex";
  const headers = new Headers();
  for (const [key,value] of request.headers) {
    if (allowRequest.has(key) || key.startsWith("x-codex-")) headers.set(key,value);
  }
  if (credential.kind==="anthropic") {
    headers.set("x-api-key",credential.token);
    headers.set("anthropic-version",request.headers.get("anthropic-version") ?? "2023-06-01");
    const beta=request.headers.get("anthropic-beta");
    if (beta) headers.set("anthropic-beta",beta);
  } else headers.set("authorization",`Bearer ${credential.token}`);
  if (credential.kind === "chatgpt") headers.set("chatgpt-account-id",credential.account);
  const target = new URL(base + path);
  if (path === "/models" && credential.kind === "chatgpt") {
    const version = new URL(request.url).searchParams.get("client_version");
    if (version && /^[\w.-]{1,40}$/.test(version)) target.searchParams.set("client_version",version);
  }
  return fetch(target,{method:request.method,headers,body,redirect:"error",signal});
}

export function relay(response:Response) {
  const headers = new Headers();
  for (const [key,value] of response.headers) {
    if (allowResponse.has(key) || key.startsWith("x-codex-") || key.startsWith("x-ratelimit-")) headers.set(key,value);
  }
  return new Response(response.body,{status:response.status,headers});
}

// The marker is shared by the plugin and standalone router.
export async function isPaused(root:string,id:string) {
  try {
    await lstat(join(root,id,"paused"));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code==="ENOENT") return false;
    throw error;
  }
}

export async function readActiveCredential(root:string,id:string) {
  if (!profileId.safeParse(id).success || await isPaused(root,id)) return null;
  return readCredential(root,id);
}
