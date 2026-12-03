// Commercial subscription entitlement contract. Provider-independent; no real charges.
// Only the server reconciliation worker may write authoritative subscription snapshots.
import {isPaidPlan,isEnabledPaidPlan} from './pro-plans.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const states=new Set(['pending','active','past_due','cancelled','expired','refunded','disputed']);
const fields=['subject','plan','currency','status','paidThrough','cancelAtPeriodEnd','revision','checkedAt'];
const own=(o,k)=>Object.hasOwn(o,k);
const timestamp=x=>Number.isSafeInteger(x)&&x>0;
export function validSubscription(s){
 return !!s&&typeof s==='object'&&!Array.isArray(s)&&Object.keys(s).length===fields.length&&fields.every(k=>own(s,k))&&
 UUID.test(s.subject??'')&&isPaidPlan(s.plan)&&s.currency==='AUD'&&states.has(s.status)&&
 (s.paidThrough===null||timestamp(s.paidThrough))&&typeof s.cancelAtPeriodEnd==='boolean'&&
 Number.isSafeInteger(s.revision)&&s.revision>=1&&timestamp(s.checkedAt);
}
// Seconds since Unix epoch. Stale provider state fails closed, not indefinitely active.
export function subscriptionAccess(s,{now=Math.floor(Date.now()/1000),maxAge=900,plusEnabled=false}={}){
 if(!validSubscription(s)||!timestamp(now)||!Number.isSafeInteger(maxAge)||maxAge<1||maxAge>3600)return false;
 return isEnabledPaidPlan(s.plan,plusEnabled)&&s.status==='active'&&s.paidThrough!==null&&s.paidThrough>now&&s.checkedAt<=now&&now-s.checkedAt<=maxAge;
}
// A revision is assigned by a serialized, trusted reconciliation transaction after
// fetching CURRENT provider state. Never use a client value or webhook arrival order.
export function reconcileSubscription(previous,next){
 if(!validSubscription(next))throw Error('Invalid subscription snapshot');
 if(previous!==null){
  if(!validSubscription(previous)||previous.subject!==next.subject)throw Error('Subscription owner mismatch');
  if(next.revision<previous.revision)return {changed:false,snapshot:{...previous}};
  if(next.revision===previous.revision){
   if(fields.some(k=>previous[k]!==next[k]))throw Error('Conflicting subscription revision');
   return {changed:false,snapshot:{...previous}};
  }
  if(next.checkedAt<previous.checkedAt)throw Error('Stale reconciliation time');
 }
 return {changed:true,snapshot:{...next}};
}
export function createProEntitlement({store,now=()=>Math.floor(Date.now()/1000),maxAge=900,plusEnabled=false}={}){
 if(typeof store?.findOwn!=='function'||typeof now!=='function'||!Number.isSafeInteger(maxAge)||maxAge<1||maxAge>3600)throw Error('Missing entitlement dependencies');
 return async subject=>{
  if(typeof subject!=='string'||!UUID.test(subject))return false;
  try{const s=await store.findOwn(subject);return s?.subject===subject&&subscriptionAccess(s,{now:now(),maxAge,plusEnabled});}catch{return false;}
 };
}
const json=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
// Read-only customer billing summary; checkout/portal/webhooks are separate later steps.
export function createSubscriptionStatusHandler({origin,authenticate,store,now=()=>Math.floor(Date.now()/1000),maxAge=900,plusEnabled=false}={}){
 if(new URL(origin).origin!==origin||!origin.startsWith('https://')||typeof authenticate!=='function'||typeof store?.findOwn!=='function'||typeof now!=='function'||!Number.isSafeInteger(maxAge)||maxAge<1||maxAge>3600)throw Error('Invalid billing configuration');
 return async request=>{
  try{
   const u=new URL(request.url);
   if(u.origin!==origin||u.pathname!=='/api/pro/subscription')return json(404,{error:'not_found'});
   if(request.method!=='GET')return json(405,{error:'method_not_allowed'});
   if(u.search)return json(400,{error:'invalid_query'});
   const id=await authenticate(request.headers);
   if(!id?.ok||typeof id.subject!=='string'||!UUID.test(id.subject))return json(id?.status===503?503:401,{error:'unauthorised'});
   const s=await store.findOwn(id.subject);
   if(s===null)return json(200,{plan:'free',status:'none',active:false,paidThrough:null,cancelAtPeriodEnd:false});
   if(!validSubscription(s)||s.subject!==id.subject)return json(503,{error:'billing_unavailable'});
   return json(200,{plan:s.plan,status:s.status,active:subscriptionAccess(s,{now:now(),maxAge,plusEnabled}),paidThrough:s.paidThrough,cancelAtPeriodEnd:s.cancelAtPeriodEnd});
  }catch{return json(503,{error:'billing_unavailable'});}
 };
}
