import test from 'node:test'
import assert from 'node:assert/strict'
import {register,submit,moveSquad} from '../src/domain.ts'
import {board,checkIn,configureFee,demoPayment} from '../src/fees.ts'
import {events} from '../src/events.ts'
const [community,campus]=events
const players=Array.from({length:4},(_,i)=>({name:'Example '+i,uid:String(70405800+i),verified:false}))
const registered=(event=campus)=>register(event.initial,'test','New team',players,event.tiers[0])
const accept=(db:ReturnType<typeof registered>)=>({...db,squads:db.squads.map(s=>s.id==='test'?{...s,verified:true}:s)})
test('free accepted squads appear unranked; pending registrations stay hidden',()=>{
 const db=registered(community)
 assert.ok(!board(db,'T3').awaiting.some(s=>s.id==='test'))
 assert.ok(board(accept(db),'T3').awaiting.some(s=>s.id==='test'))
 assert.ok(!board(accept(db),'T3','m1').awaiting.some(s=>s.id==='test'))
})
test('paid squad must be accepted and paid before entering standings or checking in',()=>{
 const db=registered()
 assert.throws(()=>demoPayment(db,'test','UPI','Paid','Captain'))
 const approved=accept(db)
 assert.throws(()=>checkIn(approved,'test'))
 assert.throws(()=>submit(approved,'test',{match:'m2',place:1,finishes:3}))
 const failed=demoPayment(approved,'test','UPI','Failed','Captain')
 assert.equal(failed.squads.at(-1)?.payment?.status,'Failed')
 assert.ok(!board(failed,'Open').awaiting.some(s=>s.id==='test'))
 const paid=demoPayment(failed,'test','Card','Paid','Captain')
 assert.equal(paid.squads.at(-1)?.payment?.status,'Paid')
 assert.ok(board(paid,'Open').awaiting.some(s=>s.id==='test'))
 assert.ok(checkIn(paid,'test').squads.at(-1)?.checked)
 assert.throws(()=>demoPayment(paid,'test','UPI','Paid','Captain'))
})
test('fee changes do not mutate existing registrations and desk payment is staff only',()=>{
 const prev=accept(registered())
 const next=configureFee(prev,'220.75',['Card'])
 assert.equal(next.fee?.paise,22075)
 assert.equal(next.squads.at(-1)?.payment?.paise,15000)
 assert.throws(()=>demoPayment(next,'test','Offline desk','Paid','Captain'))
 assert.equal(demoPayment(next,'test','Offline desk','Paid','Organizer').squads.at(-1)?.payment?.via,'Offline desk')
 assert.equal(configureFee(next,'0',[]).fee,undefined)
 assert.throws(()=>configureFee(next,'-1',['Card']))
})
test('promotion adds an unranked entry to the destination but keeps historical results',()=>{
 const moved=moveSquad(community.initial,'s0','T2','Promotion')
 assert.equal(board(moved,'T3').scored[0].id,'s0')
 assert.ok(board(moved,'T2').awaiting.some(s=>s.id==='s0'))
})
