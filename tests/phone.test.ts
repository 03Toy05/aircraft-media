import {it,expect} from 'vitest'
import {setup,key,makeImage} from './helpers'
import {prepare,commitPhone} from '../src/domain/phone'
import {createAircraftType} from '../src/domain/directory'
import {ingestUpload} from '../src/domain/media'
it('checks the owner, previews and commits exact photo versions and rejects stale edits',async()=>{
 const {db,actor,store}=await setup()
 const plan=(c:unknown)=>prepare(db,actor,c)
 const run=async(c:unknown)=>commitPhone(db,actor,c,(await plan(c)).stamp,key())
 await createAircraftType(db,actor,key(),{manufacturer:'Gulfstream',model:'G450',category:'heavy_jet'})
 await run({op:'create',operator:'Ambernet'})
 await run({op:'rename',operator:'Ambernet',name:'AmberNet'})
 const photos=[]
 for(const n of [1,2])photos.push((await ingestUpload(db,store,actor,{filename:'sample.jpg',bytes:await makeImage(400,300,n)})).result.mediaId)
 const approve={op:'approve',operator:'AmberNet',model:'Gulfstream G450',tail:'B652Q',view:'cabin',createMissing:true,set:{capacity:13},photos}
 const old=await plan(approve)
 expect(old.items).toHaveLength(2)
 await expect(prepare(db,{...actor,tenantId:key()},approve)).rejects.toThrow()
 await run({op:'classify',photos,view:'cabin'})
 await expect(commitPhone(db,actor,approve,old.stamp,key())).rejects.toThrow(/stale/)
 const fresh=await plan(approve),k=key()
 await commitPhone(db,actor,approve,fresh.stamp,k)
 expect((await commitPhone(db,actor,approve,fresh.stamp,k)).replayed).toBe(true)
 expect((await plan({op:'pending'})).items).toHaveLength(0)
 expect((await plan({op:'fleet',operator:'AmberNet'})).lines.join()).toContain('652Q')
 await run({op:'edit',tail:'B652Q',set:{capacity:14}})
 expect((await plan({op:'show',tail:'B652Q'})).lines.join()).toContain('"capacity":14')
 await expect(plan({...approve,photos:[photos[0],photos[0]]})).rejects.toThrow()
},30000)

import {aircraft,aircraftMedia,mediaAssociations,organisations} from '../src/db/schema'
import {createAircraft,createOrganisation} from '../src/domain/directory'
import {updateMediaMetadata} from '../src/domain/media'
it('preserves seven individual views on one existing aircraft, atomically',async()=>{
 const {db,actor,store}=await setup()
 const aircraftTypeId=(await createAircraftType(db,actor,key(),{manufacturer:'Airbus',model:'A320',category:'heavy_jet'})).result.aircraftTypeId
 const operatorId=(await createOrganisation(db,actor,key(),{name:'Deer Jet',roles:['operator'],aliases:[]})).result.organisationId
 const aircraftId=(await createAircraft(db,actor,key(),{registration:'B8415',aircraftTypeId,operatorId,info:{capacity:14,yom:2014,yor:null,wifiStatus:'yes',notes:null}})).result.aircraftId
 const photos:string[]=[]
 const views=['exterior','floor_plan','cabin','cabin','cabin','cabin','cabin'] as const
 for(const [i,view] of views.entries()){
  const {mediaId}=(await ingestUpload(db,store,actor,{filename:view+'.jpg',bytes:await makeImage(440,330,i+1)})).result
  photos.push(mediaId)
 }
 const input={op:'approve',view:'keep',photos,operator:'Deer Jet',tail:'B8415',model:'Airbus A320'}
 const plan=()=>prepare(db,actor,input)
 await expect(prepare(db,actor,{...input,createMissing:true})).rejects.toThrow()
 const first=await plan()
 expect(first.lines.join()).toContain('5 cabin')
 const item=first.items[0]
 await updateMediaMetadata(db,actor,key(),{mediaId:item.id,expectedVersion:item.version,classification:'unclassified'})
 await expect(commitPhone(db,actor,input,first.stamp,key())).rejects.toThrow()
 expect((await db.select().from(mediaAssociations)).length).toBe(0)
 await updateMediaMetadata(db,actor,key(),{mediaId:item.id,expectedVersion:item.version+1,classification:item.view})
 await expect(commitPhone(db,actor,input,first.stamp,key())).rejects.toThrow(/stale/)
 await commitPhone(db,actor,input,(await plan()).stamp,key())
 const rows=await db.select().from(aircraftMedia)
 expect(photos.map(id=>rows.find(x=>x.id===id)?.primaryClassification)).toEqual(views)
 expect(rows.every(x=>x.reviewState==='approved')).toBe(true)
 const links=await db.select().from(mediaAssociations)
 expect(links).toHaveLength(7)
 expect(links.every(x=>x.active&&x.aircraftId===aircraftId&&x.organisationId===operatorId)).toBe(true)
 expect(await db.select().from(aircraft)).toHaveLength(1)
 expect(await db.select().from(organisations)).toHaveLength(1)
},30000)
