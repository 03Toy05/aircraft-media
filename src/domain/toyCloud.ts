import {and,eq,inArray} from 'drizzle-orm'
import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import {z} from 'zod'
import {aircraftMedia,mediaContentVersions} from '../db/schema'
import type {Db} from '../db/client'
import {fingerprint,sha256} from '../lib/hash'
import type {DriveClient,DriveFile} from '../storage/drive'
import type {FileStore} from '../storage'
import {ALLOWED_IMAGE_MIME,MAX_UPLOAD_BYTES,FIXED_TENANT_ID} from './constants'
import {ingestUpload} from './media'
import {invalid} from './errors'
import type {Actor} from './action'

export function canImport(s:{actor:Actor,email:string,isAdmin:boolean,viewingAs:unknown,readOnly:boolean}){
 return !s.readOnly&&!s.viewingAs&&s.isAdmin&&s.actor.tenantId===FIXED_TENANT_ID&&
   !!process.env.OWNER_EMAIL&&s.email.toLowerCase()===process.env.OWNER_EMAIL.toLowerCase().trim()
}
function eligible(f:DriveFile,parent:string){
 return f.ownedByMe&&f.shared===false&&!f.trashed&&f.parents?.includes(parent)&&
  f.name.startsWith('Toy - ')&&ALLOWED_IMAGE_MIME.some(m=>m===f.mimeType)&&
  Number(f.size)>0&&Number(f.size)<=MAX_UPLOAD_BYTES&&/^[0-9a-f]{64}$/.test(f.sha256Checksum??'')
}
// Tenant-scoped, hash-only probe before downloading a single original. Never fetch the whole library.
async function known(db:Db,actor:Actor,hashes:string[]){
 if(!hashes.length)return new Set<string>()
 const rows=await db.select({hash:mediaContentVersions.contentHash}).from(mediaContentVersions)
  .innerJoin(aircraftMedia,eq(aircraftMedia.id,mediaContentVersions.aircraftMediaId))
  .where(and(eq(aircraftMedia.tenantId,actor.tenantId),inArray(mediaContentVersions.contentHash,hashes)))
 return new Set(rows.map(r=>r.hash))
}
export async function importToy(db:Db,actor:Actor,drive:Pick<DriveClient,'toySources'|'download'|'toyMetadata'>,store:FileStore,cursor:string){
 if(actor.tenantId!==FIXED_TENANT_ID)throw invalid('Private inbox unavailable.')
 const page=await drive.toySources(cursor)
 const files=page.files.filter(f=>eligible(f,page.folderId))
 const seen=await known(db,actor,files.map(f=>f.sha256Checksum!))
 const lines:string[]=[]
 for(const f of page.files){
  if(!files.includes(f)){lines.push('Skipped · '+f.name);continue}
  const hash=f.sha256Checksum!
  if(seen.has(hash)){lines.push('Already saved · '+f.name);continue}
  try{
   const now=await drive.toyMetadata(f.id)
   if(now.id!==f.id||!eligible(now,page.folderId)||now.sha256Checksum!==hash||now.name!==f.name)throw Error()
   const bytes=await drive.download(f.id)
   if(sha256(bytes)!==hash)throw Error()
   const text=(now.description?.trim()||now.name.replace(/^Toy - (?:\d{2}(?=\.))?/,'').replace(/( - \d+)?\.[^.]+$/,'')).trim()
   if(text.length>8000)throw Error()
   const result=await db.transaction(async tx=>{
    const conn=tx as unknown as Db
    if((await known(conn,actor,[hash])).size)return false
    const upload=await ingestUpload(conn,store,actor,{filename:f.name,bytes,cardText:text,
     batchLabel:'Toy · Google Drive',batchId:'toy:'+sha256(text||hash),
     drive:{fileId:f.id,revision:now.headRevisionId||hash}})
    return !upload.replayed
   },{isolationLevel:'serializable'})
   seen.add(hash)
   lines.push((result?'In Review · ':'Already saved · ')+f.name)
  }catch{lines.push('Could not verify or import · '+f.name)}
 }
 return {lines:lines.length?lines:['No new Toy files on this page.'],next:page.nextPageToken??''}
}

const ticketSchema=z.strictObject({id:z.uuid(),expires:z.number().int(),stamp:z.string().regex(/^[a-f0-9]{64}$/),mac:z.string().regex(/^[a-f0-9]{64}$/)})
export type Ticket=z.infer<typeof ticketSchema>
function sign(secret:string,actor:Actor,input:unknown,fields:Omit<Ticket,'mac'>){
 if(!secret)throw invalid('Sign-in configuration is missing.')
 return createHmac('sha256',secret).update('toy-review-v1/').update(fingerprint({actor,input,fields})).digest('hex')
}
export function issue(secret:string,actor:Actor,input:unknown,stamp:string):Ticket{
 const fields={id:randomUUID(),expires:Date.now()+900000,stamp}
 return {...fields,mac:sign(secret,actor,input,fields)}
}
export function verify(secret:string,actor:Actor,input:unknown,raw:unknown){
 const {mac,...fields}=ticketSchema.parse(raw)
 if(fields.expires<=Date.now()||!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(sign(secret,actor,input,fields),'hex')))throw invalid('Review expired or changed. Prepare a fresh preview.')
 return fields
}
