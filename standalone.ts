import {createServer} from "node:http";
import {Readable} from "node:stream";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {homedir} from "node:os";
import {timingSafeEqual,createHash} from "node:crypto";
import {configSchema} from "./policy";
import {createRouter} from "./router";
import {readActiveCredential,send} from "./upstream";

// A standalone instance serves a single project so callers cannot select another project's pool.
const [configFile,projectId]=process.argv.slice(2);
const secret=process.env.RUTEZA_ROUTER_TOKEN;
if (!configFile || !projectId || !secret || secret.length<32) {
  throw new Error("Provide a settings file, a project ID, and a RUTEZA_ROUTER_TOKEN of at least 32 characters.");
}
const digest=(value:string)=>createHash("sha256").update(value).digest();
const expected=digest(secret);
const root=join(homedir(),".ruteza-ai","account-router","accounts");
const config=()=>configSchema.parse(JSON.parse(readFileSync(configFile,"utf8")));
config();
const router=createRouter({config,credential:id=>readActiveCredential(root,id),send});
const paths=new Set(["POST /v1/chat/completions","POST /v1/responses","POST /v1/messages","POST /v1/messages/count_tokens","GET /v1/models"]);
const server=createServer(async (req,res)=>{
  const abort=new AbortController();
  res.on("close",()=>abort.abort());
  try {
    const url=new URL(req.url ?? "/","http://localhost");
    if (!paths.has(req.method+" "+url.pathname)){res.writeHead(404).end();return;}
    const authorization=req.headers.authorization?.replace(/^Bearer /,"") ?? req.headers["x-api-key"];
    if(typeof authorization!=="string" || !timingSafeEqual(expected,digest(authorization))){res.writeHead(401).end();return;}
    const headers=new Headers();
    for(const [name,value] of Object.entries(req.headers)) if(typeof value==="string") headers.set(name,value);
    const options:RequestInit & {duplex:"half"}={method:req.method,headers,duplex:"half",signal:abort.signal};
    if(req.method==="POST") options.body=Readable.toWeb(req) as ReadableStream<Uint8Array>;
    const response=await router.request(new Request(url,options),{projectId,threadId:"local"},url.pathname.slice(3));
    res.writeHead(response.status,Object.fromEntries(response.headers));
    if(response.body) Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]).on("error",()=>res.destroy()).pipe(res);
    else res.end();
  } catch {if(!res.headersSent)res.writeHead(503);res.end();}
});
server.listen(Number(process.env.RUTEZA_ROUTER_PORT ?? 43127),"127.0.0.1");
