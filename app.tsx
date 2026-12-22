import { orderedAccounts } from "./policy";
import { Select } from "./select";
import { definePluginApp, useRpc, type ExperimentalMessageMetadataProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type { contract, Config, Pool, SettingsView } from "./contract";
import { errorMessage, translate, type Language } from "./locale";
import "./style.css";

function SettingsDialog({title,onClose,children}:{title:string;onClose:()=>void;children:import("react").ReactNode}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const card=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const position=()=>{
      const panel=dialog.current?.closest(".ruteza-pools")?.getBoundingClientRect();
      if(!panel || !card.current)return;
      const width=Math.min(560,Math.max(260,panel.width-24),window.innerWidth-24);
      const left=Math.max(12,Math.min(panel.left+(panel.width-width)/2,window.innerWidth-width-12));
      const top=Math.max(12,Math.min(panel.top+12,window.innerHeight-180));
      Object.assign(card.current.style,{left:left+"px",top:top+"px",width:width+"px",maxHeight:(window.innerHeight-top-12)+"px"});
    };
    dialog.current?.showModal();position();
    window.addEventListener("resize",position);
    return ()=>window.removeEventListener("resize",position);
  },[]);
  return <dialog ref={dialog} className="rz-account-dialog" onCancel={event=>{event.preventDefault();onClose();}} onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
    <div ref={card} className="rz-account-popover"><div className="rz-dialog-heading"><h3>{title}</h3><button type="button" onClick={onClose} aria-label={title+" ×"}>×</button></div>{children}</div>
  </dialog>;
}
type View = keyof typeof sections;
const sections = {general:"General",projects:"Projects",pools:"Pools",accounts:"Accounts"} as const;
type LoginState = {id:string;profile:string;status:"starting"|"waiting"|"ready"|"failed"|"cancelled";code:string|null;url:string|null;message:string|null};
function Settings() {
  const rpc = useRpc<typeof contract>();
  const [language,setLanguage]=useState<Language>("en");
  const t=(source:string,values?:Record<string,string|number>)=>translate(language,source,values);
  const [view,setView] = useState<SettingsView|null>(null);
  const [draft,setDraft] = useState<Config|null>(null);
  const [tab,setTab] = useState<View>("general");
  const [current,setCurrent] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [copyStatus,setCopyStatus]=useState<"idle"|"copied"|"failed">("idle");
  const [login,setLogin] = useState<LoginState|null>(null);
  const [provider,setProvider]=useState<"Codex"|"OpenAI API"|"Claude"|"Gemini">("Codex");
  const [connectedProvider,setConnectedProvider]=useState("");
  const [apiKey,setApiKey]=useState("");
  const [profile,setProfile] = useState("");
  const dragFromControl=useRef(false);
  const [dragged,setDragged]=useState<string|null>(null);
  const [dropTarget,setDropTarget]=useState<string|null>(null);
  const [selectedAccount,setSelectedAccount]=useState<string|null>(null);
  const [confirmDisconnect,setConfirmDisconnect]=useState<string|null>(null);
  const [quotaLoading,setQuotaLoading]=useState(false);
  const [refreshingAccount,setRefreshingAccount]=useState<string|null>(null);
  const loginPanel=useRef<HTMLElement>(null);
  useEffect(()=>{
    if (login) loginPanel.current?.scrollIntoView({block:"nearest"});
  },[login?.id]);
  const [showNew,setShowNew] = useState(false);
  const dirty = !!view && !!draft && JSON.stringify(view.config)!==JSON.stringify(draft);
  const pending = login?.status==="waiting" || login?.status==="starting";

  async function refresh(preserve=false) {
    try {
      const next = await rpc.call("read",null);
      setView(previous => preserve && previous ? {...previous,accounts:next.accounts} : next);
      if (!preserve) {setDraft(next.config);setLanguage(next.language);}
    } catch (error) {setMessage(errorMessage(error,"Could not load router settings."));}
  }
  useEffect(()=>{void refresh();},[]);
  useEffect(()=>{
    if (!pending || !login) return;
    let disposed=false;
    const run=async()=>{
      try {
        const next=await rpc.call("pollLogin",login.id);
        if (disposed) return;
        if (next.status==="ready") {
          finishConnection("Codex", next.profile);
          return;
        }
        setLogin(next);
      } catch (error) {if (!disposed) setMessage(errorMessage(error,"Could not check sign-in status."));}
    };
    const timer=setInterval(()=>void run(),1500);
    return ()=>{disposed=true;clearInterval(timer);};
  },[pending,login?.id]);

  function updateAccounts(next:SettingsView) {
    setView(previous=>previous ? {...previous,accounts:next.accounts} : next);
  }
  useEffect(()=>{
    if (tab!=="accounts") return;
    let disposed=false;
    setQuotaLoading(true);
    void rpc.call("refreshQuotas",null).then(next=>{
      if (!disposed) updateAccounts(next);
    }).catch(error=>{
      if (!disposed) setMessage(errorMessage(error,"Could not load account limits."));
    }).finally(()=>{if (!disposed) setQuotaLoading(false);});
    return ()=>{disposed=true;};
  },[tab]);

  async function actions<T>(action:()=>Promise<T>,after?:(value:T)=>void) {
    setBusy(true);setMessage("");
    try {const value=await action();after?.(value);}
    catch (error) {setMessage(errorMessage(error,"Could not complete the action."));}
    finally {setBusy(false);}
  }
  function changeLanguage(next:Language) {
    if (next === language) return;
    const previous = language;
    setLanguage(next);
    setBusy(true);
    void rpc.call("setLanguage",next).catch(() => {
      setLanguage(previous);
      setMessage("Could not change language.");
    }).finally(()=>setBusy(false));
  }
  function toggleRouting() {
    if (!view) return;
    void actions(()=>rpc.call("setRouting",!view.active),active=>setView({...view,active}));
  }
  function resetConnection() {
    setShowNew(false);
    setCopyStatus("idle");
    setLogin(null);
    setProfile("");
    setApiKey("");
    setProvider("Codex");
  }
  function finishConnection(connected: string, accountId?:string) {
    resetConnection();
    setConnectedProvider(connected);
    setMessage("{provider} account connected.");
    if (!accountId) { void refresh(true); return; }
    setQuotaLoading(true);
    void rpc.call("refreshQuota",accountId).then(next=>{
      updateAccounts(next);
      if (next.accounts.find(account=>account.id===accountId)?.quotaStatus==="auth") {
        setMessage("ChatGPT still requires sign-in for this account.");
      }
    }).catch(error=>setMessage(errorMessage(error,"Could not load account limits.")))
      .finally(()=>setQuotaLoading(false));
  }
  async function refreshAccountLimits(id:string) {
    setRefreshingAccount(id);
    setMessage("");
    try {
      const next=await rpc.call("refreshQuota",id);
      updateAccounts(next);
      const status=next.accounts.find(account=>account.id===id)?.quotaStatus;
      setMessage(status==="available" ? "Limits updated." : status==="auth"
        ? "Sign in again to check limits." : "ChatGPT did not return quota data. Try refreshing.");
    } catch (error) {
      setMessage(errorMessage(error,"Could not load account limits."));
    } finally {setRefreshingAccount(null);}
  }
  const start = (input:{profile:string})=>void actions(()=>rpc.call("startLogin",input),setLogin);
  if (!view || !draft) return <p role="status" translate="no" lang={language}>{t(message || "Loading pools…")}</p>;
  const pool = draft.pools.find(p=>p.id===current);
  const options = draft.pools.map(p=><option key={p.id} value={p.id}>{<span translate="no">{p.name}</span>}</option>);
  const names = new Map(view.accounts.map(account=>[account.id,account]));
  const poolLabel=(id:string)=>draft.pools.find(pool=>pool.id===id)?.name ?? t("No pool");
  const updatePool=(next:Pool)=>setDraft({...draft,pools:draft.pools.map(p=>p.id===next.id ? next : p)});
  const ordered=pool ? orderedAccounts(pool) : [];
  const used=pool && [draft.defaultPool,...Object.values(draft.assignments)].includes(pool.id);
  function reorder(source:string,target:string) {
    if (!pool || source===target || !ordered.includes(source) || !ordered.includes(target)) return;
    const accounts=ordered.filter(id=>id!==source);
    accounts.splice(ordered.indexOf(target),0,source);
    updatePool({...pool,accounts,priorities:Object.fromEntries(accounts.map((id,index)=>[id,index+1]))});
  }
  function changePriority(id:string,value:string) {
    if (!pool) return;
    const priority=Number(value);
    if (!Number.isInteger(priority) || priority<1 || priority>9999) {
      setMessage("Enter a priority from 1 to 9999.");
      return;
    }
    const priorities=Object.fromEntries(ordered.map((account,index)=>[account,pool.priorities?.[account] ?? index+1]));
    priorities[id]=priority;
    updatePool({...pool,priorities});
    setMessage("");
  }
  function createPool() {
    if (!draft) return;
    let count=1;
    while (draft.pools.some(p=>p.name===`${t("Pool")} ${count}`)) count++;
    const next:Pool={id:crypto.randomUUID(),name:`${t("Pool")} ${count}`,strategy:"order",accounts:[]};
    setDraft({...draft,pools:[...draft.pools,next]});setCurrent(next.id);
  }
  function save() {
    if (!draft || !view) return;
    void actions(()=>rpc.call("save",{revision:view.revision,config:draft}),next=>{
      setView(next);setDraft(next.config);setCurrent("");setMessage("Settings saved. The next request will use the new order.");
    });
  }
  return <section className="ruteza-pools" translate="no" lang={language}>
    <header className="rz-heading"><div><h2>Ruteza Account Router</h2><p className="rz-hint">{t("Account pools")}</p></div><div className="rz-controls rz-preferences">
      <label className="rz-routing-switch">
        <span>{t("Account pools")}</span>
        <button type="button" role="switch" aria-checked={view.active} aria-label={t("Use account pools")}
          title={t(view.active ? "Requests use the account pool assigned to each project." : "Enable pools to use the accounts you added for your projects.")}
          disabled={busy} onClick={toggleRouting}><span aria-hidden="true"/></button>
      </label>
      <label className="rz-language"><span>{t("Language")}</span><Select aria-label={t("Language")} value={language} disabled={busy} onChange={event=>changeLanguage(event.target.value as Language)}><option value="en">English</option><option value="ru">Русский</option></Select></label>
    </div></header>
    {view.active && <><nav className="rz-tabs" aria-label={t("Router settings sections")}>{Object.entries(sections).map(([id,name])=>
      <button key={id} type="button" aria-current={tab===id ? "page" : undefined} onClick={()=>setTab(id as View)}>{t(name)}</button>)}</nav>
    <fieldset disabled={busy}>

      {tab==="general" && <div className="rz-stack">
        <section className="rz-welcome">
          <div className="rz-welcome-top"><span className="rz-welcome-brand">RUTEZA AI</span><a className="rz-site-link" href="https://ruteza.com/" target="_blank" rel="noopener noreferrer" aria-label={t("Visit Ruteza website")}>ruteza.com</a></div>
          <h3>{t("Your accounts, organized for every project")}</h3>
          <p className="rz-hint">{t("Connect accounts, combine them into pools, and choose which pool each project uses. Set account priorities and track the remaining limits in one place.")}</p>
          <div className="rz-overview-stats">
            <button type="button" onClick={()=>setTab("accounts")}><strong>{view.accounts.length}</strong><span>{t("Accounts")}</span></button>
            <button type="button" onClick={()=>setTab("pools")}><strong>{draft.pools.length}</strong><span>{t("Pools")}</span></button>
            <button type="button" onClick={()=>setTab("projects")}><strong>{view.projects.length}</strong><span>{t("Projects")}</span></button>
          </div>
        </section>
        <section className="rz-stack">
          <div><h3>{t("Default pool")}</h3><p className="rz-hint">{t("Used by projects without their own pool assignment. You can override it in Projects.")}</p></div>
          <div className="rz-box">
          <label className="rz-row rz-default"><span><strong>{t("Default")}</strong><small>{t("For projects that inherit the default pool")}</small></span><Select emptyLabel={t("Select")} value={draft.defaultPool} onChange={event=>setDraft({...draft,defaultPool:event.target.value})}><option value="off">{t("No pool")}</option>{options}</Select></label>
          </div>
          <p className="rz-hint">{draft.defaultPool==="off" ? t("No default pool selected. Projects without an override use their regular sign-in.") : t("Selection method: {method}",{method:t(draft.pools.find(item=>item.id===draft.defaultPool)?.strategy==="limit" ? "Remaining quota" : "Priority order")})}</p>
          {!draft.pools.length && <button type="button" onClick={()=>setTab("pools")}>{t("Create your first pool")}</button>}
        </section>
        <section className="rz-general-note"><h4>{t("How account selection works")}</h4><p className="rz-hint">{t("Each new request uses the current pool settings. Changing priorities applies to the next request, including in an existing chat. Accounts are selected for the requested provider.")}</p></section>
      </div>}
      {tab==="projects" && <div className="rz-stack">
        <div><h3>{t("Pools by project")}</h3><p className="rz-hint">{t("Assign a pool to each project.")}</p></div>
        <div className="rz-box">

          {view.projects.map(item=><label className="rz-row" key={item.id}><span><strong translate="no">{item.name}</strong>{item.folder && <small translate="no">{item.folder}</small>}</span><Select emptyLabel={t("Select")} value={draft.assignments[item.id] ?? "inherit"} onChange={event=>{
            const assignments={...draft.assignments};
            if (event.target.value==="inherit") delete assignments[item.id];
            else assignments[item.id]=event.target.value;
            setDraft({...draft,assignments});
          }}><option value="inherit">{t("Default")} · {poolLabel(draft.defaultPool)}</option>{options}<option value="off">{t("No pool")}</option></Select></label>)}
        </div>

      </div>}
      {tab==="pools" && <div className="rz-stack">
        <div className="rz-heading rz-accounts-heading">
          <div className="rz-accounts-title"><h3>{t("Account pools")}</h3><span className="rz-account-count">{t("Total pools: {count}",{count:draft.pools.length})}</span></div>
          <button type="button" className="rz-primary" onClick={()=>{setMessage("");createPool();}}>{t("Create pool")}</button>
        </div>
        <div className="rz-box">{draft.pools.length ? draft.pools.map(item=><div className="rz-account-item" key={item.id}>
          <button type="button" className="rz-account-summary rz-pool-summary" aria-haspopup="dialog" onClick={()=>{setMessage("");setCurrent(item.id);}}>
            <span className="rz-account-identity"><strong translate="no">{item.name.trim() || t("Pool name")}</strong></span>
            <span className="rz-account-metric"><small>{t("Accounts")}</small><strong>{item.accounts.length}</strong></span>
            <span className="rz-account-metric"><small>{t("Account selection")}</small><strong>{t(item.strategy==="order" ? "Priority order" : "Remaining quota")}</strong></span>
          </button>
        </div>) : <p className="rz-empty rz-hint">{t("Create a pool and add your connected accounts.")}</p>}</div>
        {pool && <SettingsDialog title={pool.name.trim() || t("Pool settings")} onClose={()=>setCurrent("")}>
          <div className="rz-stack">
          <div className="rz-pool-settings">          <label className="rz-field">{t("Pool name")}<input maxLength={64} value={pool.name} onChange={event=>updatePool({...pool,name:event.target.value})}/></label>
          <label className="rz-field">{t("Account selection")}<Select value={pool.strategy} onChange={event=>updatePool({...pool,strategy:event.target.value as Pool["strategy"]})}>
            <option value="order">{t("Priority order")}</option><option value="limit">{t("Remaining quota")}</option></Select></label>
          <p className="rz-hint">{t(pool.strategy==="order" ? "The router uses the first available account for the selected provider." : "Priority order applies until comparable quota data is available.")}</p>
          </div>
          <label className="rz-field">{t("Add to pool")}<Select value="" onChange={event=>{
            const id=event.target.value;
            if (!id) return;
            const priorities=Object.fromEntries(ordered.map((account,index)=>[account,pool.priorities?.[account] ?? index+1]));
            priorities[id]=Math.min(9999,Math.max(0,...Object.values(priorities))+1);
            updatePool({...pool,accounts:[...ordered,id],priorities});
          }}>
            <option value="">{t("Select an account")}</option>{view.accounts.filter(account=>account.connected && !ordered.includes(account.id)).map(account=><option key={account.id} value={account.id}>{<span translate="no">{account.label}</span>}</option>)}</Select></label>
          <div className="rz-stack"><div><h4>{t("Account priority")}</h4>
            <p className="rz-hint">{t("Drag an account row to move it. You can also enter a priority number. Lower numbers go first.")}</p></div>
            <div className="rz-box">
              {ordered.length ? ordered.map((id,index)=><div className={`rz-member rz-sortable ${dropTarget===id ? (ordered.indexOf(dragged ?? "")<index ? "rz-drop-after" : "rz-drop-before") : ""} ${dragged===id ? "rz-dragging" : ""}`} key={id}
                draggable={!busy && ordered.length>1}
                onPointerDown={event=>{dragFromControl.current=!!(event.target as Element).closest("button,input,label");}}
                onDragStart={event=>{
                  if(dragFromControl.current){event.preventDefault();return;}
                  event.dataTransfer.effectAllowed="move";
                  event.dataTransfer.setData("text/plain",id);
                  setDragged(id);
                }}
                onDragEnd={()=>{setDragged(null);setDropTarget(null);}}
                onDragOver={event=>{
                  if(!dragged || dragged===id)return;
                  event.preventDefault();event.dataTransfer.dropEffect="move";setDropTarget(id);
                }}
                onDrop={event=>{
                  event.preventDefault();
                  if(dragged)reorder(dragged,id);
                  setDragged(null);setDropTarget(null);
                }}>
                <span className="rz-drag-grip" aria-hidden="true">⠿</span>
                <div><strong translate="no">{names.get(id)?.label ?? id}</strong><small>{names.get(id)?.connection} · {t(names.get(id)?.status ?? "Sign-in required")}</small></div>
                <div className="rz-controls rz-member-actions">
                  <label className="rz-priority"><span>{t("Priority")}</span><input type="number" min={1} max={9999} step={1}
                    aria-label={t("Priority for {name}",{name:names.get(id)?.label ?? id})}
                    key={id+":"+(pool.priorities?.[id] ?? index+1)}
                    defaultValue={pool.priorities?.[id] ?? index+1}
                    onBlur={event=>{
                      const input=event.currentTarget;
                      if (!input.validity.valid || !input.value) {
                        input.value=String(pool.priorities?.[id] ?? index+1);
                        setMessage("Enter a priority from 1 to 9999.");
                        return;
                      }
                      changePriority(id,input.value);
                    }}
                    onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();event.currentTarget.blur();}}}/></label>
                  <button type="button" onClick={()=>{
                    const priorities={...pool.priorities};delete priorities[id];
                    updatePool({...pool,accounts:ordered.filter(item=>item!==id),priorities});
                  }}>{t("Remove")}</button>
                </div>
              </div>) : <p className="rz-empty rz-hint">{t("Add accounts above, then set their priority here.")}</p>}
            </div>
          </div>
          {!view.accounts.some(account=>account.connected) && <div><button type="button" onClick={()=>{setCurrent("");setTab("accounts");}}>{t("Connect an account")}</button></div>}
          {used && <p className="rz-hint">{t("This pool is assigned to projects.")}</p>}
          {message && <p role="status">{t(message)}</p>}
          <div className="rz-controls rz-pool-actions">
            <button type="button" className="rz-primary" disabled={busy || !dirty || !pool.name.trim()} onClick={save}>{t("Save")}</button>
            <button type="button" disabled={!!used || busy} onClick={()=>{
              setDraft({...draft,pools:draft.pools.filter(p=>p.id!==pool.id)});
              setCurrent("");
            }}>{t("Delete pool")}</button>
          </div>
          </div>
        </SettingsDialog>}

      </div>}
      {tab==="accounts" && <div className="rz-stack">
        <div className="rz-heading rz-accounts-heading"><div className="rz-accounts-title"><h3>{t("Accounts")}</h3><span className="rz-account-count">{t("Connected: {count}",{count:view.accounts.filter(account=>account.connected).length})}</span><span className="rz-account-count rz-account-count-muted">{t("In pools: {count}",{count:view.accounts.filter(account=>account.connected && draft.pools.some(pool=>pool.accounts.includes(account.id))).length})}</span></div><button className="rz-primary" type="button" disabled={pending || showNew} onClick={()=>{
          setMessage("");
          setLogin(null);
          setShowNew(true);
        }}>{t("Connect new account")}</button></div>
        {showNew && !pending && <form className="rz-box rz-preview" noValidate onSubmit={event=>{event.preventDefault();
            if(!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,47}$/u.test(profile)){
              setMessage("Use letters, numbers, spaces, underscores, or hyphens. Start with a letter or number.");
              return;
            }
            if(provider==="Codex"){start({profile});return;}
            if(!apiKey.trim()){setMessage("The API key is required.");return;}
            void actions(()=>rpc.call("connectKey",{profile,key:apiKey,provider}),()=>finishConnection(provider));}}>
          <label className="rz-field">{t("Provider")}<Select value={provider} onChange={event=>{setProvider(event.target.value as typeof provider);setApiKey("");}}><option value="Codex">{t("Codex via ChatGPT")}</option><option>OpenAI API</option><option>Claude</option><option>Gemini</option></Select></label>
          {provider!=="Codex" && <label className="rz-field">{t(provider==="OpenAI API" ? "OpenAI API key" : provider==="Claude" ? "Anthropic API key" : "Gemini API key")}<input type="password" autoComplete="off" spellCheck={false} required value={apiKey} onChange={e=>setApiKey(e.target.value)}/></label>}
          <label className="rz-field">{t("Account name")}<input required maxLength={48} aria-describedby="profile-help" value={profile} onChange={event=>setProfile(event.target.value)} placeholder="my-account" translate="no"/><small id="profile-help">{t("Use letters, numbers, spaces, underscores, or hyphens. Start with a letter or number.")}</small></label>
          <div className="rz-controls">
            <button type="submit">{t(provider!=="Codex" ? "Connect" : "Start sign-in")}</button>
            <button type="button" onClick={()=>{resetConnection();setMessage("");}}>{t("Cancel connection")}</button>
          </div>
        </form>}
        {login && <section ref={loginPanel} className="rz-box rz-preview" aria-live="polite">
          {login.status==="starting" && <strong>{t("Codex is requesting a sign-in code…")}</strong>}
          {login.status==="waiting" && <>
            <div className="rz-login-heading"><strong>{t("Enter the code in ChatGPT")}</strong><p className="rz-hint">{t("Copy the code, then open ChatGPT and enter it.")}</p></div>
            <div className="rz-login-code">
              <div><small>{t("Sign-in code")}</small><code translate="no">{login.code}</code></div>
              <button type="button" disabled={!login.code} onClick={async()=>{
                try {await navigator.clipboard.writeText(login.code!);setCopyStatus("copied");}
                catch {setCopyStatus("failed");}
              }}>{t(copyStatus==="copied" ? "Copied" : "Copy code")}</button>
            </div>
            {copyStatus==="failed" && <p className="rz-copy-error" role="alert">{t("Could not copy the code. Select and copy it manually.")}</p>}
            {copyStatus==="copied" && <span className="rz-sr-only" role="status">{t("Code copied")}</span>}
            {login.url && <a className="rz-login-open" href={login.url} target="_blank" rel="noreferrer">{t("Open ChatGPT")}</a>}
            <p className="rz-hint">{t("Select your account. This panel updates after you confirm sign-in.")}</p>
          </>}
          {pending && <div><button type="button" onClick={()=>void actions(()=>rpc.call("cancelLogin",login.id),resetConnection)}>{t("Cancel sign-in")}</button></div>}
          {login.message && <p>{t(login.message)}</p>}
        </section>}
        <div><h4>{t("Connected accounts")}</h4>
          <div className="rz-box">
            {view.accounts.length ? view.accounts.map(account=>{
              const codex=account.connection==="Codex";
              const accountPools=draft.pools.filter(pool=>pool.accounts.includes(account.id)).map(pool=>pool.name);
              const windowLabels={primary:"Primary limit",secondary:"Secondary limit",requests:"Requests",tokens:"Tokens",inputTokens:"Input tokens",outputTokens:"Output tokens"} as const;
              const formatDate=new Intl.DateTimeFormat(language,{dateStyle:"short",timeStyle:"short"});
              const formatNumber=new Intl.NumberFormat(language,{maximumFractionDigits:1});
              const resets=account.quota.filter(window=>window.resetAt && window.resetAt>Date.now());
              const until=(at:number)=>{
                const hours=Math.ceil(Math.max(0,at-Date.now())/3600000);
                return hours>=24 ? t("{days}d {hours}h",{days:Math.floor(hours/24),hours:hours%24}) : t("{hours}h",{hours});
              };
              return <div className="rz-account-item" key={account.id}>
                <button type="button" className="rz-account-summary" onClick={()=>{
                  setSelectedAccount(account.id);setConfirmDisconnect(null);
                  if(codex && account.quotaStatus==="not-checked" && !quotaLoading)void actions(()=>rpc.call("refreshQuota",account.id),updateAccounts);
                }}>
                  <span className="rz-account-identity"><strong translate="no">{account.label}</strong><small className="rz-account-subline"><span className={"rz-status-dot "+(account.status==="Profile connected" ? "rz-status-ready" : account.status==="Paused" || account.status==="Waiting for quota reset" ? "rz-status-waiting" : "rz-status-error")} role="img" tabIndex={0} aria-label={t(account.status)} title={t(account.status)}/><span className="rz-account-provider">{account.connection}</span>{account.email && <span className="rz-account-email" translate="no" title={account.email}>{account.email}</span>}</small></span>
                  <span className="rz-account-metric rz-account-plan"><small>{t("Plan")}</small><strong>{account.plan ? account.plan.replace(/(^|[_ -])([a-z])/g,(_match,space,letter)=>space.replace("_"," ")+letter.toUpperCase()) : "—"}</strong></span>
                  <span className="rz-account-metric"><small>{t("Remaining")}</small><strong className={account.remaining===null ? undefined : account.remaining<=20 ? "rz-quota-low" : account.remaining<=50 ? "rz-quota-medium" : "rz-quota-high"}>{account.remaining===null ? "—" : formatNumber.format(account.remaining)+"%"}</strong></span>
                  <span className="rz-account-metric"><small>{t("Until reset")}</small>{resets.length ? resets.map(window=><span key={window.kind} title={t(windowLabels[window.kind])+" · "+formatDate.format(window.resetAt!)}>{until(window.resetAt!)}</span>) : <span>—</span>}</span>
                </button>
                {selectedAccount===account.id && <SettingsDialog title={t("Account details")} onClose={()=>{setSelectedAccount(null);setConfirmDisconnect(null);}}>
                <div className="rz-account-content rz-stack">
                  <form className="rz-rename-account" onSubmit={event=>{
                    event.preventDefault();
                    const name=String(new FormData(event.currentTarget).get("accountName") ?? "").trim();
                    if(!name){setMessage("Enter an account name.");return;}
                    void actions(()=>rpc.call("renameAccount",{id:account.id,name}),next=>{
                      updateAccounts(next);setMessage("Account name saved.");
                    });
                  }}>
                    <label className="rz-field">{t("Account name")}<input name="accountName" required maxLength={64}
                      key={account.id+":"+account.label} defaultValue={account.label}/></label>
                    <button type="submit">{t("Save name")}</button>
                  </form>
                  <div><h4>{t("Limits and remaining quota")}</h4>
                    {account.quota.length ? <ul className="rz-quota-list">{account.quota.map(window=><li key={window.kind}>
                      <div><strong>{t(windowLabels[window.kind])}</strong>
                        {window.minutes && <> · {t("{minutes} min",{minutes:formatNumber.format(window.minutes)})}</>}
                      </div>
                      <div>{t("{percent}% remaining",{percent:formatNumber.format(window.percent)})}
                        {window.remaining!==null && window.limit!==null && <> · {formatNumber.format(window.remaining)} / {formatNumber.format(window.limit)}</>}
                      </div>
                      <progress aria-label={t(windowLabels[window.kind])} max={100} value={window.percent}/>
                      {window.resetAt && <small>{t("Resets {date}",{date:formatDate.format(window.resetAt)})}</small>}
                    </li>)}</ul> : <p className="rz-hint">{t(codex ?
                      quotaLoading ? "Checking limits…" : account.quotaStatus==="auth" ? "Sign in again to check limits." :
                      account.quotaStatus==="unavailable" ? "ChatGPT did not return quota data. Try refreshing." : "Refresh the limits to see the remaining quota." :
                      "Request limits appear when the provider includes them in responses. API balances are shown by the provider.")}</p>}
                    {account.quotaCheckedAt && <small>{t("Last checked {date}",{date:formatDate.format(account.quotaCheckedAt)})}</small>}
                  </div>
                  <div><h4>{t("Included in pools")}</h4><p className="rz-hint">{accountPools.length ? accountPools.join(", ") : t("This account is not in any pool.")}</p></div>
                  <div className="rz-controls">
                    {codex && <button type="button" disabled={!!refreshingAccount || busy} onClick={()=>void refreshAccountLimits(account.id)}>{t(refreshingAccount===account.id ? "Checking limits…" : "Refresh limits")}</button>}
                    <button type="button" onClick={()=>void actions(()=>rpc.call("setAccountPaused",{id:account.id,paused:!account.paused}),updateAccounts)}>{t(account.paused ? "Resume in pools" : "Pause in pools")}</button>
                    {codex && <button type="button" disabled={pending || busy} onClick={()=>void actions(()=>rpc.call("renewCodex",account.id),next=>{
                      setCopyStatus("idle");
                      setLogin(next);
                      setSelectedAccount(null);
                    })}>{t(busy ? "Please wait…" : "Sign in again")}</button>}
                    <button type="button" onClick={()=>setConfirmDisconnect(account.id)}>{t("Disconnect account")}</button>
                  </div>
                  {confirmDisconnect===account.id && <div className="rz-disconnect">
                    <p>{t("Disconnect {name}? This removes its local sign-in and removes the account from all pools.",{name:account.label})}</p>
                    {dirty && <small>{t("Save or discard your pool changes before disconnecting.")}</small>}
                    <div className="rz-controls">
                      <button type="button" disabled={dirty || pending} onClick={()=>void actions(
                        ()=>rpc.call("disconnectAccount",{id:account.id,revision:view.revision}),next=>{
                          setView(next);setDraft(next.config);setConfirmDisconnect(null);setSelectedAccount(null);setMessage("Account disconnected.");
                        })}>{t("Confirm disconnection")}</button>
                      <button type="button" onClick={()=>setConfirmDisconnect(null)}>{t("Cancel")}</button>
                    </div>
                  </div>}
                </div>
                {message && <p role="status">{t(message)}</p>}
                </SettingsDialog>}
              </div>;
            }) : <p className="rz-empty rz-hint">{t("Connected accounts will appear here.")}</p>}
          </div>
        </div>
      </div>}
    </fieldset>
    {message && <p role="status">{t(message,{provider:connectedProvider})}</p>}
    <footer className="rz-controls"><button type="button" className="rz-primary" disabled={busy || !dirty} onClick={save}>{t("Save")}</button><button type="button" disabled={busy || !dirty} onClick={()=>{setDraft(view.config);setMessage("");}}>{t("Discard changes")}</button><button type="button" disabled={busy || dirty} onClick={()=>void refresh()}>{t("Refresh")}</button></footer></>}

  </section>;
}
function RouterPanel() {
  return <div className="rz-router-scroll"><Settings/></div>;
}
const routerTab = {
  id: "account-pools",
  context: { kind: "thread" },
  availability: "action",
} as const;

