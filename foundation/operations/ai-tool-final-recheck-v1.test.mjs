import test from 'node:test';
import {readFile} from 'node:fs/promises';
// Offline unit boundary: upstream decision builder is synthetic; never a live auth claim.
async function runChecks(makeEvaluator){
 const checks=[];const eq=(name,a,b)=>{if(a!==b)throw Error(name+": "+a+" != "+b);checks.push(name);};
 const id="11111111-1111-4111-8111-111111111111",toolId="veteran-care.selected_record_read",deadline="1970-01-01T00:33:20.000Z";
 const envelope={contract:"synthetic-decision",foundationAppId:"shine.veteran-care",aiCallerId:"shine-veteran-care",actorShineId:id,audience:"shine.ai",callerProofRef:id,keyId:"synthetic-key",resourceId:id,resourceVersion:1,preparationId:id,capabilityId:toolId,scope:"veteran-care.record.read",operation:"read",purpose:"appointment-preparation",validUntil:deadline};
 const policy={status:"active",foundationAppId:envelope.foundationAppId,aiCallerId:envelope.aiCallerId,targetServiceAppId:envelope.audience,toolId,capabilityId:toolId,scope:envelope.scope,operation:envelope.operation,purpose:envelope.purpose,policyRevision:1,validUntil:deadline};
 const input={authContext:{appToken:"synthetic",jwt:"synthetic"},aiCallerProof:{proofRef:id},purposeContext:{preparationId:id},toolCall:{toolCallId:id,toolId,arguments:{recordId:id,recordVersion:1}}};
 let mode="normal",calls=0,policyCalls=0,now=1000000;
 const evaluate=makeEvaluator({syntheticDecision:async()=>{calls++;if(mode==="withdraw"&&calls===2)return {status:"denied"};return {status:"decision-ready",envelope:{...envelope,resourceVersion:mode==="changed-record"&&calls===2?2:1}};},getCurrentAIToolPolicy:async()=>{policyCalls++;if(mode==="outage")throw Error("synthetic");return {...policy,status:mode==="disabled"?"disabled":"active",policyRevision:mode==="changed-policy"&&policyCalls===2?2:1};},resolveVerifiedAIToolProposal:async q=>({verified:mode!=="unverified",...q,recordVersion:mode==="wrong-proof"?2:q.recordVersion}),toolClock:()=>now});
 const check=async(name,setting,want)=>{mode=setting;calls=0;policyCalls=0;const out=await evaluate(input);eq(name,out.status,want);eq(name+" no execution",out.executionPermitted,false);eq(name+" no invocation",out.toolInvoked,false);if(want!=="tool-scope-approved")eq(name+" no envelope",out.envelope,undefined);return out;};
 const out=await check("exact scope","normal","tool-scope-approved");eq("no model disclosure",out.modelDisclosurePermitted,false);
 await check("disabled tool","disabled","denied");await check("unverified proposal","unverified","denied");await check("mismatched proof","wrong-proof","denied");await check("withdrawn permission","withdraw","denied");await check("resource revision drift","changed-record","denied");await check("policy revision drift","changed-policy","denied");await check("policy outage","outage","unavailable");
 mode="normal";calls=0;const broad=await evaluate({...input,toolCall:{...input.toolCall,toolId:"memory.search"}});eq("broader tool refused",broad.status,"denied");eq("broader tool never consults decision",calls,0);
 now=2000000;await check("expired decision","normal","denied");
 return checks;
}
test('AI tool authority final rechecks',async()=>{const source=await readFile(new URL('../onboarding/veteran-care-ai-tool-v1.mjs',import.meta.url),'utf8');const make=new Function('createVeteranCareAIDecisionBuilder',source.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\nreturn createVeteranCareAIToolAuthorityEvaluator;');await runChecks(make(options=>options.syntheticDecision));});
