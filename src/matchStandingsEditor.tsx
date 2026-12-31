import {useState,type FormEvent} from 'react'
import {MAX_MATCH_SQUADS,points,placement,type Match,type Submission} from './domain.ts'

type Result=Submission&{hasProof:boolean}
type Props={eventId:string;matches:Match[];submissions:Result[];busy:boolean;send:(action:object,done:string)=>Promise<void>}
type Draft={place:string;finishes:string}
function ScoreForm({eventId,match,rows,busy,send}:Pick<Props,'eventId'|'busy'|'send'>&{match:Match;rows:Result[]}){
 const [draft,setDraft]=useState<Record<string,Draft>>(()=>Object.fromEntries(rows.map(r=>[r.id,{place:String(r.place),finishes:String(r.finishes)}])))
 const update=(id:string,key:keyof Draft,value:string)=>setDraft(d=>({...d,[id]:{...d[id],[key]:value}}))
 const changes=rows.filter(r=>draft[r.id].place!==String(r.place)||draft[r.id].finishes!==String(r.finishes))
 function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault()
  const reason=String(new FormData(e.currentTarget).get('reason')??'').trim()
  void send({action:'correct-results',match:match.id,reason,changes:changes.map(r=>({id:r.id,expectedPlace:r.place,expectedFinishes:r.finishes,expectedState:r.state,place:Number(draft[r.id].place),finishes:Number(draft[r.id].finishes)}))},'Score corrections saved. Review pending results and publish approved standings when ready.')
 }
 return <form className="stack" onSubmit={save}>
  <div className="table-scroll"><table><thead><tr><th>SQUAD / STATUS</th><th>PLACEMENT</th><th>FINISHES</th><th>PLACEMENT PTS</th><th>TOTAL PTS</th></tr></thead>
   <tbody>{rows.map(r=>{
    const d=draft[r.id],p=Number(d.place),f=Number(d.finishes)
    const valid=d.place!==''&&d.finishes!==''&&Number.isInteger(p)&&p>=1&&p<=MAX_MATCH_SQUADS&&Number.isInteger(f)&&f>=0&&f<=100
    const label=r.squadName??r.squad
    return <tr key={r.id}><td><strong>{label}</strong><br/><small>{r.state}</small>{r.hasProof&&<><br/><a href={'/api/events/'+eventId+'/proof/'+r.id} target="_blank" rel="noreferrer">Proof</a></>}</td>
     <td><input aria-label={label+' placement'} type="number" min="1" max={MAX_MATCH_SQUADS} value={d.place} onChange={e=>update(r.id,'place',e.target.value)} required style={{minWidth:72}}/></td>
     <td><input aria-label={label+' finishes'} type="number" min="0" max="100" value={d.finishes} onChange={e=>update(r.id,'finishes',e.target.value)} required style={{minWidth:72}}/></td>
     <td>{valid?placement[p-1]??0:'–'}</td><td>{valid?points(p,f):'–'}</td></tr>
   })}</tbody></table></div>
  <label>Reason for score correction<input name="reason" maxLength={300} required placeholder="Example: verified against the result screenshot"/></label>
  <button type="submit" className="primary" disabled={busy||!changes.length}>Save score corrections ({changes.length})</button>
  <p>Correct two squads in one save if their placements need swapping. Approved corrections remain approved; pending or returned corrections require review. The public standings only change when you publish approved standings below.</p>
 </form>
}
export function MatchStandingsEditor({eventId,matches,submissions,busy,send}:Props){
 const [selected,setSelected]=useState('')
 const match=matches.find(m=>m.id===selected)??matches.find(m=>submissions.some(r=>r.match===m.id))??matches[0]
 const rows=match?submissions.filter(r=>r.match===match.id).sort((a,b)=>a.place-b.place||a.id.localeCompare(b.id)):[]
 return <section className="card pad workspace-panel"><h2>Edit match standings</h2><p>Choose a match and correct existing captain submissions using the original evidence. Points are calculated automatically.</p>
  {!match?<p>No matches yet. Add one in Control Room.</p>:<>
   <label>Match to edit<select value={match.id} onChange={e=>setSelected(e.target.value)}>{matches.map(m=><option value={m.id} key={m.id}>{m.title} · {m.tier}</option>)}</select></label>
   {!rows.length?<p>No results submitted for this match yet. A captain must submit a result with proof first.</p>:<ScoreForm key={JSON.stringify([match.id,rows.map(r=>[r.id,r.place,r.finishes,r.state])])} eventId={eventId} match={match} rows={rows} busy={busy} send={send}/>}
  </>}
 </section>
}
