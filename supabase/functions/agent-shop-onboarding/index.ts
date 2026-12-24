import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const headers = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply = (body: unknown, status=200) => new Response(JSON.stringify(body), {status,headers});
const clean = (v: unknown, n=200) => String(v ?? "").trim().slice(0,n);
const code = () => "PB-" + Array.from(crypto.getRandomValues(new Uint8Array(10)), b => "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[b%36]).join("");
const permanentPin = () => "ABCDEFGHJKLMNPQRSTUVWXYZ"[crypto.getRandomValues(new Uint32Array(1))[0] % 24] + Array.from(crypto.getRandomValues(new Uint32Array(3)), n => String(n % 10)).join("");
const normalizeMobile = (v: unknown) => {
  const digits = String(v ?? "").replace(/\\D/g, "");
  return digits.length > 10 && digits.startsWith("91") ? digits.slice(-10) : digits;
};
async function ensurePermanentPin(admin: any, userId: string) {
  for(let attempt=0;attempt<12;attempt++){
    const {data,error}=await admin.from("profiles").select("permanent_pin").eq("id",userId).maybeSingle();
    if(error) throw error;
    if(data?.permanent_pin && /^[A-Z][0-9]{3}$/.test(data.permanent_pin)) return data.permanent_pin;
    const pin=permanentPin();
    const {data:updated,error:updateError}=await admin.from("profiles").update({permanent_pin:pin}).eq("id",userId).select("permanent_pin").maybeSingle();
    if(!updateError && updated?.permanent_pin) return updated.permanent_pin;
    if(updateError?.code!=="23505") throw updateError||new Error("Could not save permanent PIN");
  }
  throw new Error("Could not generate unique permanent PIN");
}
async function findAuthUser(admin: any, email: string, mobile: string) {
  let emailUser:any=null, mobileUser:any=null;
  for (let page=1; page<=100; page++) {
    const {data,error}=await admin.auth.admin.listUsers({page,perPage:1000});
    if(error) throw error;
    const users=data?.users||[];
    if(email&&!emailUser) emailUser=users.find((u:any)=>(u.email||"").toLowerCase()===email)||null;
    if(mobile&&!mobileUser) mobileUser=users.find((u:any)=>normalizeMobile(u.phone)===mobile||normalizeMobile(u.user_metadata?.mobile)===mobile)||null;
    if(users.length<1000) break;
    if(emailUser&&mobileUser) break;
  }
  if(emailUser&&mobileUser&&emailUser.id!==mobileUser.id) throw new Error("Entered email and mobile number belong to different accounts.");
  return emailUser||mobileUser;
}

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
      const {data,error}=await admin.rpc("assign_shop_qr_batch",{p_agent_id:agentId,p_admin_id:user.id,p_codes:codes});
      if(error) return reply({error:error.message},409);
      return reply({assigned:Number(data)||0});
    }
    if(!permitted) return reply({error:"Permission required: agent_onboarding"},403);
    if(body.action==="lookup"){
      const email=clean(body.email,254).toLowerCase(), mobile=normalizeMobile(body.mobile);
      if(!email&&!mobile) return reply({error:"Email ID or mobile number required"},400);
      let authUser:any=null;
      try { authUser=await findAuthUser(admin,email,mobile); }
      catch(e) { return reply({error:e instanceof Error?e.message:"Account search failed"},409); }
      if(mobile){
        const {data:shopMatch,error:shopLookupError}=await admin.from("shop_profiles").select("user_id").eq("mobile",mobile).maybeSingle();
        if(shopLookupError) return reply({error:shopLookupError.message},400);
        if(shopMatch){
          const {data:shopAuth}=await admin.auth.admin.getUserById(shopMatch.user_id);
          const shopUser=shopAuth?.user||null;
          if(authUser&&shopUser&&authUser.id!==shopUser.id) return reply({error:"Entered email and mobile number belong to different accounts."},409);
          if(!authUser) authUser=shopUser;
        }
      }
      if(!authUser) return reply({exists:false});
      const {data:profile,error:profileError}=await admin.from("profiles").select("id,full_name,role,disabled").eq("id",authUser.id).maybeSingle();
      if(profileError) return reply({error:profileError.message},400);
      if(!profile||profile.role!=="user") return reply({exists:false});
      if(profile.disabled) return reply({error:"This account is disabled and cannot be linked."},409);
      const {data:shop,error:shopError}=await admin.from("shop_profiles").select("user_id,shop_name,mobile,address,latitude,longitude").eq("user_id",authUser.id).maybeSingle();
      if(shopError) return reply({error:shopError.message},400);
      if(email && (authUser.email||"").toLowerCase()!==email) return reply({error:"Mobile belongs to a different account than the entered email."},409);
      if(mobile && shop?.mobile && normalizeMobile(shop.mobile)!==mobile) return reply({error:"Email belongs to an account with a different registered shop mobile."},409);
      await audit("lookup",authUser.id,null,{by:email&&mobile?"email_and_mobile":email?"email":"mobile"});
      return reply({exists:true,user_id:authUser.id,full_name:profile.full_name||"",email:authUser.email||"",mobile:shop?.mobile||authUser.phone||authUser.user_metadata?.mobile||"",shop_name:shop?.shop_name||profile.full_name||"",address:shop?.address||"",latitude:shop?.latitude??null,longitude:shop?.longitude??null,disabled:false});
    }
    if(body.action==="onboard"){
      const shopName=clean(body.shop_name,120), mobile=normalizeMobile(body.mobile), email=clean(body.email,254).toLowerCase(), address=clean(body.address,500), qr=clean(body.qr_code,32).toUpperCase();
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
      const {data:mobileOwner,error:mobileError}=await admin.from("shop_profiles").select("user_id,mobile").eq("mobile",mobile).neq("user_id",targetId).maybeSingle();
      if(mobileError||mobileOwner){if(created) await admin.auth.admin.deleteUser(targetId);return reply({error:mobileError?.message||"This mobile number is already linked to another account."},409);}
      try { await ensurePermanentPin(admin,targetId); }
      catch(e) { if(created) await admin.auth.admin.deleteUser(targetId); return reply({error:e instanceof Error?e.message:"Account permanent PIN is not ready"},409); }
      const {data:claimedId,error:claimError}=await admin.rpc("claim_shop_qr",{p_agent_id:user.id,p_target_user_id:targetId,p_qr_code:qr,p_shop_name:shopName,p_mobile:mobile,p_address:address,p_latitude:lat,p_longitude:lng,p_created_account:created});
      if(claimError||!claimedId){if(created) await admin.auth.admin.deleteUser(targetId);return reply({error:claimError?.message||"QR claim failed. Check assignment and retry."},409);}
      return reply({ok:true,user_id:targetId,created_account:created,qr_url:"https://printbhejo.com/send/"+qr});
    }
    return reply({error:"Unknown action"},400);
  } catch(e) { return reply({error:e instanceof Error?e.message:"Internal server error"},500); }
});