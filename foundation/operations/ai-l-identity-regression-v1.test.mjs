import test from 'node:test';
import {createVeteranCareAICallerBinder} from '../onboarding/veteran-care-ai-caller-v1.mjs';
import {createVeteranCareLAppBinder} from '../onboarding/veteran-care-l-binding-v1.mjs';
import {VETERAN_CARE_ISSUER} from '../onboarding/veteran-care-identity-v1.mjs';
import {VETERAN_CARE_PROJECT_URL} from '../onboarding/veteran-care-project-boundary-v1.mjs';
// No live service calls; synthetic proof and session authorities only.
async function runChecks(createVeteranCareAICallerBinder,createVeteranCareLAppBinder,issuer,url){
 const checks=[];const eq=(name,a,b)=>{if(a!==b)throw Error(name+": "+a+" != "+b);checks.push(name);};
 const appId="shine.veteran-care",shineId="11111111-1111-4111-8111-111111111111",authSubject="22222222-2222-4222-8222-222222222222",sessionId="33333333-3333-4333-8333-333333333333",providerId="supabase:veteran-care";
 const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";let n=0,bits=0,payload="";for(const c of JSON.stringify({iss:issuer})){n=(n<<8)|c.charCodeAt(0);bits+=8;while(bits>=6){bits-=6;payload+=alphabet[(n>>bits)&63];}}if(bits)payload+=alphabet[(n<<(6-bits))&63];
 const authContext={appToken:"synthetic",jwt:"e30."+payload+".c2ln"};let aiVerified=true,lVerified=true,owner=shineId,linkState="active",sessionState="active",regStatus="active";
 const base={appId,providerId,clock:()=>1000000,configuration:{mode:"veteran_care",issuer,authProjectUrl:url,databaseProjectUrl:url,storageProjectUrl:url},verifyAppCaller:async()=>({appId}),verifyIdentity:async()=>({shineId,authSubject,providerId}),auth:{getClaims:async()=>({data:{claims:{iss:issuer,aud:"authenticated",role:"authenticated",sub:authSubject,session_id:sessionId,exp:2000}}})},getSessionState:async()=>({status:sessionState,sessionId,authSubject,issuer,expiresAt:null})};
 const ai=createVeteranCareAICallerBinder({...base,getAICallerRegistration:async()=>({foundationAppId:appId,aiCallerId:"shine-veteran-care",targetServiceAppId:"shine.ai",status:regStatus,revision:1,keyId:"synthetic-key"}),resolveVerifiedAICallerProof:async q=>({verified:aiVerified,proofRef:q.proofRef,foundationAppId:appId,actorShineId:shineId,appId:"shine-veteran-care",keyId:"synthetic-key"})});
 const l=createVeteranCareLAppBinder({...base,bindingClock:()=>1000000,verifyIntegrationClient:async()=>({clientId:"shine.companion",clientKind:"first-party-companion"}),verifyCompanionUser:async()=>({verified:lVerified,clientId:"shine.companion",shineId:owner}),getCurrentVCCompanionLink:async()=>({foundationAppId:appId,clientId:"shine.companion",ownerShineId:shineId,linkId:sessionId,status:linkState,revision:1,validUntil:"1970-01-01T00:33:20.000Z"})});
 const aiInput={authContext,aiCallerProof:{proofRef:sessionId}},lInput={authContext,companionAuthContext:{clientToken:"synthetic-client",userToken:"synthetic-user"}};
 let out=await ai(aiInput);eq("AI exact bound caller",out.status,"caller-bound");eq("AI binding cannot grant execution",out.executionPermitted,false);
 aiVerified=false;eq("AI unverified proof denied",(await ai(aiInput)).status,"denied");aiVerified=true;regStatus="revoked";eq("AI revoked registration denied",(await ai(aiInput)).status,"denied");regStatus="active";
 out=await l(lInput);eq("L same owner binding",out.status,"l-app-bound");eq("L binding cannot grant memory read",out.memoryReadPermitted,false);eq("L binding cannot grant memory write",out.memoryWritePermitted,false);
 owner=sessionId;eq("L other owner denied",(await l(lInput)).status,"denied");owner=shineId;lVerified=false;eq("L unverified user denied",(await l(lInput)).status,"denied");lVerified=true;linkState="revoked";eq("L revoked link denied",(await l(lInput)).status,"denied");linkState="active";
 sessionState="revoked";eq("AI revoked VC session denied",(await ai(aiInput)).status,"denied");eq("L revoked VC session denied",(await l(lInput)).status,"denied");
 return checks;
}
test('AI and L identity binding does not grant execution',async()=>{await runChecks(createVeteranCareAICallerBinder,createVeteranCareLAppBinder,VETERAN_CARE_ISSUER,VETERAN_CARE_PROJECT_URL);});
