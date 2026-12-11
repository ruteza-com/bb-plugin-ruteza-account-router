const {mkdtempSync,mkdirSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
async function main(){
 const home=mkdtempSync(join(tmpdir(),'ruteza-standalone-'));
 const config=require('./example-config.json');
 for(const [name,provider] of [['work','openai'],['claude-work','anthropic'],['gemini-work','gemini']]){
   const dir=join(home,'.ruteza-ai','account-router','accounts',name);
   mkdirSync(dir,{recursive:true});
   const profile=provider==='openai'?{OPENAI_API_KEY:'synthetic-openai'}:{provider,key:'synthetic-'+provider};
   writeFileSync(join(dir,'auth.json'),JSON.stringify(profile),{mode:0o600});
 }
 const file=join(home,'settings.json');writeFileSync(file,JSON.stringify(config));
 const stub=join(home,'provider.mjs');
 writeFileSync(stub,`globalThis.fetch=async (url,options)=>{const u=new URL(url);return Response.json({host:u.hostname,which:options.headers.get("x-api-key")||options.headers.get("authorization")})}`);
 const port=46000+Math.floor(Math.random()*12000);
 const token=randomBytes(32).toString('hex');
 const child=spawn(process.execPath,['--import',stub,'dist/standalone.mjs',file,'ruteza'],{env:{HOME:home,PATH:process.env.PATH,RUTEZA_ROUTER_TOKEN:token,RUTEZA_ROUTER_PORT:String(port)},stdio:'ignore'});
 try{
  const base='http://127.0.0.1:'+port+'/v1/';
  let started=false;
  for(let i=0;i<80;i++){try{assert.equal((await fetch(base+'models')).status,401);started=true;break;}catch{await new Promise(r=>setTimeout(r,40));}}
  assert.ok(started);
  for(const [path,host,credential] of [['responses','api.openai.com','Bearer synthetic-openai'],['messages','api.anthropic.com','synthetic-anthropic'],['chat/completions','generativelanguage.googleapis.com','Bearer synthetic-gemini']]){
   const response=await fetch(base+path,{method:'POST',headers:{authorization:'Bearer '+token},body:'{}'});
   assert.equal(response.status,200);assert.deepEqual(await response.json(),{host,which:credential});
  }
  console.log('OK: standalone process, three providers, credential isolation, client authentication.');
 }finally{child.kill();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
