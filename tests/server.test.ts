import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {execFileSync} from 'node:child_process'
import {addAccount,addEvent,loadEvent,openStore} from '../server/store.ts'
import {createApp} from '../server/http.ts'
import type {DB} from '../src/domain.ts'
const proof='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIgoAAAAASUVORK5CYII='
test('authenticated end-to-end workflow, scoped proof, and database persistence',async()=>{
 const temp=mkdtempSync(join(tmpdir(),'scrim-test-'));const path=join(temp,'data.sqlite');const db=openStore(path)
 const pw='only-a-test-password-40';const staff=addAccount(db,'staff@example.test',pw,'organizer');const other=addAccount(db,'other@example.test',pw,'organizer');const a=addAccount(db,'captain-a@example.test',pw,'captain');addAccount(db,'captain-b@example.test',pw,'captain');addAccount(db,'captain-c@example.test',pw,'captain')
 const state:DB={squads:[],matches:[{id:'first',title:'Match 01',map:'Erangel',tier:'Open',time:'Today',status:'Scheduled'}],submissions:[],published:[],moves:[],publishedAt:null,capacity:2}
 addEvent(db,{id:'campus',title:'Campus Cup',organizer:'Campus Club',owner:staff,state,tiers:['Open']})
 addEvent(db,{id:'other',title:'Other Cup',organizer:'Other Club',owner:other,state,tiers:['Open']})
 const origin='http://127.0.0.1:4317';const server=createApp(db,{origin}).listen(0,'127.0.0.1')
 await once(server,'listening');const address=server.address();if(!address||typeof address==='string')throw Error('No test listener.')
 const call=(route:string,body?:object,cookie='',postedOrigin=origin)=>fetch('http://127.0.0.1:'+address.port+'/api/'+route,{headers:{...(cookie?{Cookie:cookie}:{}),...(body?{Origin:postedOrigin,'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})})
 const login=async(email:string)=>{const res=await call('login/'+(['staff@example.test','other@example.test'].includes(email)?'organizer':'player'),{email,password:pw});assert.equal(res.status,200);const set=res.headers.get('set-cookie')!;assert.match(set,/HttpOnly; SameSite=Strict/);return set.split(';')[0]}
 try{
  assert.equal((await call('events/campus/workspace')).status,401)
  assert.equal((await call('login',{email:'staff@example.test',password:pw},'','https://other.example')).status,403)
  const admin=await login('staff@example.test'),outside=await login('other@example.test'),cap=await login('captain-a@example.test'),neighbor=await login('captain-b@example.test')
  const action=(body:object,cookie:string)=>call('events/campus/action',body,cookie)
  const players=Array.from({length:4},(_,i)=>({name:'Player '+i,uid:String(904480000+i),verified:true}))
  assert.equal((await action({action:'register',name:'Falcons',players,squad:'not-actor'},cap)).status,200)
  assert.equal((await action({action:'verify',squad:a},outside)).status,403)
  assert.equal((await action({action:'verify',squad:a},cap)).status,403)
  assert.equal((await action({action:'check-in'},cap)).status,409)
  assert.equal((await action({action:'verify',squad:a},admin)).status,200)
  const publicBefore=await (await call('events/campus')).json() as {standings:{Open:{awaiting:{name:string}[]}}}
  assert.equal(publicBefore.standings.Open.awaiting[0].name,'Falcons')
  assert.equal(JSON.stringify(publicBefore).includes(players[0].uid),false)
  assert.equal((await action({action:'check-in'},cap)).status,200)
  assert.equal((await action({action:'submit',match:'first',place:1,finishes:6},cap)).status,400)
  const duplicate=await Promise.all([action({action:'submit',match:'first',place:1,finishes:6,proof},cap),action({action:'submit',match:'first',place:1,finishes:6,proof},cap)])
  assert.deepEqual(duplicate.map(r=>r.status).sort(),[200,409])
  const staffView=await (await call('events/campus/workspace',undefined,admin)).json() as {submissions:{id:string;hasProof:boolean}[]}
  const result=staffView.submissions[0].id;assert.equal(staffView.submissions[0].hasProof,true)
  const location='events/campus/proof/'+result
  assert.equal((await call(location,undefined,neighbor)).status,404)
  assert.equal((await call(location,undefined,outside)).status,404)
  assert.equal((await call(location,undefined,cap)).headers.get('content-type'),'image/png')
  assert.equal((await action({action:'review',result,decision:'Approved'},admin)).status,200)
  assert.equal((await action({action:'publish'},admin)).status,200)
  const challenger=await login('captain-c@example.test')
  const lastSlot=await Promise.all([
   action({action:'register',name:'Kites',players:players.map((p,i)=>({...p,uid:String(904490000+i)}))},neighbor),
   action({action:'register',name:'Eagles',players:players.map((p,i)=>({...p,uid:String(904500000+i)}))},challenger)
  ])
  assert.deepEqual(lastSlot.map(r=>r.status).sort(),[200,409])
  const full=await (await call('events/campus')).json() as {slots:{filled:number;capacity:number}}
  assert.deepEqual(full.slots,{filled:2,capacity:2})
  assert.equal((await action({action:'withdraw',reason:'Team unavailable'},cap)).status,200)
  const after=await (await call('events/campus')).json() as {standings:{Open:{scored:{total:number}[]}};slots:{filled:number}}
  assert.equal(after.standings.Open.scored[0].total,16);assert.equal(after.slots.filled,1)
  const waitingCaptain=lastSlot[0].ok?challenger:neighbor
  assert.equal((await action({action:'register',name:'Reserve Team',players:players.map((p,i)=>({...p,uid:String(904510000+i)}))},waitingCaptain)).status,200)
  assert.equal((await action({action:'fee',rupees:'150'},admin)).status,409)
  assert.equal((await call('logout',{},cap)).status,200)
  assert.equal((await call('events/campus/workspace',undefined,cap)).status,401)
  assert.equal((await call('events/other')).status,200)
  const backupPath=join(temp,'backup.sqlite')
  const snapshot=()=>execFileSync(process.execPath,['--experimental-strip-types','server/backup.ts',backupPath],{env:{...process.env,SCRIM_DB:path},stdio:'pipe'})
  snapshot()
  assert.throws(snapshot,/EEXIST/)
  const restored=openStore(backupPath)
  const recoveredServer=createApp(restored,{origin}).listen(0,'127.0.0.1')
  try{
   await once(recoveredServer,'listening')
   const recoveredAddress=recoveredServer.address()
   if(!recoveredAddress||typeof recoveredAddress==='string')throw Error('No recovery listener.')
   const restoredState=JSON.parse(loadEvent(restored,'campus')!.state)
   assert.equal(restoredState.published[0].finishes,6)
   assert.equal(restoredState.squads.filter((s:{withdrawn?:boolean})=>!s.withdrawn).length,2)
   const evidence=restored.prepare('SELECT actor, type, data FROM proof WHERE result_id=?').get(result)
   assert.equal(evidence?.actor,a)
   assert.equal(evidence?.type,'image/png')
   assert.deepEqual(Buffer.from(evidence?.data as Uint8Array),Buffer.from(proof.split(',')[1],'base64'))
   const proofFromCopy=(cookie:string)=>fetch('http://127.0.0.1:'+recoveredAddress.port+'/api/'+location,{headers:{Cookie:cookie}})
   const authorized=await proofFromCopy(admin)
   assert.equal(authorized.status,200)
   assert.deepEqual(Buffer.from(await authorized.arrayBuffer()),Buffer.from(proof.split(',')[1],'base64'))
   const denied=await proofFromCopy(outside)
   assert.equal(denied.status,404)
   await denied.text()
  }finally{recoveredServer.closeAllConnections();await new Promise<void>(r=>recoveredServer.close(()=>r()));restored.close()}
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close()}
 try{const reopened=openStore(path);assert.equal(JSON.parse(loadEvent(reopened,'campus')!.state).published[0].finishes,6);assert.equal((reopened.prepare('SELECT count(*) AS total FROM audit').get() as {total:number}).total,9);reopened.close()}
 finally{rmSync(temp,{recursive:true,force:true})}
})

test('room credentials are isolated by event, lobby, check-in, withdrawal, and expiry',async()=>{
 const db=openStore(':memory:')
 const pw='synthetic-accounts-only'
 const owner=addAccount(db,'owner@example.test',pw,'organizer')
 const otherOwner=addAccount(db,'other-owner@example.test',pw,'organizer')
 const oldCaptain=addAccount(db,'original@example.test',pw,'captain')
 const reserve=addAccount(db,'reserve@example.test',pw,'captain')
 const tierTwo=addAccount(db,'tier-two@example.test',pw,'captain')
 const otherCaptain=addAccount(db,'other-captain@example.test',pw,'captain')
 const match={id:'first',title:'Match 01',map:'Erangel',time:'Today',status:'Scheduled' as const}
 const state:DB={squads:[],matches:[{...match,tier:'T3'},{...match,id:'next',title:'Match 02',tier:'T3'},{...match,id:'tier2',tier:'T2'}],submissions:[],published:[],moves:[],publishedAt:null,capacity:2}
 addEvent(db,{id:'campus',title:'Campus Cup',organizer:'Campus Club',owner,state,tiers:['T3','T2']})
 addEvent(db,{id:'elsewhere',title:'Other Cup',organizer:'Other Club',owner:otherOwner,state,tiers:['T3','T2']})
 const origin='http://127.0.0.1:4317',server=createApp(db,{origin}).listen(0,'127.0.0.1')
 await once(server,'listening')
 const address=server.address()
 if(!address||typeof address==='string')throw Error('No test listener.')
 const call=(path:string,cookie='',body?:object)=>fetch('http://127.0.0.1:'+address.port+'/api/'+path,{headers:{Cookie:cookie,...(body?{Origin:origin,'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})})
 const act=(cookie:string,fields:object,event='campus')=>call('events/'+event+'/action',cookie,fields)
 const login=async(name:string)=>{
  const res=await call('login/'+(['owner','other-owner'].includes(name)?'organizer':'player'),'',{email:name+'@example.test',password:pw})
  assert.equal(res.status,200)
  return res.headers.get('set-cookie')!.split(';')[0]
 }
 const room=(cookie:string,match='first',event='campus')=>call('events/'+event+'/room/'+match,cookie)
 const secret={roomCode:'901155',roomPassword:'Test-Room-A'}
 const replacementSecret={roomCode:'901156',roomPassword:'Test-Room-B'}
 const players=(offset:number)=>Array.from({length:4},(_,i)=>({name:'Player '+i,uid:String(offset+i)}))
 try{
  const [admin,outsider,original,replacement,wrongTier,otherEvent]=await Promise.all(['owner','other-owner','original','reserve','tier-two','other-captain'].map(login))
  assert.equal((await room(original)).status,404)
  for(const [session,name,base,event] of [[original,'Falcons',91000001,'campus'],[wrongTier,'Owls',92000001,'campus'],[otherEvent,'Herons',93000001,'elsewhere']] as const){
   assert.equal((await act(session,{action:'register',name,players:players(base)},event)).status,200)
  }
  assert.equal((await act(outsider,{action:'verify',squad:otherCaptain},'elsewhere')).status,200)
  assert.equal((await act(otherEvent,{action:'check-in'},'elsewhere')).status,200)
  assert.equal((await act(admin,{action:'verify',squad:tierTwo})).status,200)
  assert.equal((await act(admin,{action:'move',tier:'T2',squad:tierTwo,reason:'Other lobby'})).status,200)
  assert.equal((await act(wrongTier,{action:'check-in'})).status,200)
  const release={action:'release-room',match:'first',...secret}
  for(const cookie of [original,outsider])assert.equal((await act(cookie,release)).status,403)
  assert.equal((await act(admin,{...release,roomCode:'a b'})).status,400)
  assert.equal((await act(admin,release)).status,200)
  assert.equal((await act(outsider,{...release,roomPassword:'Other-Event'},'elsewhere')).status,200)
  assert.equal((await room('')).status,401)
  for(const cookie of [admin,original,replacement,outsider,wrongTier,otherEvent])assert.equal((await room(cookie)).status,404)
  assert.equal((await room(otherEvent,'first','elsewhere')).status,200)
  assert.equal((await room(original,'first','elsewhere')).status,404)
  assert.equal((await act(admin,{action:'verify',squad:oldCaptain})).status,200)
  assert.equal((await room(original)).status,404)
  assert.equal((await act(original,{action:'check-in'})).status,200)
  const response=await room(original)
  assert.equal(response.status,200)
  assert.equal(response.headers.get('cache-control'),'no-store')
  const revealed=await response.json() as {roomCode:string;roomPassword:string;version:string;expiresAt:number}
  assert.equal(revealed.roomPassword,secret.roomPassword)
  assert.equal(revealed.roomCode,secret.roomCode)
  assert.ok(revealed.expiresAt>Date.now())
  for(const [path,cookie] of [['events',''],['events/campus',''],['events/campus/workspace',original],['events/campus/workspace',admin]]){
   const payload=await (await call(path,cookie)).text()
   assert.ok(!payload.includes(secret.roomPassword)&&!payload.includes(secret.roomCode))
  }
  const report=async(cookie:string,title:string,matchId:string,finishes:number)=>{
   assert.equal((await act(cookie,{action:'submit',match:matchId,place:1,finishes,proof})).status,200)
   const work=await (await call('events/campus/workspace',admin)).json() as {submissions:{id:string;squadName:string;state:string}[]}
   const pending=work.submissions.find(r=>r.squadName===title&&r.state==='Pending')
   assert.ok(pending)
   assert.equal((await act(admin,{action:'review',result:pending.id,decision:'Approved'})).status,200)
   assert.equal((await act(admin,{action:'publish'})).status,200)
  }
  await report(original,'Falcons','first',6)
  assert.equal((await act(original,{action:'withdraw',reason:'Team unavailable'})).status,200)
  assert.equal((await room(original)).status,404)
  assert.equal((await act(admin,{action:'hide-room',match:'first'})).status,200)
  assert.equal((await act(admin,{action:'hide-room',match:'first'})).status,404)
  assert.equal((await act(replacement,{action:'register',name:'Reserves',players:players(94000001)})).status,200)
  assert.equal((await act(admin,{action:'release-room',match:'next',...replacementSecret})).status,200)
  assert.equal((await room(replacement,'next')).status,404)
  assert.equal((await act(admin,{action:'verify',squad:reserve})).status,200)
  assert.equal((await room(replacement,'next')).status,404)
  assert.equal((await act(replacement,{action:'check-in'})).status,200)
  assert.equal((await room(original,'next')).status,404)
  const next=await (await room(replacement,'next')).json() as typeof revealed
  assert.equal(next.roomPassword,replacementSecret.roomPassword)
  assert.notEqual(next.version,revealed.version)
  assert.equal((await act(admin,{action:'release-room',match:'next',...replacementSecret,roomPassword:'Rotated'})).status,200)
  const rotated=await (await room(replacement,'next')).json() as typeof revealed
  assert.equal(rotated.roomPassword,'Rotated')
  assert.notEqual(rotated.version,next.version)
  db.prepare('UPDATE match_room SET expires_at=0 WHERE event_id=? AND match_id=?').run('campus','next')
  assert.equal((await room(replacement,'next')).status,404)
  const work=await (await call('events/campus/workspace',replacement)).json() as {rooms:unknown[]}
  assert.deepEqual(work.rooms,[])
  await report(replacement,'Reserves','next',2)
  const board=await (await call('events/campus')).json() as {standings:{T3:{scored:{name:string;total:number}[]}}}
  assert.deepEqual(board.standings.T3.scored.map(({name,total})=>[name,total]),[['Falcons',16],['Reserves',12]])
  const audit=JSON.stringify(db.prepare('SELECT * FROM audit').all())
  for(const value of [secret.roomCode,secret.roomPassword,replacementSecret.roomPassword,'Rotated'])assert.ok(!audit.includes(value))
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close()}
})
