import test from 'node:test'
import assert from 'node:assert/strict'
import {moveSquad,publish,register,review,submit,table,videoId} from '../src/domain.ts'
import {seed} from '../src/seed.ts'
test('publishing isolates tier and historical results survive a move',()=>{
 const before=table(seed,'T3')
 const moved=moveSquad(seed,'s0','T2','Qualified')
 assert.deepEqual(table(moved,'T3'),before)
 assert.equal(table(moved,'T2').length,0)
 assert.equal(moved.squads[0].checked,false)
 assert.equal(moved.moves[0].to,'T2')
})
test('pending scores stay unpublished until reviewed and published',()=>{
 const next=review(seed,'demo-pending','Approved','')
 assert.equal(table(next,'T3','m2').length,0)
 assert.equal(table(publish(next),'T3','m2')[0].total,13)
})
test('captain cannot submit twice or for a lobby outside their tier',()=>{
 assert.throws(()=>submit(seed,'s0',{match:'m1',place:1,finishes:8}))
 assert.throws(()=>submit(seed,'s0',{match:'m3',place:1,finishes:8}))
 assert.equal(submit(seed,'s0',{match:'m2',place:1,finishes:5}).submissions[0].state,'Pending')
})
test('rejects unapproved and unchecked-in squads and duplicate roster UIDs',()=>{
 const players=[...seed.squads[0].players]
 assert.throws(()=>register(seed,'new','Squad',players))
 assert.throws(()=>submit(moveSquad(seed,'s0','T2','Moved'),'s0',{match:'m3',place:1,finishes:8}))
})
test('stream parser accepts real YouTube URL patterns only',()=>{
 for(const url of ['https://youtu.be/abcdefghijk','https://www.youtube.com/live/abcdefghijk?si=x','https://youtube.com/watch?v=abcdefghijk']) assert.equal(videoId(url),'abcdefghijk')
 for(const url of ['https://youtube.com.evil.test/watch?v=abcdefghijk','javascript:alert(1)','https://user@youtube.com/watch?v=abcdefghijk','https://youtu.be/abcdefghijk/other']) assert.equal(videoId(url),null)
})

import {events,eventStorageKey} from '../src/events.ts'
test('events have separate storage and standings, even with identical local match IDs',()=>{
 const [community,campus]=events
 assert.notEqual(eventStorageKey(community),eventStorageKey(campus))
 assert.equal(table(community.initial,'T3','m1')[0].name,'Nova Pulse')
 assert.equal(table(campus.initial,'Open','m1')[0].name,'Circuit Breakers')
 assert.equal(table(campus.initial,'T3').length,0)
})
test('an Open event registration starts unverified and cannot report before check-in',()=>{
 const event=events[1]
 const players=Array.from({length:4},(_,i)=>({name:'Sample '+i,uid:String(73300000+i),verified:false}))
 const next=register(event.initial,'fresh','New squad',players,event.tiers[0])
 assert.equal(next.squads.at(-1)?.tier,'Open')
 assert.equal(next.squads.at(-1)?.verified,false)
 assert.throws(()=>submit(next,'fresh',{match:'m2',place:1,finishes:2}))
 assert.ok(!events[0].initial.squads.some(s=>s.id==='fresh'))
})
