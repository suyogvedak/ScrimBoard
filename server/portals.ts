import {addEvent,tx,type Actor,type Store} from './store.ts'
import {tiers,type Tier} from '../src/domain.ts'

export const portalPath:Record<Actor['kind'],string>={captain:'/login/player',organizer:'/login/organizer',admin:'/login/admin'}
export const portalRoles:Record<string,Actor['kind']>={player:'captain',organizer:'organizer',admin:'admin'}
export const accountRole="CASE WHEN EXISTS (SELECT 1 FROM platform_admin p WHERE p.actor=a.id) THEN 'admin' ELSE a.kind END"
export function organizerAccounts(db:Store){
 return db.prepare("SELECT id,email FROM account WHERE kind='organizer' ORDER BY email").all()
}
export function createEventFromPortal(db:Store,user:Actor,data:Record<string,unknown>){
 const slug=typeof data.slug==='string'?data.slug.trim().toLowerCase():''
 const title=typeof data.title==='string'?data.title.trim():''
 const organizer=typeof data.organizer==='string'?data.organizer.trim():''
 const owner=user.kind==='organizer'?user.id:typeof data.owner==='string'?data.owner:''
 const capacity=data.capacity
 const format=data.format
 if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)||slug.length>64||!title||title.length>80||!organizer||organizer.length>80||typeof capacity!=='number'||!Number.isInteger(capacity)||capacity<2||capacity>100||!['open','tiered'].includes(String(format)))return null
 const allowed:Tier[]=format==='open'?['Open']:[...tiers]
 return tx(db,()=>{
  if(db.prepare('SELECT 1 FROM event WHERE id=?').get(slug)||!organizerAccounts(db).some(row=>row.id===owner))return null
  addEvent(db,{id:slug,title,organizer,owner,tiers:allowed,state:{squads:[],matches:[],submissions:[],published:[],moves:[],publishedAt:null,capacity}})
  db.prepare('INSERT INTO audit(event_id,actor,action,target,at) VALUES (?,?,?,?,?)').run(slug,user.id,'create-event',owner,new Date().toISOString())
  return slug
 })
}
