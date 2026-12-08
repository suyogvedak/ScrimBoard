import test from 'node:test'
import assert from 'node:assert/strict'
import {table,register} from '../src/domain.ts'
import {seed} from '../src/seed.ts'
import {slots,withdraw,updateRoster} from '../src/teams.ts'
import {checkIn} from '../src/fees.ts'
const players=Array.from({length:4},(_,i)=>({name:'New '+i,uid:String(81123300+i),verified:false}))
test('withdrawal opens one slot, blocks check-in, and retains published results',()=>{
 const full={...seed,capacity:seed.squads.length}
 assert.throws(()=>register(full,'new','New team',players))
 const next=withdraw(full,'s0','Captain','Unable to attend')
 assert.equal(slots(next).filled,slots(full).filled-1)
 assert.equal(table(next,'T3','m1').find(r=>r.id==='s0')?.total,18)
 assert.throws(()=>checkIn(next,'s0'))
 assert.equal(register(next,'new','New team',players).squads.at(-1)?.id,'new')
})
test('player identity changes require re-verification while old match names remain',()=>{
 const next=updateRoster(seed,'s0','Updated team',players)
 const s=next.squads.find(r=>r.id==='s0')!
 assert.equal(s.verified,false)
 assert.equal(s.checked,false)
 assert.equal(table(next,'T3','m1').find(r=>r.id==='s0')?.name,'Nova Pulse')
 assert.throws(()=>updateRoster(seed,'s0','Duplicate roster',seed.squads[1].players))
})
