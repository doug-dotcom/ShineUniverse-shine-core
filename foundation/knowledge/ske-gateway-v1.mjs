import {createHash,randomUUID,sign,verify} from 'node:crypto';
import {createFoundationGateway} from '../gateway/gateway-core-v1.mjs';
// Offline integration candidate. No route registration, live credential creation or network client.
const int=x=>Number.isSafeInteger(x)&&x>=0;
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.split(',').sort().join(',');
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const canon=x=>typeof x==='string'&&/^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$/.test(x);
const apps=Object.freeze({doom:'shine.doom','shine-ai':'shine.ai'});
const ops=Object.freeze({get:'knowledge.get.v1',search:'knowledge.search.v1',traverse:'knowledge.traverse.v1',revocations:'knowledge.revocations.v1',ack:'knowledge.ack.v1'});
const context={locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'};
const no=()=>({state:'unavailable',synthetic:true,publishable:false});
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
const digest=x=>createHash('sha256').update(canonical(x),'utf8').digest('hex');
const bytes=x=>Buffer.from(canonical(x),'utf8');
function validatePayload(op,p,g){
 if(op==='revocations')return exact(p,'after,limit,nonce')&&int(p.after)&&int(p.limit)&&p.limit>=1&&p.limit<=20&&hex(p.nonce);
 if(op==='ack')return exact(p,'sequence,nonce')&&int(p.sequence)&&hex(p.nonce);
 const common='scope,synthetic,modelBudget,embeddingBudget,context,maxContextBytes,policyGeneration';
 const ext={get:',canonicalKey,revisionId,contentHash',search:',domain,includeChildren,limit,cursor',traverse:',canonicalKey,revisionId,contentHash,depth,limit'};
 if(!Object.hasOwn(ext,op)||!exact(p,common+ext[op])||p.scope!=='public'||p.synthetic!==true||p.modelBudget!==0||p.embeddingBudget!==0||p.policyGeneration!==g||!exact(p.context,'locale,jurisdiction,units,audience,profile')||Object.keys(context).some(k=>p.context[k]!==context[k])||!int(p.maxContextBytes)||p.maxContextBytes<1||p.maxContextBytes>16384)return false;
 if(op==='search')return typeof p.domain==='string'&&/^[a-z0-9-]{1,80}$/.test(p.domain)&&typeof p.includeChildren==='boolean'&&int(p.limit)&&p.limit>=1&&p.limit<=20&&p.cursor===null;
 if(!canon(p.canonicalKey)||!hex(p.revisionId)||!hex(p.contentHash))return false;
 return op==='get'||int(p.depth)&&p.depth>=1&&p.depth<=3&&int(p.limit)&&p.limit>=1&&p.limit<=20;
}
export function signSyntheticGatewayRequest(body,privateKey){
 if(privateKey?.type!=='private'||privateKey.asymmetricKeyType!=='ed25519')throw Error('synthetic signing key required');
 return {...body,signature:sign(null,bytes(body),privateKey).toString('hex')};
}
// Server-bound executor: only exact, parameterised SKE operations, never arbitrary app SQL.
export function createScopedGatewayExecutor({query,app,generation}){
 if(typeof query!=='function'||!Object.hasOwn(apps,app)||!int(generation)||generation<1)throw Error('invalid scoped executor');
 const allowed=new Map([
 ['select knowledge.consume_gateway_nonce($1,$2,$3,$4,$5) as result',5],
 ['select knowledge.graph_bundle($1,$2,$3,$4,$5,$6,$7) as result',7],
 ['select knowledge.register_revocation_exposure($1,$2,$3,$4) as result',4],
 ['select knowledge.revocation_page($1,$2,$3,$4) as result',4],
 ['select knowledge.ack_revocations($1,$2,$3) as result',3]
 ]);
 return async(sql,params)=>{
 if(!allowed.has(sql)||!Array.isArray(params)||params.length!==allowed.get(sql)||params[0]!==app||params[1]!==generation)throw Error('executor scope denied');
 return query(sql,params);
 };
}
function keyFingerprint(key){return createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex')}
function samePrincipal(a,b){
 return a?.synthetic===true&&a.active===true&&['app','appId','shineId','sessionId','credentialId','generation','keyId'].every(k=>a[k]===b[k])&&a.publicKey?.type==='public'&&a.publicKey.asymmetricKeyType==='ed25519'&&keyFingerprint(a.publicKey)===keyFingerprint(b.publicKey);
}
export function createGatewayNonceConsumer({query}){
 if(typeof query!=='function')throw Error('trusted scoped executor required');
 return async({app,generation,nonce,requestHash,expiresAt})=>{
 const r=await query('select knowledge.consume_gateway_nonce($1,$2,$3,$4,$5) as result',[app,generation,nonce,requestHash,expiresAt]);
 return r?.rows?.length===1&&r.rows[0].result===true;
 };
}
export function createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce,resolveService,clock=Date.now}){
 if(!adapters||[resolvePrincipal,resolveCapability,consumeNonce,resolveService,clock].some(f=>typeof f!=='function'))throw Error('trusted gateway dependencies required');
 for(const k of ['verifyAppCaller','verifyIdentity','getAppManifest','getVaultResource','getEffectiveGrants','evaluateDependencyAdmission','evaluateDefence','writeAuditEvent'])if(typeof adapters[k]!=='function')throw Error('missing Foundation adapter');
 return async function handle({envelope,authContext}={}){
 try{
  // Clone validated JSON before async boundaries; no caller object mutation can change signed data.
  if(!envelope||Buffer.byteLength(JSON.stringify(envelope),'utf8')>20000)return no();
  const r=JSON.parse(JSON.stringify(envelope)),t=clock();
  if(!exact(r,'contract,app,generation,operation,purpose,audience,sessionId,keyId,nonce,issuedAt,expiresAt,payload,signature')||r.contract!=='ske-gateway-synthetic-v1'||!Object.hasOwn(apps,r.app)||!Object.hasOwn(ops,r.operation)||r.purpose!=='knowledge.public-learning'||r.audience!=='foundation.ske'||!int(r.generation)||r.generation<1||!uuid(r.sessionId)||typeof r.keyId!=='string'||! /^[a-z0-9-]{1,80}$/.test(r.keyId)||!hex(r.nonce)||!int(t)||!int(r.issuedAt)||!int(r.expiresAt)||r.issuedAt>t||r.expiresAt<=t||r.expiresAt-r.issuedAt>60000||!validatePayload(r.operation,r.payload,r.generation)||typeof r.signature!=='string'||! /^[0-9a-f]{128}$/.test(r.signature))return no();
  const appId=apps[r.app];
  const verifiedApp=await adapters.verifyAppCaller({authContext,claimedAppId:appId});
  if(verifiedApp?.appId!==appId||!verifiedApp.credentialId)return no();
  const identity=await adapters.verifyIdentity({authContext,claimedAppId:appId});
  if(!uuid(identity?.shineId)||identity.sessionId!==r.sessionId)return no();
  const p=await resolvePrincipal({verifiedApp,identity,app:r.app});
  if(!p||p.synthetic!==true||p.active!==true||p.app!==r.app||p.appId!==appId||p.shineId!==identity.shineId||p.sessionId!==identity.sessionId||p.credentialId!==verifiedApp.credentialId||p.generation!==r.generation||p.keyId!==r.keyId||!int(p.validUntil)||p.validUntil<r.expiresAt||p.publicKey?.type!=='public'||p.publicKey.asymmetricKeyType!=='ed25519')return no();
  const {signature,...signed}=r;
  if(!verify(null,bytes(signed),p.publicKey,Buffer.from(signature,'hex')))return no();
  const requestHash=digest(signed);
  const capability=async()=>{
   const c=await resolveCapability({appId,operation:ops[r.operation],purpose:r.purpose,audience:r.audience,generation:r.generation});
   return c?.synthetic===true&&c.active===true&&c.appId===appId&&c.operation===ops[r.operation]&&c.scope===ops[r.operation]&&c.purpose===r.purpose&&c.audience===r.audience&&c.generation===r.generation&&int(c.validUntil)&&c.validUntil>=r.expiresAt;
  };
  if(!await capability())return no();
  if(!await consumeNonce({app:r.app,generation:r.generation,nonce:r.nonce,requestHash,expiresAt:r.expiresAt,principal:p}))return no();
  // The actual Foundation core performs the manifest, permission, resource, dependency, Defence and audit gates.
  const boundAdapters={...adapters,
   verifyAppCaller:async args=>{const x=await adapters.verifyAppCaller(args);return x?.appId===appId&&x.credentialId===p.credentialId?x:null},
   verifyIdentity:async args=>{const x=await adapters.verifyIdentity(args);return x?.shineId===p.shineId&&x.sessionId===p.sessionId?x:null},
   evaluateDependencyAdmission:async args=>{const x=await adapters.evaluateDependencyAdmission(args);return x?.admissionState==='admit'?x:{...x,admissionState:'deny',reasonCode:'ske-requires-clear-admission'}},
   writeAuditEvent:async event=>{const x=await adapters.writeAuditEvent({...event,requestContext:{...event.requestContext,ske:{synthetic:true,operation:ops[r.operation],requestHash,generation:r.generation}}});if(x===false)throw Error('audit denied');}
  };
  const gateway=createFoundationGateway({adapters:boundAdapters,clock:()=>new Date(clock()).toISOString()});
  const authorize=()=>gateway({authContext,envelope:{gatewayRequest:'shine-foundation/gateway-request-v2',schemaVersion:'2.0.0',operation:'access.evaluate',traceId:randomUUID(),permission:{requestId:randomUUID(),appId,scope:ops[r.operation],purpose:r.purpose,resourceCategory:'knowledge.synthetic-public',requestedAt:new Date(clock()).toISOString()}}});
  const admitted=await authorize();
  if(admitted.status!=='allowed'||clock()>=r.expiresAt)return no();
  // Resolver belongs to server; cannot be supplied by request. Never expose executor or credentials.
  const service=await resolveService({app:r.app,generation:r.generation,principal:p});
  if(!service)return no();
  const out=r.operation==='revocations'?await service.page(r.payload):r.operation==='ack'?await service.ack(r.payload):await service.retrieve(r.operation,r.payload);
  if(!out||out.state==='unavailable'||clock()>=r.expiresAt||!await capability())return no();
  // Re-evaluate identity/grants/Defence and persist a second audit before releasing any result.
  const current=await resolvePrincipal({verifiedApp,identity,app:r.app});
  if(!samePrincipal(current,p)||!int(current.validUntil)||current.validUntil<r.expiresAt)return no();
  if((await authorize()).status!=='allowed'||clock()>=r.expiresAt)return no();
  if(r.operation==='revocations'||r.operation==='ack'){
   if(!exact(out,'contract,kind,app,generation,nonce,keyId,payload,signature')||out.contract!=='ske-revocation-v1'||out.kind!==(r.operation==='revocations'?'page':'ack')||out.app!==r.app||out.generation!==r.generation||out.nonce!==r.payload.nonce||typeof out.signature!=='string'||!/^[0-9a-f]{128}$/.test(out.signature))return no();
  }else{
   const expected={get:'state,item,synthetic,publishable',search:'state,items,cursor,synthetic,publishable',traverse:'state,root,edges,synthetic,publishable'};
   if(!(exact(out,expected[r.operation])||r.operation==='get'&&(exact(out,expected.get+',provenance')||exact(out,expected.get+',provenance,reviewerReceipt'))&&typeof out.provenance==='string'&&createHash('sha256').update(out.provenance,'utf8').digest('hex')===out.item?.evidenceHash)||out.state!=='ok'||out.synthetic!==true||out.publishable!==false)return no();
  }
  if(Buffer.byteLength(JSON.stringify(out),'utf8')>20000)return no();
  return JSON.parse(JSON.stringify(out));
 }catch{return no()}
 };
}
