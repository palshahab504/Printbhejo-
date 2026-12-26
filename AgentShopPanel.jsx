import React,{useEffect,useRef,useState} from "react";
import {Camera,MapPin,Search,QrCode,Download,Printer,RefreshCw,Store,CheckCircle2} from "lucide-react";
import QRCode from "qrcode";
import jsQR from "jsqr";
import {supabase} from "./config";

export default function AgentShopPanel({user,profile,isAdmin,staff=[]}){
 const [email,setEmail]=useState(""),[mobile,setMobile]=useState(""),[account,setAccount]=useState(null),[shop,setShop]=useState(""),[address,setAddress]=useState(""),[password,setPassword]=useState(""),[qr,setQr]=useState(""),[gps,setGps]=useState(null),[busy,setBusy]=useState(false),[msg,setMsg]=useState(""),[camera,setCamera]=useState(false);
 const [batchCount,setBatchCount]=useState("30"),[generated,setGenerated]=useState([]),[agentId,setAgentId]=useState(""),[assignBusy,setAssignBusy]=useState(false),[printed,setPrinted]=useState(false);
 const video=useRef(null),canvas=useRef(null),stream=useRef(null),scanTimer=useRef(null);
 const invoke=async(body)=>{const {data,error}=await supabase.functions.invoke("agent-shop-onboarding",{body});if(error)throw new Error(error.message||"Request failed");if(data?.error)throw new Error(data.error);return data};
 async function lookup(){setMsg("");setAccount(null);if(!email.trim()&&!mobile.trim()){setMsg("Please enter an email address or mobile number to search.");return}setBusy(true);try{const d=await invoke({action:"lookup",email,mobile});if(d.exists){setAccount(d);setShop(d.shop_name||d.full_name||"");setEmail(d.email||email);setMobile(d.mobile||mobile);setAddress(d.address||"");setGps(d.latitude!=null&&d.longitude!=null?{latitude:d.latitude,longitude:d.longitude}:null);setMsg("Account found. Existing login credentials will remain unchanged.");}else{setAccount({exists:false});setShop("");setAddress("");setPassword("");setMsg("No matching account found. You can create a new shop account below.");}}catch(e){setMsg(e.message)}finally{setBusy(false)}}
 function locate(){
  setMsg("");
  if(!window.isSecureContext){setMsg("Location access requires a secure HTTPS connection.");return}
  if(!navigator.geolocation){setMsg("This browser does not support location services.");return}
  setBusy(true);
  const success=p=>{setGps({latitude:p.coords.latitude,longitude:p.coords.longitude});setBusy(false);setMsg("Shop location captured successfully.");};
  const failure=e=>{
   if(e.code===3){
    navigator.geolocation.getCurrentPosition(success,err=>{
     setBusy(false);
     const message=err.code===1?"Location permission denied. Allow location access for this site in Chrome settings.":err.code===2?"Your device could not determine its location. Turn on GPS and try outdoors.":"Location request timed out. Turn on device location and try again.";
     setMsg(message);
    },{enableHighAccuracy:true,timeout:25000,maximumAge:60000});
    return;
   }
   setBusy(false);
   setMsg(e.code===1?"Location permission denied. Allow location access for this site in Chrome settings.":e.code===2?"Location unavailable. Turn on device location and try again.":"Unable to retrieve your location. Please try again.");
  };
  navigator.geolocation.getCurrentPosition(success,failure,{enableHighAccuracy:false,timeout:30000,maximumAge:60000});
 }
 async function submit(e){e.preventDefault();setMsg("");if(!account){setMsg("Please search for an account before continuing.");return}if(!gps){setMsg("Please capture the shop’s current location before continuing.");return}if(!qr.trim()){setMsg("Please scan or enter the preprinted QR code.");return}if(!account.exists&&password.length<6){setMsg("The new account password must contain at least 6 characters.");return}setBusy(true);try{const d=await invoke({action:"onboard",user_id:account.exists?account.user_id:undefined,shop_name:shop,mobile,email,address,latitude:gps.latitude,longitude:gps.longitude,qr_code:qr,password:account.exists?undefined:password});setMsg("Shop account linked successfully. QR URL: "+d.qr_url);setAccount({...account,exists:true,user_id:d.user_id});setPassword("");setQr("");}catch(e){setMsg(e.message)}finally{setBusy(false)}}
 useEffect(()=>{
  if(!camera)return;
  let stopped=false,scanning=false;
  const start=async()=>{
   try{
    if(!navigator.mediaDevices?.getUserMedia)throw new Error("Camera access is unavailable. Open this page in Chrome over HTTPS.");
    stream.current=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:1280}},audio:false});
    if(stopped)return;
    if(video.current){video.current.srcObject=stream.current;await video.current.play();}
    const scan=()=>{
     if(stopped||scanning||!video.current||!canvas.current||video.current.readyState<2)return;
     scanning=true;
     try{
      const v=video.current,cv=canvas.current,ctx=cv.getContext("2d",{willReadFrequently:true});
      cv.width=v.videoWidth;cv.height=v.videoHeight;
      if(cv.width&&cv.height){
       ctx.drawImage(v,0,0,cv.width,cv.height);
       const frame=ctx.getImageData(0,0,cv.width,cv.height);
       const result=jsQR(frame.data,frame.width,frame.height,{inversionAttempts:"attemptBoth"});
       const found=result?.data?.match(/PB-[A-Z0-9]{10}/i);
       if(found){setQr(found[0].toUpperCase());setMsg("QR code scanned successfully.");setCamera(false);}
      }
     }catch{}
     scanning=false;
    };
    scanTimer.current=setInterval(scan,250);
   }catch(e){
    setMsg(e.name==="NotAllowedError"?"Camera permission denied. Allow camera access for this site in Chrome settings.":e.name==="NotFoundError"?"No camera was found on this device.":"Unable to start the camera. Please check browser camera permissions.");
    setCamera(false);
   }
  };
  start();
  return()=>{stopped=true;clearInterval(scanTimer.current);stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;if(video.current)video.current.srcObject=null;};
 },[camera]);
 async function generate(){setMsg("");setAssignBusy(true);try{const d=await invoke({action:"generate_batch",count:Number(batchCount)});setGenerated(d.items||[]);setPrinted(false);setMsg((d.items||[]).length+" unique QR codes generated.");}catch(e){setMsg(e.message)}finally{setAssignBusy(false)}}
 async function assign(){setMsg("");setAssignBusy(true);try{const d=await invoke({action:"assign_batch",agent_id:agentId,codes:generated.map(x=>x.qr_code)});setMsg(d.assigned+" QR codes successfully assigned to the agent.");setGenerated([]);setPrinted(false);}catch(e){setMsg(e.message)}finally{setAssignBusy(false)}}
 async function printBatch(){if(!generated.length)return;const w=window.open("","_blank");if(!w){setMsg("The print window was blocked. Please allow pop-ups and try again.");return}w.document.write("<p style='font-family:Arial'>Preparing QR sheet…</p>");try{const items=await Promise.all(generated.map(async x=>({code:x.qr_code,url:"https://printbhejo.com/send/"+x.qr_code,img:await QRCode.toDataURL("https://printbhejo.com/send/"+x.qr_code,{width:260,margin:1,errorCorrectionLevel:"H"})})));w.document.open();w.document.write("<html><head><title>PrintBhejo QR Batch</title><style>body{font-family:Arial;margin:12mm}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.card{border:1px solid #bbb;border-radius:8px;padding:8px;text-align:center;break-inside:avoid}.card img{width:130px;height:130px}.card b{display:block;font-size:12px}small{font-size:9px;word-break:break-all}@media print{button{display:none}}</style></head><body><button onclick='window.print()'>Print QR Sheets</button><div class='grid'>"+items.map(x=>"<div class='card'><img src='"+x.img+"'><b>"+x.code+"</b><small>"+x.url+"</small></div>").join("")+"</div></body></html>");w.document.close();setPrinted(true);setMsg("QR sheet is ready. Please print it before assigning the batch.");}catch(e){w.close();setMsg("QR sheet could not be prepared: "+(e.message||"Unknown error"));}}
 const canAgent=profile?.role==="admin"||profile?.permissions?.agent_onboarding===true;
 return <section className="admin-card" style={{marginBottom:18}}>
  <div className="card-head"><div><h2><Store size={19} style={{verticalAlign:"middle",marginRight:7}}/> Agent Shop Onboarding</h2><small>Find or create shop accounts, capture shop location, and link preprinted QR codes.</small><small style={{display:"block",marginTop:4,color:"#64748b"}}>For new accounts, the agent enters the shop’s email address. Email ownership verification is not included in this process.</small></div></div>
  {isAdmin&&<div style={{padding:14,background:"#f8fafc",borderRadius:12,marginBottom:16}}>
   <b>Admin • Preprinted QR Batch</b><div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:10,alignItems:"center"}}><input aria-label="QR count" type="number" min="1" max="500" value={batchCount} onChange={e=>setBatchCount(e.target.value)} style={{maxWidth:100}}/><button type="button" onClick={generate} disabled={assignBusy}><QrCode size={16}/> Generate QR Batch</button></div>
   {generated.length>0&&<><p>{generated.length} QR codes ready. Print sheet first; assignment unlocks after the sheet is prepared.</p><div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="button" onClick={printBatch}><Printer size={16}/> Print QR Sheet</button><select value={agentId} onChange={e=>setAgentId(e.target.value)}><option value="">Select an agent</option>{staff.filter(s=>!s.disabled).map(s=><option key={s.id} value={s.id}>{s.full_name||s.email} ({s.email})</option>)}</select><button type="button" onClick={assign} disabled={assignBusy||!agentId||!printed}>Assign to Agent</button></div><div style={{maxHeight:130,overflow:"auto",fontSize:12,marginTop:8}}>{generated.map(x=><div key={x.qr_code}>{x.qr_code}</div>)}</div></>}
  </div>}
  {canAgent&&<form onSubmit={submit} style={{display:"grid",gap:10}}>
   <b>1. Find an existing account</b><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:8}}><input type="email" placeholder="Email Address" value={email} onChange={e=>{setEmail(e.target.value);setAccount(null)}}/><input placeholder="Mobile Number" value={mobile} onChange={e=>{setMobile(e.target.value);setAccount(null)}}/><button type="button" onClick={lookup} disabled={busy}><Search size={16}/> Search Account</button></div>
   {account?.exists&&<p style={{color:"#15803d",margin:0}}><CheckCircle2 size={15} style={{verticalAlign:"middle"}}/> Existing account: {account.email} • {account.full_name}</p>}
   <b>2. Shop information</b><input required placeholder="Shop Name" value={shop} onChange={e=>setShop(e.target.value)}/><input required placeholder="Mobile Number" value={mobile} onChange={e=>setMobile(e.target.value)}/><input required type="email" placeholder="Email Address (Login ID)" value={email} onChange={e=>setEmail(e.target.value)} disabled={!!account?.exists}/><input required placeholder="Business Address" value={address} onChange={e=>setAddress(e.target.value)}/>
   {account&&!account.exists&&<label>New account password<input required minLength="6" type="password" placeholder="Create a password (minimum 6 characters)" value={password} onChange={e=>setPassword(e.target.value)}/></label>}
   <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}><button type="button" onClick={locate} disabled={busy}><MapPin size={16}/> Capture Shop Location</button>{gps&&<small style={{color:"#15803d"}}>GPS: {gps.latitude.toFixed(5)}, {gps.longitude.toFixed(5)}</small>}</div>
   <b>3. Link a preprinted QR code</b><div style={{display:"flex",gap:8,flexWrap:"wrap"}}><input placeholder="PB-XXXXXXXXXX" value={qr} onChange={e=>setQr(e.target.value.toUpperCase())} style={{flex:1,minWidth:180}}/><button type="button" onClick={()=>setCamera(true)}><Camera size={16}/> Scan QR</button></div>
   <button className="admin-primary" type="submit" disabled={busy||!account}>{busy?"Please wait…":"Save Shop & Link QR Code"}</button>
  </form>}
  {!canAgent&&<p>You do not have permission to access shop onboarding.</p>}
  {msg&&<p style={{margin:"10px 0 0",color:/successfully|saved|scanned|generated|assign ho gaye/i.test(msg)?"#15803d":"#b45309",wordBreak:"break-word"}}>{msg}</p>}
  {camera&&<div style={{position:"fixed",inset:0,zIndex:10000,background:"rgba(0,0,0,.85)",display:"grid",placeItems:"center",padding:18}}><div style={{background:"#fff",padding:14,borderRadius:14,width:"min(100%,480px)"}}><h3>Scan Preprinted QR Code</h3><video ref={video} playsInline muted style={{width:"100%",maxHeight:320,background:"#111",borderRadius:10,objectFit:"cover"}}/><canvas ref={canvas} style={{display:"none"}}/><p style={{fontSize:13,color:"#64748b"}}>Hold the QR code steady inside the camera view.</p><button type="button" onClick={()=>setCamera(false)}>Close Scanner</button></div></div>}
 </section>
}
