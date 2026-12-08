import {seed} from './seed.ts'
import {publish,type DB,type Tier} from './domain.ts'

export type DemoEvent = {id:string;organizer:string;title:string;kind:string;description:string;date:string;tiers:readonly Tier[];initial:DB}
const campus:DB={
 squads:[
  {id:'s0',name:'Circuit Breakers',tier:'Open',verified:true,checked:true,players:[0,1,2,3].map(i=>({name:'Circuit '+(i+1),uid:String(6014000000+i),verified:true}))},
  {id:'s1',name:'Campus Strikers',tier:'Open',verified:true,checked:true,players:[0,1,2,3].map(i=>({name:'Striker '+(i+1),uid:String(6014100000+i),verified:true}))}
 ],
 matches:[{id:'m1',title:'Campus Match 01',map:'Erangel',tier:'Open',time:'16:30 IST',status:'Replay'},{id:'m2',title:'Campus Match 02',map:'Miramar',tier:'Open',time:'17:15 IST',status:'Scheduled'}],
 submissions:[{id:'campus-r1',match:'m1',squad:'s0',place:1,finishes:4,state:'Approved',note:''},{id:'campus-r2',match:'m1',squad:'s1',place:2,finishes:5,state:'Approved',note:''}],
 published:[],moves:[],publishedAt:null,capacity:12,feeConfigured:true,fee:{paise:15000,methods:['UPI','Card','Net banking','Offline desk']}
}
export const events:DemoEvent[]=[
 {id:'community-scrim-night',organizer:'Community Scrims',title:'Community Scrim Night',kind:'Tiered scrim',description:'Community practice lobbies with separate T3, T2, T1 and Open standings.',date:'05 Dec · IST',tiers:['T3','T2','T1','Open'],initial:{...seed,capacity:16}},
 {id:'campus-cup',organizer:'Campus Esports Club',title:'Campus Cup',kind:'College event',description:'An untiered college cup with its own squads, match schedule and standings.',date:'06 Dec · IST',tiers:['Open'],initial:publish(campus,'2026-12-06T11:50:00Z')}
]
export function eventStorageKey(event:DemoEvent){return event.id==='community-scrim-night'?'scrimboard-preview-v1':'scrimboard-preview-v2:'+event.id}
