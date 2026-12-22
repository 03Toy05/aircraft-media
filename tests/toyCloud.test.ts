import {it,expect,vi} from 'vitest'
import {setup,makeImage,key} from './helpers'
import {canImport,importToy,issue,verify} from '../src/domain/toyCloud'
import {sha256} from '../src/lib/hash'
import {aircraftMedia,mediaContentVersions,sourceEvidence} from '../src/db/schema'
import {FIXED_TENANT_ID} from '../src/domain/constants'

it('binds each preview to a workspace, reviewer, exact request and deadline',()=>{
 const actor={id:key(),tenantId:key()}
 const input={op:'create',operator:'Test'}
 const ticket=issue('test',actor,input,sha256('stamp'))
 expect(verify('test',actor,input,ticket).id).toEqual(ticket.id)
 expect(()=>verify('test',{...actor,id:key()},input,ticket)).toThrow()
 expect(()=>verify('test',{...actor,tenantId:key()},input,ticket)).toThrow()
 expect(()=>verify('test',actor,{...input,operator:'Other'},ticket)).toThrow()
 expect(()=>verify('test',actor,input,{...ticket,stamp:sha256('other')})).toThrow()
 vi.useFakeTimers()
 try{vi.setSystemTime(ticket.expires+1);expect(()=>verify('test',actor,input,ticket)).toThrow()}finally{vi.useRealTimers()}
})
it('restricts owner Drive access and excludes impersonation',()=>{
 vi.stubEnv('OWNER_EMAIL','owner@example.test')
 try{
  const user={actor:{id:key(),tenantId:FIXED_TENANT_ID},isAdmin:true,email:'owner@example.test',readOnly:false,viewingAs:null}
  expect(canImport(user)).toBe(true)
  for(const change of [{isAdmin:false},{email:'other@example.test'},{viewingAs:{}},{readOnly:true},{actor:{id:key(),tenantId:key()}}])expect(canImport({...user,...change})).toBe(false)
 }finally{vi.unstubAllEnvs()}
})
it('references private originals in place, rejects changed or shared files and skips repeated bytes before downloading',async()=>{
 const {db,store,actor}=await setup()
 const bytes=await makeImage(400,300,3)
 const file={id:'test-original',name:'Toy - Jet B8415 cabin - 01.png',mimeType:'image/png',size:String(bytes.length),parents:['source'],sha256Checksum:sha256(bytes),shared:false,ownedByMe:true}
 const drive={toySources:async()=>({folderId:'source',files:[file,{...file,id:'other'},{...file,shared:true},{...file,parents:['wrong']},{...file,ownedByMe:false}]}),toyMetadata:async(id:string)=>({...file,id}),download:vi.fn(async()=>bytes)}
 await expect(importToy(db,{...actor,tenantId:key()},drive,store,'')).rejects.toThrow()
 drive.download.mockResolvedValueOnce(new Uint8Array([1]))
 expect((await importToy(db,actor,drive,store,'')).lines[0]).toContain('Could not verify')
 drive.download.mockClear()
 await importToy(db,actor,drive,store,'')
 expect(drive.download).not.toHaveBeenCalled()
 const media=await db.select().from(aircraftMedia)
 expect(media).toHaveLength(1)
 expect(media[0].reviewState).toBe('needs_review')
 expect((await db.select().from(mediaContentVersions))[0].storageKind).toBe('drive')
 expect((await db.select().from(sourceEvidence))[0].originalText).toBe('Jet B8415 cabin')
})
