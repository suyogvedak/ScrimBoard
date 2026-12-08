import {publish,type DB,type Squad,type Submission,type Match} from './domain.ts'
const names=['Nova Pulse','Vector Nine','Aftershock','Ghost Circuit','Orbit Esports','Night Shift','Zero Gravity','Crimson Fox','Skyline','Pixel Storm','Team Catalyst']
const squads:Squad[]=names.map((name,i)=>({id:'s'+i,name,tier:i<6?'T3':i<9?'T2':'T1',verified:true,checked:true,players:Array.from({length:4},(_,p)=>({name:p===0?name.split(' ')[0]+'Lead':'Player '+(p+1),uid:String(5570000000+i*10+p),verified:true}))}))
const matches:Match[]=[
 {id:'m1',title:'Match 01',map:'Erangel',tier:'T3',time:'18:00 IST',status:'Replay'},
 {id:'m2',title:'Match 02',map:'Miramar',tier:'T3',time:'18:45 IST',status:'Scheduled'},
 {id:'m3',title:'Match 03',map:'Sanhok',tier:'T2',time:'19:30 IST',status:'Scheduled'},
 {id:'m4',title:'Match 04',map:'Erangel',tier:'T1',time:'20:15 IST',status:'Scheduled'},
 {id:'m5',title:'Campus exhibition',map:'Erangel',tier:'Open',time:'21:00 IST',status:'Scheduled'}]
const scores:Submission[]=squads.slice(0,6).map((s,i)=>({id:'r'+i,match:'m1',squad:s.id,place:i+1,finishes:[8,10,6,5,3,1][i],state:'Approved',note:''}))
const base:DB={squads,matches,submissions:scores,published:[],publishedAt:null,moves:[{id:'demo-move-1',squad:'s6',from:'T3',to:'T2',at:'2026-12-04T14:00:00Z',reason:'Qualified in the previous practice lobby.'},{id:'demo-move-2',squad:'s4',from:'T2',to:'T3',at:'2026-12-04T14:05:00Z',reason:'Placed in the organizer’s reassignment band.'}]}
export const seed:DB={...publish(base,'2026-12-05T12:40:00Z'),submissions:[{id:'demo-pending',match:'m2',squad:'s1',place:2,finishes:7,state:'Pending',note:''},...scores]}
