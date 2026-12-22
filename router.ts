import { createHash } from "node:crypto";
import { orderedAccounts, type Config } from "./policy";
import { quotaFromHeaders, type Quota } from "./quota";
import { relay, type Credential } from "./upstream";

type Observation = { until:number; remaining:number|null; kind:"ready"|"limited"|"auth"; credential?:string };
export type Route = {projectId:string|null; threadId:string};

function error(status:number,message:string,code?:string) {
  const headers = new Headers({"cache-control":"no-store"});
  if (code) headers.set("x-ruteza-pool-error",code);
  return Response.json({error:{message,...(code ? {code} : {})}},{status,headers});
}
const maxBody = 48 * 1024 * 1024;
async function bodyOf(request:Request) {
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > maxBody) { void reader.cancel().catch(() => {}); throw new RangeError(); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.byteLength; }
  return bytes.buffer;
}
const retryDelay = (headers:Headers,now:number) => {
  const retry = headers.get("retry-after");
  const seconds = retry === null ? NaN : Number(retry);
  const date = retry === null ? NaN : Date.parse(retry);
  const reset = Number(headers.get("x-codex-primary-reset-after-seconds") ?? NaN);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(date) ? date - now : Number.isFinite(reset) ? reset * 1000 : 60_000;
  return Math.min(7 * 86400_000,Math.max(1000,ms));
};
export function destination(config:Config,projectId:string|null) {
  const id = (projectId ? config.assignments[projectId] : undefined) ?? config.defaultPool;
  const pool=config.pools.find(pool => pool.id === id);
  return pool ? {...pool,accounts:orderedAccounts(pool)} : undefined;
}

export function createRouter(deps:{
  config: () => Config;
  translate?: (message:string) => string;
  credential: (id:string) => Promise<Credential|null>;
  send: (credential:Credential,request:Request,path:string,body:ArrayBuffer|undefined,signal:AbortSignal) => Promise<Response>;
  record?: (route:Route, account:string, status:number, poolName:string, startedAt:number, seenAt:number, email:string|null) => void;
  now?: () => number;
}) {
  const health = new Map<string,Observation>();
  const quotas = new Map<string,Quota>();
  const now = deps.now ?? Date.now;
  const translate = deps.translate ?? ((message:string) => message);
  const active = new AbortController();
  function observe(id:string) {
    const entry = health.get(id);
    return entry && entry.until > now() ? entry : undefined;
  }
  return {
    stop: () => active.abort(),
    state: (id:string) => observe(id),
    quota: (id:string) => quotas.get(id),
    setQuota(id:string,quota:Quota) {
      const existing = quotas.get(id);
      if (!existing || existing.checkedAt <= quota.checkedAt) quotas.set(id,quota);
    },
    clearAccount(id:string) { quotas.delete(id); health.delete(id); },
    async request(request:Request, route:Route, path:string) {
      let body: ArrayBuffer | undefined;
      try { body = await bodyOf(request); } catch (e) {
        return e instanceof RangeError ? error(413,"The request is too large.") : error(400,"Could not read the request.");
      }
      const pool = destination(deps.config(), route.projectId);
      if (!pool) return error(409,"This project has no active pool. Select one in the project settings.");
      const signal = AbortSignal.any([request.signal,active.signal]);
      const accounts = [];
      let hitLimit = false;
      for (const id of pool.accounts) {
        const observed=observe(id);
        const credential=await deps.credential(id);
        if (!credential) continue;
        if ((credential.kind==="anthropic") !== path.startsWith("/messages")) continue;
        if ((credential.kind==="gemini") !== (path==="/chat/completions")) continue;
        if (observed?.kind==="limited") { hitLimit = true; continue; }
        const quota=quotas.get(id);
        const windows=quota && now()-quota.checkedAt<300_000
          ? quota.windows.filter(window=>!window.resetAt || window.resetAt>now())
          : [];
        const quotaType=windows.length ? credential.kind+":"+windows.map(window=>`${window.kind}:${window.minutes ?? ""}`).sort().join(",") : null;
        accounts.push({id,observed,quotaType,remaining:windows.length ? Math.min(...windows.map(window=>window.percent)) : null});
      }
      const quotaType=accounts[0]?.quotaType;
      if (pool.strategy==="limit" && quotaType && accounts.every(account=>account.quotaType===quotaType)) {
        accounts.sort((a,b)=>b.remaining!-a.remaining!);
      }
      for (const {id,observed} of accounts) {
        const credential=await deps.credential(id);
        if (!credential) continue;
        if ((credential.kind==="anthropic") !== path.startsWith("/messages")) continue;
        if ((credential.kind==="gemini") !== (path==="/chat/completions")) continue;
        // An updated login removes a previous authentication error.
        const fingerprint = observed?.kind === "auth" ? observed.credential : undefined;
        if (fingerprint && fingerprint === hashToken(credential.token)) continue;
        if (signal.aborted) return error(499,"Request cancelled.");
        const startedAt = now();
        let response:Response;
        try { response = await deps.send(credential,request,path,body,signal); }
        catch { return error(signal.aborted ? 499 : 502,"Could not get a response from the provider."); }
        const checkedAt=now();
        const windows=quotaFromHeaders(credential,response.headers,checkedAt);
        if (windows.length) {
          const previous=quotas.get(id);
          const retained=credential.kind==="chatgpt" ? previous?.windows ?? [] : [];
          const observations=windows.map(window=>{
            const old=retained.find(item=>item.kind===window.kind);
            return {...window,minutes:window.minutes ?? old?.minutes ?? null,resetAt:window.resetAt ?? old?.resetAt ?? null};
          });
          for (const item of retained) if (!observations.some(observation=>observation.kind===item.kind) && item.resetAt && item.resetAt>checkedAt) observations.push(item);
          quotas.set(id,{checkedAt,windows:observations});
        }
        if (response.status === 401 || response.status === 429) {
          const kind = response.status === 401 ? "auth" : "limited";
          if (kind === "limited") hitLimit = true;
          health.set(id,{kind,remaining:null,until:now() + (kind === "auth" ? 300_000 : retryDelay(response.headers,now())),credential:kind === "auth" ? hashToken(credential.token) : undefined});
          void response.body?.cancel().catch(() => {});
          continue;
        }
        if (response.ok) {
          health.delete(id);
          if (path === "/responses" || path === "/messages" || path === "/chat/completions") deps.record?.(route,id,response.status,pool.name,startedAt,checkedAt,credential.kind==="chatgpt" ? credential.email ?? null : null);
        }
        return relay(response);
      }
      return hitLimit
        ? error(429,translate("Available accounts in the project pool have reached their limits. Check limits in Ruteza Account Router."),"pool_rate_limited")
        : error(429,translate("No connected accounts are available in the project pool. Sign in again or connect an account in Ruteza Account Router."),"pool_no_connected_accounts");
    },
  };
}

const hashToken = (token:string) => createHash("sha256").update(token).digest("hex");
