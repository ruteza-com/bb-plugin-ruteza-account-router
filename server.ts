import { unlinkSync } from "node:fs";
import { apiProviders } from "./providers";
import { lstat, mkdir, unlink, writeFile } from "node:fs/promises";
import { deviceLogin } from "./login";
import { translate } from "./locale";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { contract, configSchema, empty, type Config, type SettingsView } from "./contract";
import { createRouter, destination, type Route } from "./router";
import { isPaused, profileNames, readActiveCredential, readCredential, send } from "./upstream";

import { fetchCodexQuota } from "./quota";

const threadPattern = /^thr_[a-zA-Z0-9_-]{1,120}$/;
const root = join(homedir(),".ruteza-ai","account-router","accounts");

export default function activate(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db,[
    "CREATE TABLE router_config (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, config TEXT NOT NULL)",
    "CREATE TABLE router_routes (thread TEXT PRIMARY KEY, project TEXT)",
    "CREATE TABLE router_activity (thread TEXT PRIMARY KEY, account TEXT NOT NULL, seen INTEGER NOT NULL)",
    "CREATE TABLE router_seal (id INTEGER PRIMARY KEY, key TEXT NOT NULL)",
    "CREATE TABLE router_links (profile TEXT PRIMARY KEY, account TEXT NOT NULL, label TEXT NOT NULL)",
    "CREATE TABLE router_preferences (id INTEGER PRIMARY KEY, language TEXT NOT NULL, enabled INTEGER NOT NULL)",
    "CREATE TABLE router_account_names (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
    "ALTER TABLE router_activity ADD COLUMN pool_name TEXT",
    `CREATE TABLE router_request_history (
      thread TEXT NOT NULL, started INTEGER NOT NULL, seen INTEGER NOT NULL,
      pool_name TEXT NOT NULL, account_name TEXT NOT NULL
    )`,
    "CREATE INDEX router_request_history_lookup ON router_request_history (thread, seen DESC)",
    "ALTER TABLE router_request_history ADD COLUMN email TEXT",
  ]);
  db.prepare("INSERT OR IGNORE INTO router_seal VALUES (1,?)").run(randomBytes(32).toString("hex"));
  const seal = (db.prepare("SELECT key FROM router_seal WHERE id=1").get() as {key:string}).key;
  const signature = (threadId:string) => createHmac("sha256",seal).update(threadId).digest("base64url");
  const read = db.prepare("SELECT revision,config FROM router_config WHERE id=1");
  const readConfig = () => {
    const row = read.get() as {revision:number,config:string} | undefined;
    return row ? {revision:row.revision,config:configSchema.parse(JSON.parse(row.config))} : {revision:0,config:empty};
  };
  const write = db.transaction((config:Config,revision:number) => {
    if (revision !== readConfig().revision) throw new Error("The settings have changed. Refresh and try again.");
    db.prepare("INSERT OR REPLACE INTO router_config VALUES (1,?,?)").run(revision+1,JSON.stringify(config));
  });
  const registered = db.prepare("SELECT project FROM router_routes WHERE thread=?");
  const register = db.prepare("INSERT OR REPLACE INTO router_routes VALUES (?,?)");
  const saveUse = db.prepare("INSERT OR REPLACE INTO router_activity (thread,account,seen,pool_name) VALUES (?,?,?,?)");
  const getPoolUse = db.prepare(
    "SELECT pool_name, COALESCE(names.name, activity.account) AS account_name " +
    "FROM router_activity AS activity LEFT JOIN router_account_names AS names ON names.id=activity.account WHERE activity.thread=?",
  );
  const writeRequest = db.prepare("INSERT INTO router_request_history VALUES (?,?,?,?,?,?)");
  const accountLabel = db.prepare("SELECT name FROM router_account_names WHERE id=?");
  const findRequest = db.prepare(`SELECT pool_name, account_name, email FROM router_request_history
    WHERE thread=? AND started>=? AND seen<=? ORDER BY seen DESC, rowid DESC LIMIT 1`);
  const hasRequest = db.prepare("SELECT 1 FROM router_request_history WHERE thread=? AND seen<=? LIMIT 1");
  const getUse = db.prepare("SELECT account,seen FROM router_activity WHERE thread=?");
  const readPreferences = db.prepare("SELECT language,enabled FROM router_preferences WHERE id=1");
  // Loading an enabled plugin starts routing; the panel can pause it for this run.
  db.prepare("INSERT OR IGNORE INTO router_preferences VALUES (1,'en',1)").run();
  db.prepare("UPDATE router_preferences SET enabled=1 WHERE id=1").run();
  function preferences() {
    const row = readPreferences.get() as {language:"en"|"ru";enabled:0|1};
    return {language:row.language,enabled:row.enabled===1};
  }
  const canRoute = async () => (await preferences()).enabled;
  const logins = deviceLogin(root, id => {
    pendingQuota.delete(id);
    quotaResults.delete(id);
    router.clearAccount(id);
  });
  const credentials = (id:string) => readCredential(root,id);
  const router = createRouter({
    config:() => readConfig().config,
    translate:message => translate(preferences().language,message),
    credential:id=>readActiveCredential(root,id),
    send,
    record:(route,id,_status,poolName,startedAt,seenAt,email) => {
      saveUse.run(route.threadId,id,seenAt,poolName);
      if (route.threadId.startsWith("thr_eval_")) return;
      const label = accountLabel.get(id) as {name:string} | undefined;
      writeRequest.run(route.threadId,startedAt,seenAt,poolName,label?.name ?? id,email);
    },
  });
  const quotaAbort=new AbortController();
  const quotaResults=new Map<string,{status:"unavailable"|"auth"|"ok";checkedAt:number;plan?:string|null}>();
  const pendingQuota=new Map<string,Promise<void>>();
  bb.onDispose(() => {quotaAbort.abort();logins.stop();router.stop();});

  async function refreshQuota(id:string,force:boolean) {
    const running=pendingQuota.get(id);
    if (running) return running;
    const last=quotaResults.get(id)?.checkedAt ?? router.quota(id)?.checkedAt ?? 0;
    if (!force && Date.now()-last < 60_000) return;
    const task=(async()=>{
      const credential=await credentials(id);
      if (credential?.kind!=="chatgpt") return;
      try {
        const result=await fetchCodexQuota(credential,quotaAbort.signal);
        const current=await credentials(id);
        if (current?.token!==credential.token) return;
        quotaResults.set(id,{status:result.outcome,checkedAt:result.checkedAt,plan:result.plan});
        if (result.outcome==="ok") router.setQuota(id,result);
      } catch {
        if (!quotaAbort.signal.aborted && (await credentials(id))?.token===credential.token) {
          quotaResults.set(id,{status:"unavailable",checkedAt:Date.now()});
        }
      }
    })();
    pendingQuota.set(id,task);
    try {await task;} finally {
      if (pendingQuota.get(id)===task) pendingQuota.delete(id);
    }
  }

  async function safeAccountFolder(id:string) {
    const directory=join(root,id);
    if (!(await lstat(directory)).isDirectory() || !await credentials(id)) throw new Error("Account not found.");
    return directory;
  }

  async function clearPause(id:string) {
    try { await unlink(join(root,id,"paused")); }
    catch (error) {if ((error as NodeJS.ErrnoException).code!=="ENOENT") throw error;}
  }

  async function snapshot() {
    const [names, projects, prefs] = await Promise.all([profileNames(root),bb.sdk.projects.list(),preferences()]);
    const accounts = await Promise.all(names.map(async id => {
      const [credential,paused] = await Promise.all([credentials(id),isPaused(root,id)]);
      const health=router.state(id);
      const quota=router.quota(id);
      const result=quotaResults.get(id);
      const current=quota?.windows.filter(window=>!window.resetAt || window.resetAt>Date.now()) ?? [];
      const quotaStatus:SettingsView["accounts"][number]["quotaStatus"]=result?.status==="auth" && (!quota || quota.checkedAt<=result.checkedAt) ? "auth" :
        current.length ? "available" : result ? "unavailable" : "not-checked";
      const state=paused ? "Paused" : !credential || health?.kind==="auth" || quotaStatus==="auth" ? "Sign-in required" :
        health?.kind==="limited" ? "Waiting for quota reset" : "Profile connected";
      const provider=credential?.kind==="gemini" ? "Gemini" as const : credential?.kind==="anthropic" ? "Claude" as const : "Codex" as const;
      const percentages=quota && Date.now()-quota.checkedAt<300_000 ? current.map(window=>window.percent) : [];
      return {id,provider,email:credential?.kind==="chatgpt" ? credential.email ?? null : null,plan:credential?.kind==="chatgpt" ? result?.plan ?? null : "API",connection:credential?.kind==="api" ? "OpenAI API" as const : provider,label:(db.prepare("SELECT name FROM router_account_names WHERE id=?").get(id) as {name:string}|undefined)?.name ?? id,connected:!!credential,paused,
        status:state,remaining:percentages.length ? Math.min(...percentages) : null,
        quota:current,quotaStatus,quotaCheckedAt:quota?.checkedAt ?? result?.checkedAt ?? null};
    }));
    return {...readConfig(),active:prefs.enabled,language:prefs.language,
      projects:projects.filter(project => /^proj_[a-zA-Z0-9_-]{1,120}$/.test(project.id)).map(({id,name,sources}) => ({id,name,folder:sources?.find(source=>source.isDefault)?.path ?? sources?.[0]?.path ?? null})),accounts:accounts.filter(account=>account.connected)};
  }
  function owner(ctx: {experimental_caller:unknown}) {
    const current=(ctx as {experimental_user?:{id:string}}).experimental_user;
    if (!current?.id) throw new Error("Could not verify the user for account sign-in.");
    return current.id;
  }
  bb.rpc.register(contract,{
    modelRouterAccess:async ({threadId,projectId},ctx) => {
      if(ctx.experimental_caller?.kind!=="plugin" || ctx.experimental_caller.pluginId!=="ruteza-auto-model") throw Error("Only Model Router may request evaluator access.");
      if(!await canRoute()) throw Error("Ruteza Account Router is paused.");
      if(threadId) {const thread=await bb.sdk.threads.get({threadId}); if(thread.providerId!=="codex") throw Error("Unsupported provider."); projectId=thread.projectId;}
      if(!destination(readConfig().config,projectId)) throw Error("No account pool is assigned to this project.");
      // Evaluator requests must not update the chat’s last main response.
      const routeId="thr_eval_"+signature(JSON.stringify([threadId,projectId]));
      register.run(routeId,projectId);
      return {url:new URL(`/api/v1/plugins/${bb.pluginId}/http/v1/responses`,bb.server.loopbackBaseUrl).href,token:`${routeId}.${signature(routeId)}`};
    },
    read:snapshot,
    setLanguage:async language => {
      await preferences();
      db.prepare("UPDATE router_preferences SET language=? WHERE id=1").run(language);
      return null;
    },
    answerRoute:async ({threadId,turnId,messageSeq,createdAt}) => {
      if (!hasRequest.get(threadId,createdAt)) return null;
      const [start] = await bb.sdk.threads.events.list({
        threadId, beforeSeq:String(messageSeq), order:"desc", limit:"1", types:["turn/started"],
      });
      if (start?.scope.kind !== "turn" || start.scope.turnId !== turnId) return null;
      const route = findRequest.get(threadId,start.createdAt,createdAt) as
        {pool_name:string;account_name:string;email:string|null} | undefined;
      if (!route) return null;
      return {poolName:route.pool_name,accountName:route.account_name,email:route.email,language:(await preferences()).language};
    },
    lastChatPool:async threadId => {
      const activity = getPoolUse.get(threadId) as {pool_name:string|null;account_name:string} | undefined;
      return {poolName:activity?.pool_name ?? null,accountName:activity?.account_name ?? null,language:(await preferences()).language};
    },
    setRouting:async enabled => {
      await preferences();
      db.prepare("UPDATE router_preferences SET enabled=? WHERE id=1").run(Number(enabled));
      return enabled;
    },
    renameAccount:async ({id,name},ctx) => {
      owner(ctx);
      await safeAccountFolder(id);
      db.prepare("INSERT OR REPLACE INTO router_account_names VALUES (?,?)").run(id,name);
      return snapshot();
    },
    refreshQuotas:async (_input,ctx) => {
      owner(ctx);
      const names=(await profileNames(root)).slice(0,128);
      const accounts=await Promise.all(names.map(async id => (await credentials(id))?.kind==="chatgpt" ? id : null));
      await Promise.all(accounts.filter((id):id is string=>id!==null).slice(0,4).map(id=>refreshQuota(id,false)));
      return snapshot();
    },
    refreshQuota:async (id,ctx) => {
      owner(ctx);
      await refreshQuota(id,true);
      return snapshot();
    },
    setAccountPaused:async ({id,paused},ctx) => {
      owner(ctx);
      const directory=await safeAccountFolder(id);
      if (paused) {
        try { await writeFile(join(directory,"paused"),"",{mode:0o600,flag:"wx"}); }
        catch (error) {if ((error as NodeJS.ErrnoException).code!=="EEXIST") throw error;}
      } else await clearPause(id);
      return snapshot();
    },
    disconnectAccount:async ({id,revision},ctx) => {
      owner(ctx);
      const directory=await safeAccountFolder(id);
      if (logins.inProgress(id)) throw new Error("Complete the active sign-in first.");
      const {config,revision:currentRevision}=readConfig();
      if (revision!==currentRevision) throw new Error("The settings have changed. Refresh and try again.");
      const pools=config.pools.map(pool=>({...pool,accounts:pool.accounts.filter(account=>account!==id)}));
      // Finish the local disconnection and config update without yielding to another config writer.
      db.transaction(()=>{
        unlinkSync(join(directory,"auth.json"));
        write({...config,pools},currentRevision);
      })();
      await clearPause(id);
      db.prepare("DELETE FROM router_account_names WHERE id=?").run(id);
      quotaResults.delete(id);
      router.clearAccount(id);
      return snapshot();
    },
    renewCodex:async (profile,ctx) => {
      const current=await credentials(profile);
      if (current?.kind!=="chatgpt") throw new Error("Account not found.");
      return logins.start(profile,owner(ctx),current.account);
    },
    startLogin:async ({profile},ctx) => {
      if (await credentials(profile)) throw new Error("That profile name is taken.");
      return logins.start(profile,owner(ctx),null);
    },
    connectKey:async ({profile,key,provider},ctx) => {
      owner(ctx);
      const token=key.trim();
      if (!token || /\s/.test(token)) throw new Error("Enter an API key.");
      const endpoint = apiProviders[provider];
      let response:Response;
      try {
        response = await fetch(endpoint.base+"/models",{headers:endpoint.headers(token),redirect:"error",signal:AbortSignal.timeout(15000)});
        await response.body?.cancel();
      } catch {
        throw new Error("Could not verify the API key. Try again.");
      }
      if (!response.ok) throw new Error("The provider rejected the API key. Check its permissions and try again.");
      await mkdir(root,{mode:0o700,recursive:true});
      const dir=join(root,profile);
      try {await mkdir(dir,{mode:0o700});}
      catch (error) {if ((error as NodeJS.ErrnoException).code!=="EEXIST") throw error;}
      if (!(await lstat(dir)).isDirectory() || await credentials(profile) || logins.inProgress(profile)) {
        throw new Error("That profile name is taken. Choose another.");
      }
      const credential = provider === "OpenAI API" ? {auth_mode:"apikey", OPENAI_API_KEY:token}
        : {provider:provider==="Claude"?"anthropic":"gemini",key:token};
      await writeFile(join(dir,"auth.json"),JSON.stringify(credential),{mode:0o600,flag:"wx"});
      return null;
    },
    pollLogin:(id,ctx)=>logins.poll(id,owner(ctx)),
    cancelLogin:(id,ctx)=>logins.cancel(id,owner(ctx)),
    save:async ({config,revision}) => {
      write(config,revision);
      return snapshot();
    },
  });

  for(const provider of ["codex","claude-code"] as const) bb.providers.experimental_contributeEnv(provider,async ctx => {
    const {threadId,projectId,hostId} = ctx;
    if (!threadId || !threadPattern.test(threadId) || !await canRoute()) return [];
    if (hostId !== (await bb.sdk.system.config()).primaryHostId ||
        !destination(readConfig().config,projectId)) return [];
    register.run(threadId,projectId);
    if (provider==="claude-code") return [
      {name:"ANTHROPIC_BASE_URL",value:{serverPath:`/api/v1/plugins/${bb.pluginId}/http`},reason:"Project pool"},
      {name:"ANTHROPIC_AUTH_TOKEN",value:`${threadId}.${signature(threadId)}`,reason:"Access to the project route"},
      {name:"CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",value:"1",reason:"Authentication through the pool"},
    ];
    return [
      {name:"CODEX_OPENAI_BASE_URL",value:{serverPath:`/api/v1/plugins/${bb.pluginId}/http/v1`},reason:"Route Codex through the project pool"},
      {name:"CODEX_POOL_AUTH_TOKEN",value:`${threadId}.${signature(threadId)}`,reason:"Codex access to this chat’s pool"},
    ];
  });
  function authenticate(request:Request): Route|null {
    const token = request.headers.get("x-bb-account-pool-token") ??
      request.headers.get("authorization")?.replace(/^Bearer /,"") ?? "";
    const match = /^(thr_[a-zA-Z0-9_-]{1,120})\.([a-zA-Z0-9_-]{43})$/.exec(token);
    if (!match || !timingSafeEqual(Buffer.from(match[2]),Buffer.from(signature(match[1])))) return null;
    const row = registered.get(match[1]) as {project:string|null} | undefined;
    return row ? {threadId:match[1],projectId:row.project} : null;
  }
  const paths = [
    ["POST","/messages"],["POST","/messages/count_tokens"],["POST","/responses"],["GET","/models"],["POST","/images/generations"],["POST","/images/edits"],["POST","/alpha/search"],
  ] as const;
  for (const [method,path] of paths) {
    bb.http.route(method,`/v1${path}`,async ctx => {
      const req = ctx.req.raw;
      const route = authenticate(req);
      if (!route) return Response.json({error:{message:"Invalid chat route."}},{status:401});
      if (!await canRoute()) return Response.json({error:{message:"Request routing is turned off."}},{status:503});
      return router.request(req,route,path);
    },{auth:"none"});
  }

  bb.cli.register({
    name:"ruteza-accounts",
    summary:"Account routing and the last account used by a chat",
    commands:[{name:"chat",summary:"Show the last account used by a chat",usage:"bb ruteza-accounts chat <thread-id>"}],
    async run(argv) {
      if (argv.length === 2 && argv[0] === "chat" && threadPattern.test(argv[1])) {
        return {exitCode:0,stdout:JSON.stringify(getUse.get(argv[1]) ?? {observed:false})};
      }
      return {exitCode:1,stderr:"Usage: bb ruteza-accounts chat <thread-id>"};
    },
  });
}