function AnswerRoute({message}:ExperimentalMessageMetadataProps) {
  const rpc = useRpc<typeof contract>();
  const {threadId, turnId, messageSeq, createdAt, role} = message;
  const [route, setRoute] = useState<{poolName:string; accountName:string; email:string|null; language:Language} | null>(null);
  useEffect(() => {
    setRoute(null);
    if (role !== "assistant" || !turnId || !messageSeq) return;
    let disposed = false;
    void rpc.call("answerRoute",{threadId,turnId,messageSeq,createdAt}).then(value => {
      if (!disposed) setRoute(value);
    }).catch(() => {});
    return () => {disposed = true;};
  }, [threadId,turnId,messageSeq,createdAt,role]);
  if (!route) return null;
  const pool = `${translate(route.language,"Pool")} · ${route.poolName}`;
  const account = `${translate(route.language,"Account")} · ${route.accountName}${route.email ? " · "+route.email : ""}`;
  return <span className="rz-chat-pool" translate="no" title={`${pool} | ${account}`}>
    <span>{pool}</span><span>{account}</span>
  </span>;
}

export default definePluginApp(app => {
  app.slots.experimental_messageMetadata({id:"answer-route",placement:"actionRow",component:AnswerRoute});
  app.slots.settingsSection({id:"ruteza-account-router",component:Settings});
  app.slots.experimental_tab({
    ...routerTab,
    title: "Ruteza Account Router",
    icon: "SlidersHorizontal",
    layout: "flush",
    component: RouterPanel,
  });
  app.experimental_sidebarFooter.register({
    kind: "action",
    id: "open-account-pools",
    label: "Ruteza Account Router",
    icon: "SlidersHorizontal",
    onActivate: ({panel,openPluginDetails}) => {
      if (!panel.openTab({tab:routerTab})) openPluginDetails();
    },
  });
});
