import {auth} from '@/auth'
import {devBypassEnabled} from '@/lib/owner'
import {requireUser} from '@/lib/session'
import {canImport} from '@/domain/toyCloud'
import {getDriveClient} from '@/storage'
import Desk from './Desk'
import './toy.css'

export default async function ToyPage(){
 const signed=devBypassEnabled()||!!(await auth())?.user?.email
 let session
 if(signed){
  try{session=await requireUser()}
  catch(e){
   if(e instanceof Error&&'digest' in e)throw e
   return <main className="toyCloud"><h1>Toy · Aircraft Media</h1><section className="card"><h2>Database unavailable</h2><p>We could not load your workspace. Your files in Drive are unchanged. Try again when the database is available.</p><a href="/toy">Retry</a></section></main>
  }
 }
 return <main className="toyCloud">
  <header><img src="/logo.svg" width="40" height="40" alt=""/><div><strong>Aircraft Media</strong><h1>Toy · Mobile review</h1></div></header>
  {!session?<section className="card"><h2>Open your workspace</h2><p>Check pending photos, look up aircraft and confirm changes on your phone.</p>
   <a className="entry" href="/login?returnTo=toy">Sign in to Aircraft Media</a>
   <p className="muted">After signing in, reopen any draft link your assistant gave you. No changes are saved by opening a link.</p></section>
   :session.readOnly||session.viewingAs?<p>This workspace is read-only. <a href="/">Back to dashboard</a></p>
   :<Desk inbox={canImport(session)&&!!getDriveClient()} email={session.email}/>}
 </main>
}
