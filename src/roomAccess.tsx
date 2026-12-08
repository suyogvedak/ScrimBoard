import {useEffect,useState,type FormEvent} from 'react'
import type {Match} from './domain.ts'

export type RoomRelease={matchId:string;version:string;expiresAt:number}
export type RoomDetails=Omit<RoomRelease,'matchId'>&{roomCode:string;roomPassword:string}
type RoomActions=(action:object,done:string)=>Promise<void>

export function ManageRooms({matches,rooms,busy,send}:{matches:Match[];rooms:RoomRelease[];busy:boolean;send:RoomActions}){
 const [match,setMatch]=useState('')
 const release=rooms.find(r=>r.matchId===match)
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault()
  const form=e.currentTarget,fields=new FormData(form)
  if(!match)return
  const roomCode=String(fields.get('roomCode')??''),roomPassword=String(fields.get('roomPassword')??'')
  form.reset()
  void send({action:'release-room',match,roomCode,roomPassword},'Room details released for one hour.')
 }
 return <section className="card pad workspace-panel" aria-labelledby="manage-rooms-heading">
  <h2 id="manage-rooms-heading">Release BGMI room details</h2>
  <p>Create the room in BGMI first. Only verified, checked-in captains in this match’s lobby can reveal the details. A release expires after one hour.</p>
  <form className="stack" autoComplete="off" onSubmit={submit}>
   <label><span id="organizer-room-match">BGMI match</span><select aria-labelledby="organizer-room-match" required value={match} onChange={e=>setMatch(e.target.value)}>
    <option value="">Choose a match</option>
    {matches.map(m=><option key={m.id} value={m.id}>{m.title} · {m.tier}</option>)}
   </select></label>
   <div className="form-row"><label>BGMI room ID<input name="roomCode" required maxLength={32} spellCheck={false}/></label>
   <label>BGMI room password<input name="roomPassword" type="password" required maxLength={32} autoComplete="new-password"/></label></div>
   <div className="actions"><button type="submit" className="primary" disabled={busy||!match}>{release?'Replace room details':'Release room details'}</button>
    {release&&<button type="button" className="secondary" disabled={busy} onClick={()=>send({action:'hide-room',match},'Room details hidden.')}>Hide room details</button>}</div>
  </form>
  {release&&<p>Released until {new Date(release.expiresAt).toLocaleTimeString()}. Hiding details here can’t undo what a captain already saw. If a team drops out after seeing the password, change it in BGMI before releasing the new details.</p>}
 </section>
}

function RevealRoom({release,match,load}:{release:RoomRelease;match:Match;load:(match:string)=>Promise<RoomDetails>}){
 const [details,setDetails]=useState<RoomDetails>()
 const [busy,setBusy]=useState(false),[error,setError]=useState('')
 useEffect(()=>{
  const timer=window.setTimeout(()=>setDetails(undefined),Math.max(0,release.expiresAt-Date.now()))
  return ()=>window.clearTimeout(timer)
 },[release.expiresAt])
 const reveal=async()=>{
  setError('');setBusy(true)
  try{
   const next=await load(match.id)
   if(next.version===release.version&&next.expiresAt>Date.now())setDetails(next)
   else setError('The room release changed. Wait for the match to refresh.')
  }catch(e){setDetails(undefined);setError(e instanceof Error?e.message:'Room details are not available.')}
  finally{setBusy(false)}
 }
 return <div className="review stack"><strong>{match.title} · {match.tier}</strong>
  {details?<><dl><dt>Room ID</dt><dd>{details.roomCode}</dd><dt>Room password</dt><dd>{details.roomPassword}</dd></dl>
   <button type="button" className="secondary" onClick={()=>setDetails(undefined)}>Hide my room details</button></>:
   <button type="button" className="secondary" disabled={busy||release.expiresAt<=Date.now()} onClick={reveal}>Reveal room details</button>}
  {error&&<p role="alert">{error}</p>}
 </div>
}

export function CaptainRooms({matches,rooms,load}:{matches:Match[];rooms:RoomRelease[];load:(match:string)=>Promise<RoomDetails>}){
 return <section className="card pad workspace-panel"><h2>BGMI room access</h2>
  {rooms.length===0&&<p>Room details appear here after check-in once the organizer releases them for your lobby.</p>}
  {rooms.map(r=>{const match=matches.find(m=>m.id===r.matchId)
   return match&&<RevealRoom key={r.matchId+':'+r.version} release={r} match={match} load={load}/>
  })}
 </section>
}
