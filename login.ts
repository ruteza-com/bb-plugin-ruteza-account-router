import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, lstat, chmod, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readCredential } from "./upstream";

export type Login = {
  status:"starting"|"waiting"|"ready"|"failed"|"cancelled";
  url:string|null; code:string|null; id:string; profile:string; message:string|null;
};
type Job = {view:Login;child:ChildProcess;timer:NodeJS.Timeout;owner:string};

export function deviceLogin(root:string, onReady:(profile:string)=>void = ()=>{}) {
  const jobs = new Map<string,Job>();
  const launching = new Set<string>();
  const clear = (job:Job) => {clearTimeout(job.timer);job.view.code=null;job.view.url=null;};
  const get = (id:string,owner:string) => {
    const job=jobs.get(id);
    if (!job || job.owner !== owner) throw new Error("Sign-in session not found. Start again.");
    return job;
  };
  const inProgress=(profile:string)=>launching.has(profile) || [...jobs.values()].some(job=>job.view.profile===profile && ["starting","waiting"].includes(job.view.status));
  return {
    inProgress,
    async start(profile:string,owner:string,expected:string|null) {
      if (inProgress(profile)) {
        throw new Error("Sign-in is already in progress for this profile.");
      }
      if ([...jobs.values()].filter(job=>["starting","waiting"].includes(job.view.status)).length >= 3) {
        throw new Error("Complete one of the active sign-ins first.");
      }
      launching.add(profile);
      let stage:string;
      let directory:string;
      try {
        await mkdir(root,{mode:0o700,recursive:true});
        directory=join(root,profile);
        await mkdir(directory,{mode:0o700,recursive:true});
        if (!(await lstat(directory)).isDirectory()) throw new Error("The profile folder is unavailable.");
        stage=await mkdtemp(join(root,".login-"));
        await mkdir(join(stage,profile),{mode:0o700});
      } finally {launching.delete(profile);}
      const cleanup=()=>void rm(stage,{recursive:true,force:true}).catch(()=>{});
      const local = join(homedir(),".local","bin","codex");
      const cli = existsSync(local) ? local : "codex";
      const child=spawn(cli,["-c",'cli_auth_credentials_store="file"',"login","--device-auth"],{
        env:{PATH:process.env.PATH,HOME:process.env.HOME,CODEX_HOME:join(stage,profile),NO_COLOR:"1",TERM:"dumb"},
        stdio:["ignore","pipe","pipe"],
      });
      const view:Login={id:randomUUID(),profile,status:"starting",url:null,code:null,message:null};
      const fail=(message:string) => {clear(job);view.status="failed";view.message=message;};
      const timer=setTimeout(()=>{fail("Sign-in expired. Start again.");child.kill();},12*60_000);
      timer.unref();
      const job={view,child,timer,owner};
      jobs.set(view.id,job);
      let output="";
      const parse=(data:Buffer)=>{
        output=(output+data.toString()).slice(-8192).replace(/\x1b\[[0-9;]*m/g,"");
        const code=output.match(/\b[A-Z0-9]{3,6}-[A-Z0-9]{3,6}\b/);
        if (output.includes("https://auth.openai.com/codex/device") && code && view.status==="starting") {
          view.url="https://auth.openai.com/codex/device";view.code=code[0];view.status="waiting";
        }
      };
      child.stdout?.on("data",parse);child.stderr?.on("data",parse);
      child.on("error",()=>{fail("Could not start Codex CLI.");});
      child.on("close",async exit=>{
        try {
          if (!["starting","waiting"].includes(view.status)) return;
          clear(job);
          if (exit!==0) {fail("Codex could not sign in. Check that device code sign-in is enabled in ChatGPT security settings.");return;}
          const auth=join(stage,profile,"auth.json");
          if (!(await lstat(auth)).isFile()) throw new Error();
          await chmod(auth,0o600);
          const credential=await readCredential(stage,profile);
          if (!credential) {fail("Codex did not save a usable profile.");return;}
          if (expected && (credential.kind!=="chatgpt" || credential.account!==expected)) {
            fail("A different ChatGPT account was selected. Sign in with the intended account.");
            return;
          }
          if (view.status === "cancelled") return;
          await rename(auth,join(directory,"auth.json"));
          onReady(profile);
          view.status="ready";
        } catch {fail("Codex did not save the sign-in file.");}
        finally {cleanup();}
      });
      for (const [id,older] of jobs) {
        if (jobs.size<=32) break;
        if (!["starting","waiting"].includes(older.view.status)) jobs.delete(id);
      }
      return {...view};
    },
    poll:(id:string,owner:string)=>({...get(id,owner).view}),
    cancel(id:string,owner:string) {
      const job=get(id,owner);
      if (["starting","waiting"].includes(job.view.status)) {
        clear(job);job.view.status="cancelled";job.child.kill();
      }
      return {...job.view};
    },
    stop() {
      for (const job of jobs.values()) {clear(job);if (["starting","waiting"].includes(job.view.status)) job.child.kill();}
      jobs.clear();
    },
  };
}
