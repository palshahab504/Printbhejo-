import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const headers = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply = (body: unknown, status=200) => new Response(JSON.stringify(body), {status,headers});
const clean = (v: unknown, n=200) => String(v ?? "").trim().slice(0,n);
const code = () => "PB-" + Array.from(crypto.getRandomValues(new Uint8Array(10)), b => "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[b%36]).join("");
const permanentPin = () => "ABCDEFGHJKLMNPQRSTUVWXYZ"[crypto.getRandomValues(new Uint32Array(1))[0] % 24] + Array.from(crypto.getRandomValues(new Uint32Array(3)), n => String(n % 10)).join("");

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok",{headers});
  if (req.method !== "POST") return reply({error:"POST required"},405);
  try {
    const url=Deno.env.get("SUPABASE_URL")!, anon=Deno.env.get("SUPABASE_ANON_KEY")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const auth=req.headers.get("Authorization")||"";
    const caller=createClient(url,anon,{global:{headers:{Authorization:auth}}});
    const {data:{user},error:authError}=await caller.auth.getUser();
    if(authError||!user) return reply({error:"Unauthorized"},401);
    const admin=createClient(url,service);
    const {data:actor}=await admin.from("profiles").select("role,disabled,permissions").eq("id",user.id).maybeSingle();
    if(!actor||actor.disabled||!["admin","staff"].includes(actor.role)) return reply({error:"Staff access required"},403);
    const isAdmin=actor.role==="admin", permitted=isAdmin||actor.permissions?.agent_onboarding===true;
    const body=await req.json();
    const audit=async(action:string,target:string|null,qr:string|null,details:Record<string,unknown>={})=>{
      await admin.from("agent_onboarding_audit").insert({agent_id:user.id,target_user_id:target,qr_code:qr,action,details});
    };
    if(body.action==="generate_batch"){
      if(!isAdmin) return reply({error:"Admin access required"},403);
      const count=Math.max(1,Math.min(500,Number(body.count)||0));
      const rows=Array.from({length:count},()=>({qr_code:code(),status:"available",assigned_by:user.id}));
      const {data,error}=await admin.from("shop_qr_inventory").insert(rows).select("qr_code,status");
      if(error) return reply({error:error.message},400);
      await audit("generate_batch",null,null,{count:data?.length||0});
      return reply({items:data||[]});
    }
    if(body.action==="assign_batch"){
      if(!isAdmin) return reply({error:"Admin access required"},403);
      const agentId=clean(body.agent_id,80), codes=Array.isArray(body.codes)?body.codes.map((x:unknown)=>clean(x,32)):[];
      if(!agentId||!codes.length||codes.length>500) return reply({error:"Agent and QR codes are required"},400);
      const {data:agent}=await admin.from("profiles").select("role,disabled").eq("id",agentId).maybeSingle();
      if(agent?.role!=="staff"||agent.disabled) return reply({error:"Select an active staff account"},400);
      if(new Set(codes).size!==codes.length) return reply({error:"Duplicate QR codes in batch."},400);
      const {data:available,error:checkError}=await admin.from("shop_qr_inventory").select("qr_code").in("qr_code",codes).eq("status","available");
      if(checkError) return reply({error:checkError.message},400);
      if((available||[]).length!==codes.length) return reply({error:"Some QR codes are unavailable. Nothing was assigned."},409);
      const {data,error}=await admin.from("shop_qr_inventory").update({status:"assigned",assigned_agent_id:agentId,assigned_by:user.id,assigned_at:new Date().toISOString()}).in("qr_code",codes).eq("status","available").select("qr_code");
      if(error) return reply({error:error.message},400);
      if((data||[]).length!==codes.length) return reply({error:"Concurrent assignment conflict. Please refresh and retry."},409);
      await audit("assign_batch",agentId,null,{count:codes.length});
      return reply({assigned:data?.length||0});
    }
    if(!permitted) return reply({error:"Permission required: agent_onboarding"},403);
    if(body.action==="lookup"){
      const email=clean(body.email,254).toLowerCase(), mobile=clean(body.mobile,24).replace(/[^0-9+]/g,"");
      if(!email&&!mobile) return reply({error:"Email ID or mobile number required"},400);
      let matched:any=null, authUser:any=null;
      if(email){
        const {data,error}=await admin.auth.admin.listUsers({page:1,perPage:1000});
        if(error) return reply({error:error.message},400);
        authUser=(data.users||[]).find(u=>(u.email||"").toLowerCase()===email)||null;
      }
      if(!authUser&&mobile){
        const {data,error}=await admin.from("shop_profiles").select("user_id,shop_name,mobile,address,latitude,longitude").eq("mobile",mobile).maybeSingle();
        if(error) return reply({error:error.message},400);
        if(data){matched=data; const {data:u}=await admin.auth.admin.getUserById(data.user_id); authUser=u?.user||null;}
        if(!authUser){
          const {data,error:le}=await admin.auth.admin.listUsers({page:1,perPage:1000});
          if(le) return reply({error:le.message},400);
          authUser=(data.users||[]).find(u=>u.phone===mobile||u.user_metadata?.mobile===mobile)||null;
        }
      }
      if(!authUser) return reply({exists:false});
      const {data:profile}=await admin.from("profiles").select("id,full_name,role,disabled").eq("id",authUser.id).maybeSingle();
      if(!profile||profile.role!=="user") return reply({exists:false});
      if(!matched){const {data}=await admin.from("shop_profiles").select("user_id,shop_name,mobile,address,latitude,longitude").eq("user_id",authUser.id).maybeSingle();matched=data;}
      await audit("lookup",authUser.id,null,{by:email?"email":"mobile"});
      return reply({exists:true,user_id:authUser.id,full_name:profile.full_name||"",email:authUser.email||"",mobile:matched?.mobile||authUser.phone||authUser.user_metadata?.mobile||"",shop_name:matched?.shop_name||profile.full_name||"",address:matched?.address||"",latitude:matched?.latitude??null,longitude:matched?.longitude??null,disabled:!!profile.disabled});
    }
    if(body.action==="onboard"){
      const shopName=clean(body.shop_name,120), mobile=clean(body.mobile,24).replace(/[^0-9+]/g,""), email=clean(body.email,254).toLowerCase(), address=clean(body.address,500), qr=clean(body.qr_code,32).toUpperCase();
      const lat=Number(body.latitude), lng=Number(body.longitude), existingId=clean(body.user_id,80);
      if(!shopName||!mobile||!email||!address||!qr||!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180) return reply({error:"Shop, mobile, email, address, GPS and QR are required"},400);
      let targetId=existingId, created=false;
      if(targetId){
        const {data:u,error}=await admin.auth.admin.getUserById(targetId);
        if(error||!u?.user||u.user.email?.toLowerCase()!==email) return reply({error:"Selected account does not match this email"},400);
        const {data:p}=await admin.from("profiles").select("role,disabled").eq("id",targetId).maybeSingle();
        if(p?.role!=="user"||p.disabled) return reply({error:"Only active user accounts can be linked"},400);
      } else {
        const password=String(body.password||"");
        if(password.length<6) return reply({error:"New account password must be at least 6 characters"},400);
        const {data:u,error}=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{full_name:shopName,mobile}});
        if(error||!u.user) return reply({error:error?.message||"Account creation failed"},400);
        targetId=u.user.id; created=true;
        // Auth users do not have a profiles insert trigger in this project.
        let profileCreated=false;
        for(let attempt=0;attempt<8&&!profileCreated;attempt++){
          const {error:profileError}=await admin.from("profiles").insert({id:targetId,full_name:shopName,role:"user",disabled:false,permanent_pin:permanentPin()});
          if(!profileError) profileCreated=true;
          else if(profileError.code!=="23505"){await admin.auth.admin.deleteUser(targetId);return reply({error:"Could not initialize new account profile: "+profileError.message},400);}
        }
        if(!profileCreated){await admin.auth.admin.deleteUser(targetId);return reply({error:"Could not generate a unique permanent PIN. Please retry."},409);}
      }
      const {data:mobileOwner,error:mobileError}=await admin.from("shop_profiles").select("user_id").eq("mobile",mobile).neq("user_id",targetId).maybeSingle();
      if(mobileError||mobileOwner){if(created) await admin.auth.admin.deleteUser(targetId);return reply({error:mobileError?.message||"This mobile number is already linked to another account."},409);}
      const {data:qrRow,error:qrError}=await admin.from("shop_qr_inventory").select("id,status,assigned_agent_id").eq("qr_code",qr).maybeSingle();
      if(qrError||!qrRow) {if(created) await admin.auth.admin.deleteUser(targetId);return reply({error:"Preprinted QR not found"},404);}
      if(qrRow.status!=="assigned"||qrRow.assigned_agent_id!==user.id){if(created) await admin.auth.admin.deleteUser(targetId);return reply({error:"This QR is not assigned to your agent account"},403);}
      const {data:pinRow,error:pinError}=await admin.from("profiles").select("permanent_pin").eq("id",targetId).maybeSingle();
      if(pinError||!pinRow?.permanent_pin){if(created) await admin.auth.admin.deleteUser(targetId);return reply({error:"Account permanent PIN is not ready"},409);}
      const {data:claimed,error:claimError}=await admin.from("shop_qr_inventory").update({status:"claimed",claimed_by:targetId,claimed_at:new Date().toISOString()}).eq("id",qrRow.id).eq("status","assigned").eq("assigned_agent_id",user.id).select("id").maybeSingle();
      if(claimError||!claimed){if(created) await admin.auth.admin.deleteUser(targetId);return reply({error:claimError?.message||"QR was claimed by another request. Please retry with another QR."},409);}
      const {error:shopError}=await admin.from("shop_profiles").upsert({user_id:targetId,shop_name:shopName,mobile,address,latitude:lat,longitude:lng,location_updated_at:new Date().toISOString(),updated_at:new Date().toISOString()},{onConflict:"user_id"});
      if(shopError){await admin.from("shop_qr_inventory").update({status:"assigned",claimed_by:null,claimed_at:null}).eq("id",qrRow.id);if(created) await admin.auth.admin.deleteUser(targetId);return reply({error:shopError.message},400);}
      await audit("claim_qr",targetId,qr,{created_account:created,latitude:lat,longitude:lng});
      return reply({ok:true,user_id:targetId,created_account:created,qr_url:"https://printbhejo.com/send/"+qr});
    }
    return reply({error:"Unknown action"},400);
  } catch(e) { return reply({error:e instanceof Error?e.message:"Internal server error"},500); }
});