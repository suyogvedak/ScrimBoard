import assert from 'node:assert/strict'
import test from 'node:test'
import {once} from 'node:events'
import {createApp} from '../server/http.ts'
import {addAccount,openStore} from '../server/store.ts'
import type {Message,Purpose} from '../server/accounts.ts'

test('verified signup creates only captains and reset invalidates all prior sessions',async()=>{
 const db=openStore(':memory:')
 const staff=addAccount(db,'staff@example.test','organizer-local-password','organizer')
 const origin='http://127.0.0.1:4317'
 const messages:Message[]=[]
 const server=createApp(db,{origin,mail:async m=>{messages.push(m)}}).listen(0,'127.0.0.1')
 await once(server,'listening')
 const address=server.address()
 if(!address||typeof address==='string')throw Error('Missing test listener.')
 const call=(path:string,body?:object,cookie='',site=origin)=>fetch('http://127.0.0.1:'+address.port+'/api/'+path,
  {headers:{Cookie:cookie,...(body?{Origin:site,'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})})
 const signup=(email:string)=>call('account/signup/request',{email,kind:'organizer'})
 const reset=(email:string)=>call('account/reset/request',{email})
 const complete=(purpose:Purpose,token:string,password:string)=>call('account/'+purpose+'/complete',{token,password,kind:'organizer'})
 const link=(purpose:Purpose,i:number)=>{
  const u=new URL(messages[i].text.split('\n').find(s=>s.startsWith(origin))!)
  assert.equal(u.pathname,'/login/player')
  assert.equal(u.search,'')
  return new URLSearchParams(u.hash.slice(1)).get(purpose)!
 }
 const pass='verified-captain-secret',newPass='replacement-account-secret'
 const user='captain@example.test'
 try{
  assert.deepEqual(await (await call('account/options')).json(),{emailLinks:true})
  assert.equal((await call('account/signup/request',{email:user},'','https://not-ours.example')).status,403)
  assert.equal((await signup('not an email')).status,400)
  assert.deepEqual(await (await reset('staff@example.test')).json(),{ok:true})
  assert.deepEqual(await (await reset('nobody@example.test')).json(),{ok:true})
  assert.equal(messages.length,0)
  assert.equal((await signup('Captain@example.test')).status,202)
  assert.equal(messages.length,1)
  assert.equal(messages[0].to,user)
  assert.equal((await call('login',{email:user,password:pass})).status,401)
  const token=link('signup',0)
  assert.match(token,/^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(db.prepare('SELECT token FROM account_link').all()).includes(token))
  assert.equal((await complete('reset',token,pass)).status,400)
  const attempts=await Promise.all([complete('signup',token,pass),complete('signup',token,pass)])
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,400])
  const account=db.prepare('SELECT kind,id FROM account WHERE email=?').get(user)
  assert.equal(account?.kind,'captain')
  assert.notEqual(account?.id,staff)
  assert.equal((await signup(user)).status,202)
  assert.equal(messages.length,1)
  const login=async()=>{const r=await call('login',{email:user,password:pass});assert.equal(r.status,200);return r.headers.get('set-cookie')!.split(';')[0]}
  const cookies=await Promise.all([login(),login()])
  assert.equal((await reset(user)).status,202)
  assert.equal(messages.length,2)
  const recovery=link('reset',1)
  assert.equal((await complete('reset',recovery,'short')).status,400)
  assert.equal((await complete('reset',recovery,newPass)).status,200)
  assert.equal((await complete('reset',recovery,newPass)).status,400)
  for(const cookie of cookies)assert.equal(await (await call('session',undefined,cookie)).json(),null)
  assert.equal((await call('login',{email:user,password:pass})).status,401)
  assert.equal((await call('login',{email:user,password:newPass})).status,200)
  for(let i=0;i<4;i++)assert.equal((await signup('expire@example.test')).status,202)
  assert.equal(messages.length,5)
  const expired=link('signup',2)
  db.prepare('UPDATE account_link SET expires=0 WHERE email=?').run('expire@example.test')
  assert.equal((await complete('signup',expired,pass)).status,400)
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close()}
})
