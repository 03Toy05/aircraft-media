'use client'
import {useEffect,useState} from 'react'
import {gateway,type ResponseData} from './actions'

const names:Record<string,string>={cabin:'Cabin',floor_plan:'Floor plan',combined:'Combined',exterior:'Exterior',unclassified:'Unclassified'}
function describe(line:string){
 const at=line.indexOf('{')
 if(at<0)return line
 try{
  const data=JSON.parse(line.slice(at))
  if(data.photo)return null
  return line.slice(0,at)+Object.entries(data).filter(([k,v])=>v!=null&&!/Id$|Version$/.test(k)).map(([k,v])=>k+' '+v).join(' · ')
 }catch{return line}
}
export default function Desk({inbox,email}:{inbox:boolean,email:string}){
 const [response,setResponse]=useState<ResponseData>()
 const [busy,setBusy]=useState(false)
 const [draft,setDraft]=useState('')
 const [selected,setSelected]=useState<string[]>([])
 const [loaded,setLoaded]=useState<string[]>([])
 const [tail,setTail]=useState('')
 const [view,setView]=useState('keep')
 const [page,setPage]=useState(1)
 useEffect(()=>{
  function read(){
   if(!location.hash.startsWith('#draft='))return
   try{setDraft(decodeURIComponent(location.hash.slice(7)).slice(0,8192))}catch{setDraft('')}
   history.replaceState(null,'',location.pathname)
  }
  read();window.addEventListener('hashchange',read)
  return ()=>window.removeEventListener('hashchange',read)
 },[])
 async function send(input:unknown,approve=false){
  if(busy)return
  setBusy(true)
  try{
   const next=await gateway(input,approve?response?.ticket:undefined)
   setResponse(next);setSelected([]);setLoaded([])
   if(next.saved)setDraft('')
  }catch{setResponse({error:true,lines:['Connection interrupted. Check the current record before retrying.']})}
  finally{setBusy(false)}
 }
 function pending(n:number){setPage(n);void send({op:'pending',page:n})}
 function submit(){
  const text=draft.trim()
  try{
   const m=text.match(/^(show|fleet|create operator)\s+(.+)$/i)
   if(m)return void send(m[1].toLowerCase()==='show'?{op:'show',tail:m[2]}:{op:m[1].toLowerCase()==='fleet'?'fleet':'create',operator:m[2]})
   const change=text.match(/^set (\S+) (capacity|seats|yom|yor) (\d+)$/i)
   if(change)return void send({op:'edit',tail:change[1],set:{[change[2].toLowerCase().replace('seats','capacity')]:Number(change[3])}})
   const raw=JSON.parse(text)
   if(raw?.op==='import')throw Error()
   void send(raw)
  }catch{setResponse({error:true,lines:['Try “show B8415”, “fleet Deer Jet”, “create operator Example”, “set B8415 seats 14” or a JSON draft.']})}
 }
 const photos=response?.photos??[]
 const confirm=response?.ticket
 const listing=(response?.input as {op?:string})?.op==='pending'
 return <>
  <p className="muted">{email}</p>
  <nav><a href="/">Dashboard</a><a href="/intake">Upload photos</a><a href="/review">Review</a><a href="/fleet">Directory</a></nav>
  {!confirm&&<section className="card">
   <div className="row"><button disabled={busy} onClick={()=>pending(1)}>Pending photos</button>
   {inbox&&<button className="secondary" disabled={busy} onClick={()=>send({op:'import',cursor:''})}>Import Toy photos</button>}</div>
   {inbox&&<p className="muted">Import checks the latest 10 marked originals in your private Drive Sources folder. New photos enter Review.</p>}
   <label htmlFor="draft">Command or assistant draft</label>
   <textarea id="draft" rows={3} maxLength={8192} placeholder="Show B8415" value={draft} onChange={e=>setDraft(e.target.value)}/>
   <button disabled={busy||!draft.trim()} onClick={submit}>Check request</button>
   <details><summary>Command examples</summary><p>Show B8415<br/>Fleet Deer Jet<br/>Create operator Example<br/>Set B8415 seats 14</p>
   <p>Any assistant can prepare a <a href="/toy-commands.txt">structured draft</a>. Check all fields before approving.</p></details>
  </section>}
  {busy&&<p role="status">Checking your workspace…</p>}
  {response&&<section className="card" aria-live="polite">
   <h2>{confirm?'Review changes':response.saved?'Saved':response.error?'Check request':'Results'}</h2>
   {response.lines.map((l,i)=>{const text=describe(l);return text?<p key={i}>{text}</p>:null})}
   {response.next&&<button disabled={busy} onClick={()=>send({op:'import',cursor:response.next})}>Import next page</button>}
   <div className="tiles">{photos.map(photo=><label key={photo.id+String(confirm?.id??'')} className="tile">
    <img src={'/api/media/'+photo.content+'?preview=1'} alt={photo.file} onLoad={()=>setLoaded(old=>[...old,photo.id])}/>
    {listing&&<input type="checkbox" checked={selected.includes(photo.id)} onChange={e=>setSelected(e.target.checked?[...selected,photo.id]:selected.filter(id=>id!==photo.id))}/>}
    <strong>{names[photo.view]||photo.view}</strong><br/>{photo.file}
   </label>)}</div>
   {listing&&<>
    <div className="row">{page>1&&<button disabled={busy} onClick={()=>pending(page-1)}>Previous</button>}{photos.length===10&&<button disabled={busy} onClick={()=>pending(page+1)}>Next page</button>}</div>
    {selected.length>0&&<>
     <label>Action for {selected.length} selected photos<select value={view} onChange={e=>setView(e.target.value)}>
      <option value="keep">Assign and approve · keep each category</option>
      {['cabin','exterior','floor_plan','combined'].map(v=><option value={v} key={v}>Classify only · {names[v]}</option>)}</select></label>
     {view==='keep'&&<label>Existing registration<input value={tail} onChange={e=>setTail(e.target.value)} placeholder="B8415"/></label>}
     <button disabled={busy||(view==='keep'&&!tail.trim())} onClick={()=>send(view==='keep'?{op:'assign',photos:selected,tail}:{op:'classify',photos:selected,view})}>Preview selection</button>
    </>}
   </>}
   {confirm&&<>
    <p>Check every change and photo. This preview expires in 15 minutes.</p>
    <div className="row"><button disabled={busy||photos.some(p=>!loaded.includes(p.id))} onClick={()=>send(response.input,true)}>Approve</button>
    <button className="secondary" disabled={busy} onClick={()=>setResponse(undefined)}>Cancel</button></div>
   </>}
  </section>}
 </>
}
