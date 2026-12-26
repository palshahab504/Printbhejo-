import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
const clean=(v:unknown,n=160)=>String(v??"").trim().slice(0,n);
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers});
 if(req.method!=="POST")return reply({error:"POST required"},405);
 try{
  const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth=req.headers.get("Authorization")||"";
  const caller=createClient(url,anon,{global:{headers:{Authorization:auth}}});
  const {data:{user},error:authError}=await caller.auth.getUser();
  if(authError||!user)return reply({error:"Unauthorized"},401);
  const db=createClient(url,service);
  const {data:actor,error:actorError}=await db.from("profiles").select("role,disabled").eq("id",user.id).maybeSingle();
  if(actorError||!actor||actor.disabled||!["admin","fleet_manager"].includes(actor.role))return reply({error:"Fleet access required"},403);
  const isAdmin=actor.role==="admin",body=await req.json(),action=clean(body.action,40);
  if(action==="create_manager"){
   if(!isAdmin)return reply({error:"Admin access required"},403);
   const email=clean(body.email,254).toLowerCase(),name=clean(body.full_name,120),password=String(body.password||"");
   if(!email.includes("@")||password.length<8||!name)return reply({error:"Name, valid email and password (8+ characters) required"},400);
   const {data,error}=await db.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{full_name:name}});
   if(error||!data.user)return reply({error:error?.message||"Could not create manager"},400);
   const {error:upsertError}=await db.from("profiles").upsert({id:data.user.id,full_name:name,role:"fleet_manager",disabled:false,permissions:{}},{onConflict:"id"});
   if(upsertError){await db.auth.admin.deleteUser(data.user.id);return reply({error:upsertError.message},400);}
   await db.from("agent_onboarding_audit").insert({agent_id:user.id,target_user_id:data.user.id,action:"create_fleet_manager",details:{email}});
   return reply({ok:true});
  }
  if(action==="assign_qr"){\n   const qrCode=clean(body.qr_code,80),agentId=clean(body.agent_id,80);\n   if(!qrCode||!agentId)return reply({error:"QR code and Agent are required"},400);\n   const {data:target,error:targetError}=await db.from("profiles").select("role,disabled,permissions").eq("id",agentId).maybeSingle();\n   if(targetError||!target||target.role!=="staff"||target.disabled||target.permissions?.agent_onboarding!==true)return reply({error:"Select an active onboarding Agent"},400);\n   if(!isAdmin){const {data:assignment,error:assignmentError}=await db.from("fleet_manager_agent_assignments").select("agent_id").eq("manager_id",user.id).eq("agent_id",agentId).maybeSingle();if(assignmentError||!assignment)return reply({error:"You can assign QR codes only to Agents in your fleet"},403);}\n   const {data:updated,error:updateError}=await db.from("shop_qr_inventory").update({status:"assigned",assigned_agent_id:agentId,assigned_at:new Date().toISOString()}).eq("qr_code",qrCode).eq("status","available").select("id,qr_code,status,assigned_agent_id").maybeSingle();\n   if(updateError)return reply({error:updateError.message},400);\n   if(!updated)return reply({error:"QR code is not available or has already been assigned"},409);\n   await db.from("agent_onboarding_audit").insert({agent_id:user.id,target_user_id:agentId,action:"assign_shop_qr",details:{qr_code:qrCode}});\n   return reply({ok:true,item:updated});\n  }\n  if(action==="list_qr_inventory"){
   let query=db.from("shop_qr_inventory").select("id,qr_code,status,assigned_agent_id,assigned_at,claimed_by,claimed_at,created_at").order("created_at",{ascending:false}).limit(1000);
   if(!isAdmin){
    const {data:team,error:teamError}=await db.from("fleet_manager_agent_assignments").select("agent_id").eq("manager_id",user.id);
    if(teamError)return reply({error:teamError.message},400);
    const teamIds=(team||[]).map((x:any)=>x.agent_id);
    if(teamIds.length)query=query.or("status.eq.available,assigned_agent_id.in.("+teamIds.join(",")+")");
    else query=query.eq("status","available");
   }
   const {data,error}=await query;
   if(error)return reply({error:error.message},400);
   return reply({items:data||[]});
  }
  if(action==="list"){
   let assignments:any[]=[];
   if(isAdmin){
    const {data,error}=await db.from("fleet_manager_agent_assignments").select("agent_id,manager_id,area_name,created_at").order("created_at",{ascending:false});
    if(error)return reply({error:error.message},400);assignments=data||[];
   }else{
    const {data,error}=await db.from("fleet_manager_agent_assignments").select("agent_id,manager_id,area_name,created_at").eq("manager_id",user.id);
    if(error)return reply({error:error.message},400);assignments=data||[];
   }
   const ids=[...new Set(assignments.map(x=>x.agent_id))];
   const managerIds=isAdmin?[...new Set(assignments.map(x=>x.manager_id))]:[];
   const profileIds=[...new Set([...ids,...managerIds])];
   const [profilesRes,qrRes,ordersRes,managersRes,agentsRes,unassignedRes]=await Promise.all([
    profileIds.length?db.from("profiles").select("id,full_name,disabled,role").in("id",profileIds):Promise.resolve({data:[],error:null}),
    ids.length?db.from("shop_qr_inventory").select("assigned_agent_id,claimed_by,status").in("assigned_agent_id",ids):Promise.resolve({data:[],error:null}),
    ids.length?db.from("store_orders").select("id,order_number,customer_name,phone,address,city,state,pincode,status,subtotal,created_at,expected_delivery_date,delivered_at,assigned_agent_id").in("assigned_agent_id",ids).order("created_at",{ascending:false}).limit(150):Promise.resolve({data:[],error:null}),
    isAdmin?db.from("profiles").select("id,full_name,disabled").eq("role","fleet_manager").order("created_at",{ascending:false}):Promise.resolve({data:[],error:null}),
    isAdmin?db.from("profiles").select("id,full_name,disabled,permissions").eq("role","staff").eq("disabled",false).order("created_at",{ascending:false}):Promise.resolve({data:[],error:null}),
    isAdmin?db.from("store_orders").select("id,order_number,customer_name,phone,address,city,state,pincode,status,subtotal,created_at,expected_delivery_date").is("assigned_agent_id",null).not("status","in","(delivered,cancelled)").order("created_at",{ascending:false}).limit(100):Promise.resolve({data:[],error:null})
   ]);
   for(const r of [profilesRes,qrRes,ordersRes,managersRes,agentsRes,unassignedRes])if(r.error)return reply({error:r.error.message},400);
   const claimedOwnerIds=[...new Set((qrRes.data||[]).filter((q:any)=>q.status==="claimed"&&q.claimed_by).map((q:any)=>q.claimed_by))];
   const shopsRes=claimedOwnerIds.length?await db.from("shop_profiles").select("user_id,shop_name,mobile,address,latitude,longitude,location_updated_at").in("user_id",claimedOwnerIds):{data:[],error:null};
   if(shopsRes.error)return reply({error:shopsRes.error.message},400);
   const p=new Map((profilesRes.data||[]).map((x:any)=>[x.id,x])),s=new Map((shopsRes.data||[]).map((x:any)=>[x.user_id,x]));
   const agents=assignments.map(a=>{const claimed=(qrRes.data||[]).find((q:any)=>q.assigned_agent_id===a.agent_id&&q.status==="claimed");return { ...a,profile:p.get(a.agent_id)||null,shop:claimed?s.get(claimed.claimed_by)||null:null,qr:(qrRes.data||[]).filter((q:any)=>q.assigned_agent_id===a.agent_id).reduce((o:any,q:any)=>(o[q.status]=(o[q.status]||0)+1,o),{}) }});
   const orders=ordersRes.data||[];
   return reply({agents,orders,unassignedOrders:unassignedRes.data||[],managers:managersRes.data||[],availableAgents:(agentsRes.data||[]).filter((a:any)=>a.permissions?.agent_onboarding===true),metrics:{agents:agents.length,shops:agents.filter((a:any)=>!!a.shop).length,pending:orders.filter((o:any)=>!["delivered","cancelled"].includes(String(o.status).toLowerCase())).length,deliveredToday:orders.filter((o:any)=>String(o.status).toLowerCase()==="delivered"&&o.delivered_at&&new Date(o.delivered_at).toDateString()===new Date().toDateString()).length}});
  }
  if(action==="assign_agent"){
   if(!isAdmin)return reply({error:"Admin access required"},403);
   const managerId=clean(body.manager_id,80),agentId=clean(body.agent_id,80),area=clean(body.area_name,120);
   if(!managerId||!agentId||!area)return reply({error:"Manager, agent and area are required"},400);
   const [m,a]=await Promise.all([db.from("profiles").select("role,disabled").eq("id",managerId).maybeSingle(),db.from("profiles").select("role,disabled,permissions").eq("id",agentId).maybeSingle()]);
   if(m.data?.role!=="fleet_manager"||m.data.disabled||a.data?.role!=="staff"||a.data.disabled||a.data.permissions?.agent_onboarding!==true)return reply({error:"Select an active Fleet Manager and active onboarding agent"},400);
   const {error}=await db.from("fleet_manager_agent_assignments").upsert({manager_id:managerId,agent_id:agentId,area_name:area,assigned_by:user.id,updated_at:new Date().toISOString()},{onConflict:"agent_id"});
   if(error)return reply({error:error.message},400);
   await db.from("agent_onboarding_audit").insert({agent_id:user.id,target_user_id:agentId,action:"assign_fleet_agent",details:{manager_id:managerId,area_name:area}});
   return reply({ok:true});
  }
  if(action==="assign_order"){
   const orderId=clean(body.order_id,80),agentId=clean(body.agent_id,80);
   if(!orderId||!agentId)return reply({error:"Order and agent are required"},400);
   const {data:assignment,error:assignmentError}=await db.from("fleet_manager_agent_assignments").select("manager_id").eq("agent_id",agentId).maybeSingle();
   if(assignmentError||!assignment)return reply({error:"Agent has no active Fleet Manager assignment"},400);
   if(!isAdmin&&assignment.manager_id!==user.id)return reply({error:"This agent is outside your assigned area"},403);
   const {data:order,error:orderError}=await db.from("store_orders").select("id,status").eq("id",orderId).maybeSingle();
   if(orderError||!order)return reply({error:"Order not found"},404);
   if(String(order.status).toLowerCase()==="delivered"||String(order.status).toLowerCase()==="cancelled")return reply({error:"Completed or cancelled orders cannot be reassigned"},409);
   const {error:updateError}=await db.from("store_orders").update({assigned_agent_id:agentId,assigned_by:user.id,assigned_at:new Date().toISOString()}).eq("id",orderId);
   if(updateError)return reply({error:updateError.message},400);
   await db.from("agent_onboarding_audit").insert({agent_id:user.id,target_user_id:agentId,action:"assign_delivery_order",details:{order_id:orderId,manager_id:assignment.manager_id}});
   return reply({ok:true});
  }
  if(action==="remove_agent"){
   if(!isAdmin)return reply({error:"Admin access required"},403);
   const agentId=clean(body.agent_id,80);
   const {error}=await db.from("fleet_manager_agent_assignments").delete().eq("agent_id",agentId);
   if(error)return reply({error:error.message},400);
   await db.from("agent_onboarding_audit").insert({agent_id:user.id,target_user_id:agentId,action:"remove_fleet_agent"});
   return reply({ok:true});
  }
  return reply({error:"Unknown action"},400);
 }catch(e){return reply({error:e instanceof Error?e.message:"Internal server error"},500);}
});