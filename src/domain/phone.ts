import {z} from 'zod'
import {and,eq,inArray,desc} from 'drizzle-orm'
import type {Db} from '../db/client'
import type {Actor} from './action'
import {aircraftMedia as media,mediaContentVersions as versions,sourceEvidence,mediaAssociations} from '../db/schema'
import {getAircraftNames} from './catalogue'
import {resolveOrganisationsExact,createOrganisation,renameOrganisation,getAircraftCard,findAircraftByTail,resolveAircraftTypesExact,createAircraft} from './directory'
import {changeAircraftFields} from './chat'
import {approveMedia,setMediaAssociation,updateMediaMetadata} from './media'
import {fingerprint} from '../lib/hash'
import {runAction} from './action'
import {DomainError} from './errors'
const label=z.string().trim().min(1).max(140).regex(/^[^\p{C}]+$/u)
const tail=z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,12}$/)
const status=z.enum(['yes','no','unknown'])
const changes=z.strictObject({capacity:z.int().min(1).max(999).optional(),yom:z.int().min(1900).max(2100).optional(),yor:z.int().min(1900).max(2100).optional(),wifiStatus:z.enum(['yes','no','unknown','tbc']).optional(),wifiDetail:label.nullable().optional(),smoking:status.optional(),pets:status.optional(),notes:label.nullable().optional()})
const photos=z.array(z.uuid()).min(1).max(10).refine(ids=>new Set(ids).size===ids.length)
const view=z.enum(['cabin','exterior','floor_plan','combined'])
const page=z.int().positive().max(10000).default(1)
export const command=z.discriminatedUnion('op',[
 z.strictObject({op:z.literal('pending'),page}),
 z.strictObject({op:z.literal('fleet'),operator:label}),
 z.strictObject({op:z.literal('show'),tail}),
 z.strictObject({op:z.literal('create'),operator:label}),
 z.strictObject({op:z.literal('rename'),operator:label,name:label}),
 z.strictObject({op:z.literal('edit'),tail,set:changes.refine(c=>Object.keys(c).length>0)}),
 z.strictObject({op:z.literal('classify'),photos,view}),
 z.strictObject({op:z.literal('approve'),photos,view:view.or(z.literal('keep')),tail,operator:label,model:label,createMissing:z.boolean().default(false),set:changes.optional()})
])
function stop(message:string):never{throw new DomainError('INVALID',message)}
export async function prepare(db:Db,actor:Actor,input:unknown){
 const c=command.parse(input),t=actor.tenantId
 const lines:string[]=[]
 const pending=async(ids?:string[],offset=0)=>db.select({id:media.id,version:media.version,content:versions.id,storage:versions.storageKind,ref:versions.storageRef,hash:versions.contentHash,view:media.primaryClassification,file:sourceEvidence.originalFilename,details:sourceEvidence.originalText,association:mediaAssociations.id,assigned:mediaAssociations.aircraftId,operator:mediaAssociations.organisationId,type:mediaAssociations.aircraftTypeId})
 .from(media).innerJoin(versions,and(eq(versions.id,media.currentContentVersionId),eq(versions.aircraftMediaId,media.id)))
 .leftJoin(sourceEvidence,and(eq(sourceEvidence.id,media.createdSourceEvidenceId),eq(sourceEvidence.tenantId,t)))
 .leftJoin(mediaAssociations,and(eq(mediaAssociations.aircraftMediaId,media.id),eq(mediaAssociations.active,true)))
 .where(and(eq(media.tenantId,t),eq(media.lifecycleState,'active'),eq(media.reviewState,'needs_review'),ids?inArray(media.id,ids):undefined))
 .orderBy(desc(media.createdAt),media.id).limit(11).offset(offset)
 let items:Awaited<ReturnType<typeof pending>>=[]
 if('photos' in c||c.op==='pending'){
  items=await pending('photos' in c?c.photos:undefined,c.op==='pending'?(c.page-1)*10:0)
  if('photos' in c&&items.length!==c.photos.length)stop('Some photos are missing or no longer pending. Request a fresh list.')
  if(items.length>10){items.pop();lines.push('More photos on the next page.')}
  for(const p of items)lines.push(JSON.stringify({photo:p.id,view:p.view,file:p.file,details:p.details?.slice(0,500)}))
  if(!items.length)lines.push('No pending photos on this page.')
 }
 const ops='operator' in c?await resolveOrganisationsExact(db,t,c.operator):[]
 if(ops.length>1)stop('Ambiguous operator. Resolve in Aircraft Media.')
 const org=ops[0]
 if(c.op==='create'&&org)stop('Operator already exists.')
 if(c.op==='fleet'||c.op==='rename'){
  if(!org)stop('Operator not found in this workspace.')
  if(c.op==='fleet'){
   const fleet=(await getAircraftNames(db,t)).filter(a=>a.operatorId===org.id)
   lines.push(org.canonicalName,...fleet.map(a=>JSON.stringify([a.tail,a.aircraft])),fleet.length+' aircraft')
  }else{
   if((await resolveOrganisationsExact(db,t,c.name)).some(o=>o.id!==org.id))stop('That name belongs to another operator.')
   lines.push('Rename '+JSON.stringify(org.canonicalName)+' to '+JSON.stringify(c.name))
  }
 }
 if(c.op==='create')lines.push('Create operator '+JSON.stringify(c.operator))
 const matches='tail' in c?await findAircraftByTail(db,t,c.tail):[]
 if(matches.length>1)stop('Ambiguous registration.')
 const plane=matches[0]?.aircraftId
 const card=plane?await getAircraftCard(db,plane):null
 if('tail' in c&&!card&&!(c.op==='approve'&&c.createMissing))stop('No matching aircraft in this workspace. Check the registration.')
 if(card)lines.push('Current aircraft '+JSON.stringify(card))
 let typeId:string|undefined
 if(c.op==='edit'||c.op==='approve'){
  if(c.set){
   if(card&&c.op==='approve')stop('Use edit separately for an existing aircraft.')
   const built=c.set.yom??card?.yom,refit=c.set.yor??card?.yor
   if(built&&refit&&refit<built)stop('Refurbishment precedes manufacture.')
   lines.push('Details to save '+JSON.stringify(c.set))
  }
  if(c.op==='approve'){
   if(c.view==='keep'){
    if(!plane||!org||c.createMissing||c.set)stop('Choose an existing aircraft and operator without creating or editing any records.')
    if(items.some(p=>!view.safeParse(p.view).success))stop('Classify all photos before preserving their views.')
   }
   const types=await resolveAircraftTypesExact(db,t,c.model)
   if(types.length!==1)stop('Use the exact manufacturer and model from Aircraft Media.')
   typeId=types[0].id
   if(!org&&!c.createMissing)stop('Operator missing. Create it first.')
   if(plane){
    const names=await getAircraftNames(db,t,[plane])
    if(!org||names.length!==1||names[0].operatorId!==org.id||names[0].aircraftTypeId!==typeId)stop('Operator or type conflicts with the existing aircraft.')
   }
   if(items.some(p=>p.association&&(p.assigned!==plane||p.operator!==org?.id||p.type!==typeId)))stop('Existing assignment differs. Resolve in Review.')
   if(!org)lines.push('Create operator '+JSON.stringify(c.operator))
   lines.push((plane?'Use':'Create')+' aircraft '+JSON.stringify([c.tail,c.model,org?.canonicalName??c.operator]))
  }
 }
 if(c.op==='approve'&&c.view==='keep'){
  const counts=view.options.map(v=>[v,items.filter(p=>p.view===v).length] as const).filter(([,n])=>n)
  lines.push('ASSIGN AND APPROVE '+items.length+' photos with existing classifications ('+counts.map(([v,n])=>n+' '+v).join(', ')+')')
 }else if('photos' in c)lines.push((c.op==='approve'?'ASSIGN AND APPROVE':'CLASSIFY ONLY, keep pending')+' '+items.length+' photos as '+c.view)
 const write=!['pending','fleet','show'].includes(c.op)
 const stamp=fingerprint({actor,c,items,org,card,typeId,lines})
 return {write,stamp,lines,items,async apply(key:string){
  if(c.op==='rename'&&org)await renameOrganisation(db,actor,key,{organisationId:org.id,name:c.name})
  if(c.op==='edit'&&plane)await changeAircraftFields(db,actor,key,plane,c.set)
  let operatorId=org?.id,aircraftId=plane
  if(c.op==='create'||(c.op==='approve'&&!org))operatorId=(await createOrganisation(db,actor,key+':op',{name:c.operator,roles:['operator'],aliases:[]})).result.organisationId
  if(c.op==='approve'&&!plane&&typeId){
   aircraftId=(await createAircraft(db,actor,key+':aircraft',{aircraftTypeId:typeId,operatorId,registration:c.tail,info:{capacity:null,yom:null,yor:null,wifiStatus:'unknown',notes:null,...c.set}})).result.aircraftId
  }
  if('photos' in c)for(const p of items){
   const mediaId=p.id
   let v=c.view==='keep'?p.version:(await updateMediaMetadata(db,actor,key+':view:'+mediaId,{mediaId,expectedVersion:p.version,classification:c.view})).result.version
   if(c.op==='approve'){
    if(!aircraftId||!operatorId)stop('Missing assignment.')
    v=(await setMediaAssociation(db,actor,key+':assign:'+mediaId,{mediaId,expectedVersion:v,status:'actual_aircraft',aircraftId,organisationId:operatorId})).result.version
    await approveMedia(db,actor,{mediaId,expectedVersion:v,contentVersionId:p.content})
   }
  }
 }}
}
export async function commitPhone(db:Db,actor:Actor,input:unknown,stamp:string,key:string){
 return db.transaction(async tx=>{
  const conn=tx as unknown as Db
  return runAction({db:conn,actor,name:'phone.confirm',idempotencyKey:key,input:{stamp,command:input},handler:async inner=>{
   const plan=await prepare(inner as unknown as Db,actor,input)
   if(!plan.write||plan.stamp!==stamp)stop('The preview is stale. Ask for a new one.')
   await plan.apply(key)
   return {stamp,command:input}
  }})
 },{isolationLevel:'serializable'})
}
