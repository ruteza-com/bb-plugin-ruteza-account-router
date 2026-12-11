import { Children, isValidElement, useEffect, useId, useRef, useState, type ReactNode, type SelectHTMLAttributes, type ChangeEvent } from "react";

type Option = {value:string;label:ReactNode;disabled:boolean};
function optionsFrom(children:ReactNode):Option[] {
  return Children.toArray(children).flatMap(child=>{
    if (!isValidElement<{value?:string;children?:ReactNode;disabled?:boolean}>(child)) return [];
    if (child.type==="option") return [{value:String(child.props.value ?? child.props.children ?? ""),label:child.props.children,disabled:!!child.props.disabled}];
    return optionsFrom(child.props.children);
  });
}
export function Select(props:SelectHTMLAttributes<HTMLSelectElement> & {emptyLabel?:string}) {
  const {children,onChange,value,id,className,disabled,emptyLabel="Select",...rest}=props;
  const options=optionsFrom(children);
  const selected=options.find(option=>option.value===String(value ?? ""));
  const [open,setOpen]=useState(false);
  const [position,setPosition]=useState({top:0,left:0,width:0,maxHeight:240});
  const wrap=useRef<HTMLSpanElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const listId=useId();
  useEffect(()=>{
    if (!open) return;
    const rect=trigger.current!.getBoundingClientRect();
    const below=window.innerHeight-rect.bottom-12;
    const height=Math.min(250,options.length*40+12);
    const above=below<height && rect.top>below;
    const maxHeight=Math.max(80,Math.min(250,above?rect.top-12:below));
    const width=Math.min(Math.max(rect.width,200),window.innerWidth-24);
    setPosition({left:Math.max(12,Math.min(rect.left,window.innerWidth-width-12)),top:above?Math.max(8,rect.top-Math.min(height,maxHeight)-6):rect.bottom+6,width,maxHeight});
    const frame=requestAnimationFrame(()=>list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]:not(:disabled),button:not(:disabled)')?.focus());
    const outside=(event:PointerEvent)=>{if(!wrap.current?.contains(event.target as Node)) setOpen(false)};
    const close=()=>setOpen(false);
    const scroll=(event:Event)=>{if(!list.current?.contains(event.target as Node))close()};
    document.addEventListener("pointerdown",outside);window.addEventListener("resize",close);window.addEventListener("scroll",scroll,true);
    return ()=>{cancelAnimationFrame(frame);document.removeEventListener("pointerdown",outside);window.removeEventListener("resize",close);window.removeEventListener("scroll",scroll,true)};
  },[open]);
  function choose(option:Option) {
    onChange?.({target:{value:option.value},currentTarget:{value:option.value}} as ChangeEvent<HTMLSelectElement>);
    setOpen(false);trigger.current?.focus();
  }
  return <span className={`rz-select ${className ?? ""}`} ref={wrap}>
    <button id={id} type="button" ref={trigger} disabled={disabled} className="rz-select-trigger" aria-label={rest["aria-label"]} aria-haspopup="listbox" aria-expanded={open} aria-controls={open?listId:undefined}
      onClick={event=>{event.preventDefault();event.stopPropagation();setOpen(!open)}}
      onKeyDown={event=>{if(["ArrowDown","ArrowUp"].includes(event.key)){event.preventDefault();setOpen(true)}}}>
      <span>{selected?.label ?? emptyLabel}</span><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
    </button>
    {open && <div ref={list} id={listId} className="rz-select-menu" role="listbox" style={{position:"fixed",...position}} onClick={event=>{event.preventDefault();event.stopPropagation()}}
      onKeyDown={event=>{
        if(event.key==="Escape"){event.preventDefault();event.stopPropagation();setOpen(false);trigger.current?.focus()}
        if(event.key==="Tab"){setOpen(false);trigger.current?.focus()}
        if(["ArrowDown","ArrowUp","Home","End"].includes(event.key)){
          event.preventDefault();
          const items=Array.from(list.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
          const current=items.indexOf(document.activeElement as HTMLButtonElement);
          const index=event.key==="Home"?0:event.key==="End"?items.length-1:(current+(event.key==="ArrowDown"?1:-1)+items.length)%items.length;
          items[index]?.focus();
        }
      }}>
      {options.map(option=><button type="button" role="option" aria-selected={option.value===String(value ?? "")} disabled={option.disabled} key={option.value} className="rz-select-option" onClick={()=>choose(option)}>
        <span>{option.label}</span>{option.value===String(value ?? "") && <span className="rz-select-check" aria-hidden="true">✓</span>}
      </button>)}
    </div>}
  </span>;
}
