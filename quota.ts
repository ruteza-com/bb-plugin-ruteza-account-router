import { z } from "zod";
import type { Credential } from "./upstream";

export const quotaWindow = z.object({
  kind: z.enum(["primary","secondary","requests","tokens","inputTokens","outputTokens"]),
  percent: z.number().min(0).max(100),
  remaining: z.number().nonnegative().nullable(),
  limit: z.number().positive().nullable(),
  minutes: z.number().positive().nullable(),
  resetAt: z.number().positive().nullable(),
});
export type QuotaWindow = z.infer<typeof quotaWindow>;
export type Quota = {checkedAt:number;windows:QuotaWindow[]};

const usageWindow = z.object({
  used_percent:z.number().min(0).max(100),
  limit_window_seconds:z.number().positive().nullish(),
  reset_at:z.number().positive().nullish(),
  reset_after_seconds:z.number().nonnegative().nullish(),
});
const usage = z.object({
  plan_type:z.string().max(80).nullish(),
  rate_limit:z.object({primary_window:usageWindow.nullish(),secondary_window:usageWindow.nullish()}).nullish(),
});

export async function fetchCodexQuota(credential:Extract<Credential,{kind:"chatgpt"}>, signal:AbortSignal) {
  const request = await fetch("https://chatgpt.com/backend-api/wham/usage",{
    headers:{authorization:`Bearer ${credential.token}`,"chatgpt-account-id":credential.account,accept:"application/json",originator:"codex_cli_rs"},
    redirect:"error",
    signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),
  });
  const checkedAt = Date.now();
  if (!request.ok) {
    await request.body?.cancel();
    return {checkedAt,windows:[], outcome:request.status === 401 ? "auth" as const : "unavailable" as const};
  }
  const limits = usage.safeParse(await request.json());
  const windows:QuotaWindow[] = [];
  if (limits.success) for (const kind of ["primary","secondary"] as const) {
    const row = limits.data.rate_limit?.[`${kind}_window`];
    if (!row) continue;
    windows.push({
      kind, percent:100-row.used_percent, remaining:null,limit:null,
      minutes:row.limit_window_seconds ? row.limit_window_seconds/60 : null,
      resetAt:row.reset_at ? row.reset_at*1000 : row.reset_after_seconds != null ? checkedAt+row.reset_after_seconds*1000 : null,
    });
  }
  return {checkedAt,windows,plan:limits.success ? limits.data.plan_type ?? null : null,outcome:windows.length ? "ok" as const : "unavailable" as const};
}

function readNumber(headers:Headers,key:string) {
  const raw = headers.get(key);
  if (!raw?.trim()) return null;
  const number = Number(raw);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function resetTime(value:string|null,now:number) {
  if (!value) return null;
  if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/u.test(value)) {
    const units:Record<string,number>={ms:1,s:1000,m:60000,h:3600000,d:86400000};
    const duration=[...value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/gu)]
      .reduce((sum,part)=>sum+Number(part[1])*units[part[2]],0);
    return now+duration;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function quotaFromHeaders(credential:Credential,headers:Headers,now:number):QuotaWindow[] {
  const windows:QuotaWindow[]=[];
  if (credential.kind==="chatgpt" || credential.kind==="api") {
    for (const kind of ["primary","secondary"] as const) {
      const prefix=`x-codex-${kind}`;
      const used=readNumber(headers,prefix+"-used-percent");
      if (used===null || used>100) continue;
      const timestamp=readNumber(headers,prefix+"-reset-at");
      const seconds=readNumber(headers,prefix+"-reset-after-seconds");
      windows.push({kind,percent:100-used,limit:null,remaining:null,
        minutes:readNumber(headers,prefix+"-window-minutes") || null,
        resetAt:timestamp ? timestamp*1000 : seconds!==null ? now+seconds*1000 : null});
    }
  }
  const prefix=credential.kind==="anthropic" ? "anthropic-ratelimit-" : credential.kind==="api" ? "x-ratelimit-" : null;
  if (!prefix) return windows;
  for (const [kind,key] of [["requests","requests"],["tokens","tokens"],["inputTokens","input-tokens"],["outputTokens","output-tokens"]] as const) {
    const limit=readNumber(headers,prefix+(credential.kind==="api" ? "limit-"+key : key+"-limit"));
    const remaining=readNumber(headers,prefix+(credential.kind==="api" ? "remaining-"+key : key+"-remaining"));
    if (!limit || remaining===null) continue;
    windows.push({kind,limit,remaining,percent:Math.min(100,remaining/limit*100),minutes:null,
      resetAt:resetTime(headers.get(prefix+(credential.kind==="api" ? "reset-"+key : key+"-reset")),now)});
  }
  return windows;
}
