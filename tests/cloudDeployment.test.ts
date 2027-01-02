import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createVercelHandler } from '../server/cloud/vercelAdapter.ts'
import { createApp } from '../server/cloud/http.ts'
import { Store } from '../server/cloud/store.ts'
import { staffQueries, type PgQuery } from '../server/cloud/postgresStaff.ts'
import type { FirebaseAuth } from '../server/cloud/firebaseAuth.ts'
import type { Submission } from '../src/domain.ts'

const engine=process.env.SCRIM_TEST_PGLITE_MODULE ?? '@electric-sql/pglite'
test('cloud PostgreSQL store and Player/Organizer match workflow; admin routes excluded', async()=>{
 const {PGlite}=await import(engine!)
 const events=new PGlite(),staffDb=new PGlite()
 // PGlite is a single connection; serialize acquisition like a pool with max=1.
 let queue=Promise.resolve()
 const db=new Store({connect:async()=>{
    let release!:()=>void
    const old=queue;queue=new Promise<void>(r=>release=r);await old
    return {query:(s:string,v?:unknown[])=>s.includes('CREATE SCHEMA IF NOT EXISTS')?events.exec(s).then(()=>({rows:[]})):events.query(s,v),release}
 },end:()=>events.close()})
 const staff=staffQueries({query:(s:string,v?:unknown[])=>s.includes('CREATE SCHEMA IF NOT EXISTS')?staffDb.exec(s):staffDb.query(s,v)} as PgQuery)
 await db.initialize();await staff.migrate()
 const pw='fictional-cloud-test-password'
 const identity=(email:string)=>({uid:'test-uid-'+email,email,verified:true,sendVerification:async()=>{}})
 const firebase:FirebaseAuth={authenticate:async(e,p)=>p===pw?identity(e):null,register:async e=>identity(e)}
 const origin='http://127.0.0.1', backend=createApp(db,{origin,staff,staffPostgresRequired:true,splitAdmin:true,firebase,organizerFirebase:{project:'mock-org',auth:firebase}})
 const handle=backend.listeners('request')[0] as (req:IncomingMessage,res:ServerResponse)=>Promise<void>
 const app=createServer(createVercelHandler(async()=>({handle}),()=>origin)).listen(0,'127.0.0.1')
 await once(app,'listening');const addr=app.address();assert.ok(addr&&typeof addr!=='string')
 const call=(path:string,cookie='',body?:object)=>fetch(origin+':'+addr.port+'/api/'+path,{headers:{Cookie:cookie,...(body?{Origin:origin,'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})})
 const check=async(r:Response,status=200)=>{assert.equal(r.status,status,await r.clone().text());return r}
 const login=async(role:string,email:string)=>{const r=await check(await call('index?__scrim_route=login/'+role,'',{email,password:pw}));return r.headers.get('set-cookie')!.split(';')[0]}
 const json=async(path:string,cookie='',body?:object,status=200):Promise<any>=>(await check(await call(path,cookie,body),status)).json()
 try{
   await check(await call('login/admin','',{email:'admin@example.test',password:pw}),404)
   await check(await call('admin/dashboard'),404)
   await check(await call('index?__scrim_route=account/options'))
   await check(await call('index?__scrim_route=admin/dashboard'),404)
   await check(await call('index?__scrim_route=login/admin','',{email:'demo@example.test',password:pw}),404)
   const organizer=await login('organizer','organizer@example.test')
   const other=await login('organizer','another@example.test')
   const player=await login('player','player@example.test')
   const player2=await login('player','player2@example.test')
   const player3=await login('player','player3@example.test')
   await json('organizer/verification',organizer,{action:'start',method:'dns',target:'demo-public.org'})
   // No real DNS or Admin mutation: only an isolated fixture engine.
   const [row]= (await staff.query("SELECT actor FROM scrimboard.organizer_profile WHERE target='demo-public.org'")).rows
   await staff.query("UPDATE scrimboard.organizer_profile SET status='verified' WHERE actor=$1",[row.actor])
   const {id}=await json('events/create',organizer,{slug:'cloud-test',title:'Cloud Scrim',organizer:'Demo Org',format:'open',capacity:2},201)
   const path='events/'+id
   const act=(c:string,b:object,status=200)=>json(path+'/action',c,b,status)
   assert.equal((await json('events')).length,0)
   await act(organizer,{action:'set-listing',listed:true})
   assert.equal((await json('events')).length,1)
   await check(await call(path+'/workspace',other),403)
   await check(await call('admin/dashboard',organizer),404)
   await act(organizer,{action:'add-match',title:'Opening match',map:'Erangel',tier:'Open',time:'18:00 IST'})
   const match=(await json(path)).matches[0].id
   const roster=(n:number)=>Array.from({length:5},(_,i)=>({name:'Test Player '+i,uid:String(n+i)}))
   await act(player,{action:'register',name:'Falcons',players:roster(90000000),tier:'Open'})
   const competing=await Promise.all([call(path+'/action',player2,{action:'register',name:'Hawks',players:roster(90000100),tier:'Open'}),call(path+'/action',player3,{action:'register',name:'Owls',players:roster(90000200),tier:'Open'})])
   assert.equal(competing.filter(r=>r.status===200).length,1)
   assert.equal((await json(path)).slots.filled,2)
   const ws=await json(path+'/workspace',player)
   const squad=ws.squad.id
   await act(organizer,{action:'verify',squad})
   await act(player,{action:'check-in'})
   await act(organizer,{action:'release-room',match,roomCode:'12345',roomPassword:'fictional'})
   await act(organizer,{action:'start-match',match})
   await act(organizer,{action:'end-match',match})
   const proof='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIgoAAAAASUVORK5CYII='
   await act(player,{action:'submit',match,place:1,finishes:3,proof})
   const pending:Submission=(await json(path+'/workspace',organizer)).submissions[0]
   assert.equal(pending.state,'Pending')
   await check(await call(path+'/proof/'+pending.id,other),404)
   await check(await call(path+'/proof/'+pending.id,organizer))
   await act(organizer,{action:'review',result:pending.id,decision:'Approved'})
   assert.equal((await json(path)).standings.Open.scored.length,0)
   await act(organizer,{action:'publish'})
   const published=await json(path)
   assert.equal(published.standings.Open.scored[0].total,13)
   assert.notEqual(published.standings.Open.scored[0].id,squad)
   assert.ok(!(JSON.stringify(published).includes(squad)))
   const profile=await json('profile',player)
   assert.equal(profile.events[0].points,13)
   assert.equal((await json('profile',organizer)).events[0].points,13)
   const publicProfile=await json('organizers/'+published.organizerPublicId)
   assert.equal(publicProfile.events.length,1)
   await db.initialize() // warm/cold migration is idempotent; data remains.
   assert.equal((await json(path)).standings.Open.scored[0].total,13)
   await check(await call(path+'/action',organizer,{action:'fee',paise:100}),403)
   await json('logout',player,{})
   assert.equal(await json('session',player),null)
 }finally{app.closeAllConnections();await new Promise<void>(r=>app.close(()=>r()));await db.close();await staffDb.close()}
})
