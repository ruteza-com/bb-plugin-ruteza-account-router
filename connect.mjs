import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

const [provider,name]=process.argv.slice(2);
if (!["codex","openai","claude","gemini"].includes(provider) || !/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,47}$/u.test(name ?? "")) {
  throw new Error("Provide a provider (codex, openai, claude, or gemini) and a profile name.");
}
const root=join(homedir(),".ruteza-ai","account-router","accounts");
await mkdir(root,{mode:0o700,recursive:true});
const directory=join(root,name);
if (provider==="codex") {
  await mkdir(directory,{mode:0o700});
  const result=spawnSync("codex",["-c",'cli_auth_credentials_store="file"',"login","--device-auth"],{stdio:"inherit",env:{...process.env,CODEX_HOME:directory}});
  process.exitCode=result.status ?? 1;
} else {
  if(process.stdin.isTTY) throw new Error("Provide the API key on standard input.");
  let key="";
  for await (const chunk of process.stdin) {
    key+=chunk;
    if(key.length>8192) throw new Error("Invalid API key.");
  }
  key=key.trim();
  if(!key || /\s/.test(key)) throw new Error("Missing or invalid API key.");
  const claude=provider==="claude";
  const headers=claude?{"x-api-key":key,"anthropic-version":"2023-06-01"}:{authorization:"Bearer "+key};
  const url=provider==="openai"?"https://api.openai.com/v1/models":claude?"https://api.anthropic.com/v1/models":"https://generativelanguage.googleapis.com/v1beta/openai/models";
  const response=await fetch(url,{headers,redirect:"error",signal:AbortSignal.timeout(15000)});
  await response.body?.cancel();
  if(!response.ok) throw new Error("The provider rejected the API key.");
  await mkdir(directory,{mode:0o700});
  await writeFile(join(directory,"auth.json"),JSON.stringify(provider==="openai"?{auth_mode:"apikey",OPENAI_API_KEY:key}:{provider:claude?"anthropic":"gemini",key}),{mode:0o600,flag:"wx"});
}
