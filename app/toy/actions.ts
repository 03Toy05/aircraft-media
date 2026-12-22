"use server"
import {requireWriter} from '@/lib/session'
import {getDb} from '@/db/client'
import {getDriveClient,getFileStore} from '@/storage'
import {command,prepare,commitPhone} from '@/domain/phone'
import {canImport,importToy,issue,verify,type Ticket} from '@/domain/toyCloud'
import {DomainError,invalid} from '@/domain/errors'
import {getAircraftCard,findAircraftByTail} from '@/domain/directory'
import {revalidatePath} from 'next/cache'
import {z} from 'zod'

export type ResponseData={lines:string[],error?:boolean,saved?:boolean,next?:string,ticket?:Ticket,input?:unknown,
 photos?:{id:string,content:string,file:string,view:string}[]}
const byTail=z.strictObject({op:z.literal('assign'),photos:z.array(z.uuid()).min(1).max(10),tail:z.string().trim().min(3).max(12)})
export async function gateway(raw:unknown,ticket?:Ticket):Promise<ResponseData>{
 const session=await requireWriter()
 const {actor}=session
 try{
  const db=await getDb()
  if(JSON.stringify(raw).length>8192)throw invalid('Request too large.')
  const sync=z.strictObject({op:z.literal('import'),cursor:z.string().max(2048)}).safeParse(raw)
  if(sync.success&&!ticket){
   const drive=getDriveClient()
   if(!canImport(session)||!drive)throw invalid('Use Upload photos in your own workspace.')
   const result=await importToy(db,actor,drive,getFileStore(),sync.data.cursor)
   revalidatePath('/review')
   return result
  }
  const selection=byTail.safeParse(raw)
  if(selection.success&&!ticket){
   const {photos,tail}=selection.data
   const matches=await findAircraftByTail(db,actor.tenantId,tail)
   if(matches.length!==1)throw invalid('Choose an existing, unambiguous registration.')
   const card=await getAircraftCard(db,matches[0].aircraftId)
   if(!card?.operator)throw invalid('Assign an operator first in the directory.')
   raw={op:'approve',photos,tail,operator:card.operator,model:card.aircraft,view:'keep'}
  }
  const input=command.parse(raw)
  const secret=process.env.AUTH_SECRET||''
  if(ticket){
   const proof=verify(secret,actor,input,ticket)
   if(input.op==='approve'){
    const plan=await prepare(db,actor,input)
    if(plan.stamp!==proof.stamp)throw invalid('The preview changed. Review again.')
    const drive=getDriveClient()
    await Promise.all(plan.items.filter(i=>i.storage==='drive').map(async i=>{
     if(!drive||!await drive.isWithinRoot(i.ref))throw invalid('Cannot verify the original in Drive.')
     const file=await drive.toyMetadata(i.ref)
     if(file.id!==i.ref||file.trashed||!file.sha256Checksum||file.sha256Checksum!==i.hash)
      throw invalid('A photo changed in Drive. Review the original again.')
    }))
   }
   await commitPhone(db,actor,input,proof.stamp,'toy-cloud:'+proof.id)
   revalidatePath('/','layout')
   return {saved:true,lines:['Saved in Aircraft Media.']}
  }
  const p=await prepare(db,actor,input)
  const photos=p.items.map(i=>({id:i.id,content:i.content,file:i.file??'Photo',view:i.view}))
  return {lines:p.lines,photos,input,...(p.write?{ticket:issue(secret,actor,input,p.stamp)}:{})}
 }catch(e){
  return {error:true,lines:[e instanceof DomainError?e.message:e instanceof z.ZodError?'Check the command and required fields.':'Could not complete the request. Check the current record before retrying.']}
 }
}
