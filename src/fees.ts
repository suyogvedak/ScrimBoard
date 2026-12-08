import {eligible,paymentMethods,table,type DB,type Tier,type PaymentMethod} from './domain.ts'
export const inr=(paise:number)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2}).format(paise/100)
export function configureFee(db:DB,rupees:string,methods:PaymentMethod[]):DB {
 if(!/^\d{1,5}(\.\d{1,2})?$/.test(rupees))throw Error('Enter an amount in rupees, with up to two decimal places.')
 const [whole,decimal='']=rupees.split('.');const paise=Number(whole)*100+Number(decimal.padEnd(2,'0'))
 const unique=[...new Set(methods)]
 if(paise===0)return {...db,fee:undefined,feeConfigured:true}
 if(paise<100 || paise>1000000)throw Error('Use a demo fee from ₹1 to ₹10,000.')
 if(!unique.length||unique.some(m=>!paymentMethods.includes(m)))throw Error('Choose at least one payment method.')
 return {...db,fee:{paise,methods:unique},feeConfigured:true}
}
export function demoPayment(db:DB,squadId:string,via:PaymentMethod,result:'Paid'|'Failed',actor:'Captain'|'Organizer'):DB {
 const squad=db.squads.find(s=>s.id===squadId)
 const old=squad?.payment
 if(!squad?.verified||squad.withdrawn||!old||old.status==='Paid'||!old.methods.includes(via))throw Error('This registration does not have an eligible unpaid fee.')
 if(via==='Offline desk'&&(actor!=='Organizer'||result!=='Paid'))throw Error('Only organizers can record a desk payment.')
 if(via!=='Offline desk'&&actor!=='Captain')throw Error('Online payments are initiated by the captain.')
 return {...db,squads:db.squads.map(s=>s.id===squadId?{...s,payment:{...old,via,status:result,ref:result==='Paid'?'DEMO-'+crypto.randomUUID().slice(0,8).toUpperCase():undefined}}:s)}
}
export function checkIn(db:DB,squadId:string):DB {
 const s=db.squads.find(row=>row.id===squadId)
 if(!eligible(s))throw Error('Roster approval and any entry fee must be complete before check-in.')
 return {...db,squads:db.squads.map(row=>row.id===squadId?{...row,checked:true}:row)}
}
export function board(db:DB,tier:Tier,match?:string) {
 const scored=table(db,tier,match),rankedIds=new Set(scored.map(x=>x.id))
 // Historic matches without stored roster snapshots show only their actual results.
 const historyOnly=!!match&&db.published.some(r=>r.match===match)
 const awaiting=historyOnly?[]:db.squads.filter(s=>s.tier===tier&&eligible(s)&&!rankedIds.has(s.id)).map(s=>({id:s.id,name:s.name})).sort((a,b)=>a.name.localeCompare(b.name))
 return {scored,awaiting}
}
