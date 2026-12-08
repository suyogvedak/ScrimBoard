import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {addAccount,openStore} from '../server/store.ts'
import {createApp} from '../server/http.ts'
import type {Message} from '../server/accounts.ts'

test('role-specific login, live event setup, private contacts, alternate permissions and one-use QR passes',async()=>{
 const db=openStore(':memory:'),pw='synthetic-password-29'
 const admin=addAccount(db,'admin@example.test',pw,'admin')
 const owner=addAccount(db,'staff@example.test',pw,'organizer')
 addAccount(db,'outside@example.test',pw,'organizer')
 const primaryId=addAccount(db,'lead@example.test',pw,'captain')
 addAccount(db,'backup@example.test',pw,'captain')
 db.prepare('INSERT INTO verified_account VALUES (?)').run(primaryId)
 const origin='http://127.0.0.1:4317'
 const messages:Message[]=[]
 const server=createApp(db,{origin,mail:async m=>{messages.push(m)}}).listen(0,'127.0.0.1')
 await once(server,'listening');const address=server.address()
 if(!address||typeof address==='string')throw Error('No test listener.')
 const call=(path:string,cookie='',body?:object)=>fetch('http://127.0.0.1:'+address.port+'/api/'+path,
  {headers:{Cookie:cookie,...(body?{Origin:origin,'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})})
 const enter=(user:string,portal:string)=>call('login/'+portal,'',{email:user+'@example.test',password:pw})
 const session=async(user:string,portal:string)=>{const r=await enter(user,portal);assert.equal(r.status,200);return r.headers.get('set-cookie')!.split(';')[0]}
 const act=(cookie:string,body:object)=>call('events/campus/action',cookie,body)
 const settings={slug:'campus',title:'Campus Cup',organizer:'Campus Club',capacity:2,format:'open',owner}
 const players=Array.from({length:4},(_,i)=>({uid:String(930000000+i),name:'Player '+i}))
 try{
  assert.notEqual(admin,owner)
  assert.equal((await enter('staff','player')).status,401)
  assert.equal((await enter('lead','admin')).status,401)
  assert.equal((await enter('admin','organizer')).status,401)
  const [root,staff,outside,lead,backup]=await Promise.all([session('admin','admin'),session('staff','organizer'),session('outside','organizer'),session('lead','player'),session('backup','player')])
  assert.equal((await call('admin/organizers',staff)).status,403)
  assert.equal((await call('admin/organizers',root)).status,200)
  assert.equal((await call('events/create',lead,settings)).status,403)
  assert.equal((await call('events/create',root,settings)).status,201)
  assert.equal((await call('events/create',staff,{...settings,slug:'self-run',owner:admin})).status,201)
  assert.equal((await call('events/self-run/workspace',staff)).status,200)
  assert.equal((await call('events/campus/workspace',root)).status,403)
  assert.equal((await call('events/campus/workspace',outside)).status,403)
  assert.equal((await act(outside,{action:'event-settings',title:'Changed',organizer:'Campus Club',capacity:3})).status,403)
  assert.equal((await act(staff,{action:'event-settings',title:'Updated Campus Cup',organizer:'Campus Club',capacity:3})).status,200)
  const published=await (await call('events/campus')).json() as {title:string;slots:{capacity:number}}
  assert.equal(published.title,'Updated Campus Cup');assert.equal(published.slots.capacity,3)
  assert.equal((await act(lead,{action:'register',name:'Falcons',players})).status,200)
  assert.equal((await act(lead,{action:'invite-alternate',email:'backup@example.test'})).status,200)
  assert.equal((await act(backup,{action:'register',name:'Not a new squad',players})).status,409)
  assert.equal((await act(backup,{action:'accept-alternate'})).status,200)
  assert.equal((await act(backup,{action:'withdraw',reason:'No'})).status,403)
  assert.equal((await act(backup,{action:'invite-alternate',email:'another@example.test'})).status,403)
  assert.equal((await act(backup,{action:'check-in'})).status,409)
  assert.equal((await call('events/campus/checkin-pass',lead,{})).status,403)
  assert.equal((await act(staff,{action:'verify',squad:primaryId})).status,200)
  const w=await (await call('events/campus/workspace',backup)).json() as {captainRole:string;squad:{id:string};event:{slots:{filled:number}}}
  assert.equal(w.captainRole,'alternate');assert.equal(w.squad.id,primaryId);assert.equal(w.event.slots.filled,1)
  assert.equal((await call('account/contact',lead,{channel:'email',address:'other@example.test'})).status,400)
  assert.equal((await call('account/contact',lead,{channel:'phone',address:'+919876543210'})).status,200)
  assert.equal(await (await call('account/contact',backup)).json(),null)
  assert.equal((await call('account/contact',lead,{channel:'email',address:'lead@example.test'})).status,200)
  const sent=await call('events/campus/checkin-pass',lead,{deliver:true})
  assert.equal(sent.status,200)
  const pass=await sent.json() as {url:string;delivered:boolean}
  assert.equal(pass.delivered,true);assert.equal(messages[0].to,'lead@example.test');assert.match(messages[0].attachment?.content??'',/^iVBOR/)
  const u=new URL(pass.url)
  assert.equal(u.pathname,'/login/organizer')
  const token=new URLSearchParams(u.hash.slice(1)).get('checkin')
  assert.ok(token)
  assert.equal((await call('events/campus/checkin-pass',lead,{deliver:true})).status,429)
  assert.equal((await act(outside,{action:'redeem-pass',token})).status,403)
  assert.equal((await act(backup,{action:'redeem-pass',token})).status,403)
  assert.equal((await act(staff,{action:'redeem-pass',token})).status,200)
  assert.equal((await act(staff,{action:'redeem-pass',token})).status,404)
  assert.equal((await act(lead,{action:'revoke-alternate'})).status,200)
  assert.equal((await act(backup,{action:'check-in'})).status,409)
  const revoked=await call('events/campus/checkin-pass',backup,{})
  assert.equal(revoked.status,403)
  assert.equal((await call('account/contact',lead,{channel:null})).status,200)
  assert.equal(await (await call('account/contact',lead)).json(),null)
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close()}
})
