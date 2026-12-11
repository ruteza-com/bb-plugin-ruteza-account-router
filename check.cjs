const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { createServer } = require("node:http");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, mkdir, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { randomUUID } = require("node:crypto");

async function main() {
  const temp = await mkdtemp(join(tmpdir(),"ruteza-local-check-"));
  const home = join(temp,"codex");
  await mkdir(home);
  const old = require("node:os").homedir;
  require("node:os").homedir = () => temp;
  require("node:module").syncBuiltinESMExports();
  const plugin = (await import("./dist/server.js")).default;
  require("node:os").homedir = old;
  require("node:module").syncBuiltinESMExports();
  for (const id of ["one","two","outside"]) {
    const dir = join(temp,".ruteza-ai","account-router","accounts",id);
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,"auth.json"),JSON.stringify({OPENAI_API_KEY:"demo-"+id}),{mode:0o600});
  }
  let resolver, rpc, cli;
  let enabled = true, builtIn = false;
  const routes = new Map();
  const projectId = "proj_check";
  const threadId = "thr_same";
  const database = new DatabaseSync(":memory:");
  const db = {prepare:sql => database.prepare(sql),transaction:fn => (...args) => {
    database.exec("BEGIN");try {const result=fn(...args);database.exec("COMMIT");return result;}catch(e){database.exec("ROLLBACK");throw e;}
  }};
  plugin({
    pluginId:"ruteza-account-router",
    server:{loopbackBaseUrl:"http://127.0.0.1:38886"},
    providers:{experimental_contributeEnv:(id, callback) => {if(id==="codex") resolver = callback;}},
    sdk:{threads:{get:async()=>({providerId:"codex",projectId})},system:{config:async () => ({primaryHostId:"main"})},plugins:{list:async () => ({plugins:[{id:"account-pool",enabled:builtIn}]})},
      projects:{list:async () => [{id:projectId,name:"Test project"}]}},
    settings:{define:() => ({get:async () => ({enabled})})},
    storage:{database:() => db,migrate:(_db,migrations) => migrations.forEach(sql=>database.exec(sql))},
    rpc:{register:(_contract,handlers) => rpc = handlers},
    http:{route:(method,path,handler) => routes.set(method + " " + path,handler)},
    cli:{register:command => cli=command},
    onDispose:() => {},
  });
  const globalFetch = global.fetch;
  global.fetch = async (target,init) => {
    assert.equal(target,"https://api.openai.com/v1/models");
    assert.equal(init.headers.authorization,"Bearer demo-api");
    return Response.json({data:[]});
  };
  try {
    await rpc.connectKey({profile:"api",provider:"OpenAI API",key:"demo-api"},{experimental_user:{id:"owner"}});
    const account = (await rpc.read()).accounts.find(account => account.id==="api");
    assert.equal(account.connection,"OpenAI API");
    assert.equal(account.provider,"Codex");
    assert.equal(account.connected,true);
    assert.ok(!JSON.stringify(account).includes("demo-api"));
  } finally {global.fetch = globalFetch;}
  const primary = randomUUID();
  const other = randomUUID();
  const config = {defaultPool:other,assignments:{[projectId]:primary},pools:[
    {id:primary,name:"Test project",strategy:"order",accounts:["one","two"]},
    {id:other,name:"Shared",strategy:"order",accounts:["outside"]},
  ]};
  const save = async () => {const view = await rpc.read(); return rpc.save({config,revision:view.revision});};
  await save();
  assert.equal((await resolver({threadId,projectId,hostId:"remote"})).length,0);
  const scope={threadId,projectId};
  await assert.rejects(rpc.modelRouterAccess(scope,{experimental_caller:{kind:"client"}}));
  const evaluator=await rpc.modelRouterAccess(scope,{experimental_caller:{kind:"plugin",pluginId:"ruteza-auto-model"}});
  const evaluatorId=evaluator.token.split(".")[0];
  assert.notEqual(evaluatorId,threadId);
  assert.equal(database.prepare("SELECT project FROM router_routes WHERE thread=?").get(evaluatorId).project,projectId);
  builtIn = true;
  assert.equal((await resolver({threadId,projectId,hostId:"main"})).length,2);
  builtIn = false;
  const entries = await resolver({threadId,projectId,hostId:"main"});
  const token = entries.find(e=>e.name==="CODEX_POOL_AUTH_TOKEN").value;
  const base = entries.find(e=>e.name==="CODEX_OPENAI_BASE_URL").value.serverPath;
  const observed = [];
  const blocked = new Set();
  const originalFetch = global.fetch;
  global.fetch = async (target,init) => {
    assert.equal(new URL(target).origin,"https://api.openai.com");
    const account = init.headers.get("authorization").replace("Bearer demo-","");
    if (new URL(target).pathname.endsWith("/models")) return Response.json({models:[]});
    const body = JSON.parse(new TextDecoder().decode(init.body));
    observed.push({account,body});
    if (blocked.has(account)) return Response.json({error:{message:"limit"}},{status:429,headers:{"retry-after":"60"}});
    const index = observed.length;
    const message = {id:"msg_"+index,type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"Reply "+account,annotations:[]}]};
    const response = {id:"resp_"+index,object:"response",created_at:1700000000,status:"completed",model:"gpt-5.3-codex",output:[message],usage:{input_tokens:4,input_tokens_details:{cached_tokens:0},output_tokens:2,output_tokens_details:{reasoning_tokens:0},total_tokens:6}};
    const events = [
      {type:"response.created",response:{...response,status:"in_progress",output:[]}},
      {type:"response.output_item.added",output_index:0,item:{...message,status:"in_progress",content:[]}},
      {type:"response.output_text.delta",item_id:message.id,output_index:0,content_index:0,delta:"Reply "+account},
      {type:"response.output_item.done",output_index:0,item:message},
      {type:"response.completed",response},
    ];
    return new Response(events.map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),{headers:{"content-type":"text/event-stream","x-codex-primary-used-percent":"40"}});
  };
  const server = createServer(async (req,res) => {
    try {
      const url = new URL(req.url,"http://127.0.0.1");
      const path = url.pathname.replace(base,"/v1");
      const handler = routes.get(req.method+" "+path);
      if (!handler) {res.writeHead(404).end();return;}
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const response = await handler({req:{raw:new Request(url,{method:req.method,headers:req.headers,body})}});
      res.writeHead(response.status,Object.fromEntries(response.headers));
      if (response.body) for await (const part of response.body) res.write(part);
      res.end();
    } catch (error) {console.error(error);res.writeHead(500).end();}
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url = "http://127.0.0.1:"+server.address().port+base;
  const args = ["app-server","-c",'model_provider="bb-account-pool"',"-c",'model_providers.bb-account-pool.name="OpenAI"',"-c",'model_providers.bb-account-pool.base_url="'+url+'"',
    "-c",'model_providers.bb-account-pool.env_key="CODEX_POOL_AUTH_TOKEN"',"-c",'model_providers.bb-account-pool.wire_api="responses"',
    "-c","model_providers.bb-account-pool.supports_websockets=false","-c","model_providers.bb-account-pool.requires_openai_auth=true",
    "-c",'model_providers.bb-account-pool.env_http_headers.x-bb-account-pool-token="CODEX_POOL_AUTH_TOKEN"'];
  const child = spawn("codex",args,{env:{PATH:process.env.PATH,CODEX_HOME:home,CODEX_POOL_AUTH_TOKEN:token},stdio:["pipe","pipe","pipe"]});
  let stderr = "";
  child.stderr.on("data",chunk => {stderr += chunk;});
  let id = 0;
  const pending = new Map();
  const completed = [];
  createInterface({input:child.stdout}).on("line",line => {
    const message = JSON.parse(line);
    if (message.method === "turn/completed") completed.push(message.params.turn);
    if (pending.has(message.id)) {
      const {resolve,reject}=pending.get(message.id);pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));else resolve(message.result);
    }
  });
  const send = (method,params) => new Promise((resolve,reject) => {
    const key = ++id;
    pending.set(key,{resolve,reject});
    child.stdin.write(JSON.stringify({id:key,method,params})+"\n");
    setTimeout(() => {if (pending.delete(key)) reject(new Error("Timeout "+method));},4000).unref();
  });
  async function turn(chat,text,count) {
    await send("turn/start",{threadId:chat,input:[{type:"text",text,text_elements:[]}]});
    for (let i=0; i<100 && completed.length<count; i++) await new Promise(resolve=>setTimeout(resolve,70));
    assert.equal(completed.length,count,stderr);
    assert.equal(completed[count-1].status,"completed",JSON.stringify(completed[count-1]));
  }

  try {
    assert.equal((await originalFetch(url+"/responses",{method:"POST",body:"{}"})).status,401);
    await send("initialize",{clientInfo:{name:"local-router-check",version:"0.1"},capabilities:{experimentalApi:true}});
    child.stdin.write(JSON.stringify({method:"initialized"})+"\n");
    const start = await send("thread/start",{model:"gpt-5.3-codex",cwd:temp,approvalPolicy:"never",sandbox:"read-only"});
    const chat = start.thread.id;
    await turn(chat,"First request",1);
    assert.equal(observed[0].account,"one");
    assert.equal(JSON.parse((await cli.run(["chat",threadId])).stdout).account,"one");
    config.pools[0].accounts = ["api","one"];
    await save();
    await turn(chat,"Second request after reordering",2);
    assert.equal(observed[1].account,"api");
    assert.match(JSON.stringify(observed[1].body),/First request/);
    assert.match(JSON.stringify(observed[1].body),/Reply one/);
    assert.equal(JSON.parse((await cli.run(["chat",threadId])).stdout).account,"api");
    blocked.add("api");
    await turn(chat,"Fallback check",3);
    assert.deepEqual(observed.slice(2).map(row=>row.account),["api","one"]);
    blocked.add("one");
    const failure = await originalFetch(url+"/responses",{method:"POST",headers:{"x-bb-account-pool-token":token},body:"{}"});
    assert.equal(failure.status,429);
    assert.equal(observed.some(row=>row.account==="outside"),false);
    await rpc.setRouting(false);
    assert.equal((await originalFetch(url+"/responses",{method:"POST",headers:{"x-bb-account-pool-token":token},body:"{}"})).status,503);
    console.log("OK: Codex app-server, same chat, new account after reorder, context retained, fallback stays in the pool.");
  } finally {child.kill();server.close();global.fetch=originalFetch;}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
