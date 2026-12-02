import test from 'node:test';
import {createVeteranCareSessionAuthority} from '../onboarding/veteran-care-session-v1.mjs';
import {createAppOperationalStatusService} from '../gateway/app-operational-status-v1.mjs';
// Synthetic adapter fixtures; no network or credential use.
async function runChecks(createVeteranCareSessionAuthority,createAppOperationalStatusService){
 const results=[]; const check=(name,actual,expected)=>{if(actual!==expected)throw Error(name+": "+actual+" expected "+expected);results.push(name);};
 const sessionId="33333333-3333-4333-8333-333333333333",authSubject="22222222-2222-4222-8222-222222222222",issuer="https://synthetic.invalid/auth/v1",appId="shine.veteran-care";
 const identity={authSubject,providerId:"synthetic-provider"};const input={sessionProof:{sessionId,expiresAt:2000},identity,appId,issuer};
 let now=1000000,state={status:"active",sessionId,authSubject,issuer,expiresAt:2000},calls=0,advance=false,fail=false;
 const verify=createVeteranCareSessionAuthority({clock:()=>now,getSessionState:async()=>{calls++;if(fail)throw Error("synthetic");if(advance)now=2000000;return state;}});
 check("active bound session",(await verify(input)).status,"current");
 check("missing session proof",(await verify({...input,sessionProof:null})).status,"denied");
 check("expired JWT",(await verify({...input,sessionProof:{sessionId,expiresAt:1000}})).status,"denied");
 check("not-yet-valid JWT",(await verify({...input,sessionProof:{sessionId,expiresAt:2000,notBefore:1001}})).status,"denied");
 check("invalid token time never consults session authority",calls,1);
 state={...state,status:"revoked"};check("revoked session",(await verify(input)).status,"denied");
 state={...state,status:"active",authSubject:"wrong"};check("wrong subject",(await verify(input)).status,"denied");
 state={...state,authSubject,issuer:"wrong"};check("wrong issuer",(await verify(input)).status,"denied");
 state={...state,issuer,expiresAt:undefined};check("missing session expiry",(await verify(input)).status,"denied");
 state={...state,expiresAt:2000};advance=true;check("expiry during lookup",(await verify(input)).status,"denied");advance=false;now=1000000;
 fail=true;check("session authority outage",(await verify(input)).status,"unavailable");
 let caller=null,reads=0,down=false;const handle=createAppOperationalStatusService({adapters:{verifyAppCaller:async()=>{if(down)throw Error("synthetic");return caller;},getAppOperationalStatus:async()=>{reads++;return {synthetic:true};}}});
 check("missing caller",(await handle({appId})).reasonCode,"app-caller-unverified");
 caller={appId:"shine.travel"};check("cross-app caller",(await handle({appId})).reasonCode,"app-caller-mismatch");
 down=true;check("caller authority outage",(await handle({appId})).status,"unavailable");down=false;
 check("denials never reach data adapter",reads,0);
 caller={appId};check("matching caller",(await handle({appId})).status,"ok");
 check("authorised read count",reads,1);
 return results;
}
test('session and caller fail-closed regression suite',async()=>{await runChecks(createVeteranCareSessionAuthority,createAppOperationalStatusService);});
