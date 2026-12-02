import test from 'node:test';
import {createRevocationFeedService} from '../gateway/revocation-feed-v1.mjs';
import {createRevocationAckService} from '../gateway/revocation-ack-v1.mjs';
// Synthetic adapters only; no real consumer acknowledgement or data access.
async function runChecks(createRevocationFeedService,createRevocationAckService){
 const checks=[];const eq=(name,a,b)=>{if(a!==b)throw Error(name+": "+a+" != "+b);checks.push(name);};
 const appId="shine.ski",id="11111111-1111-4111-8111-111111111111",clock=()=> "2026-12-02T00:00:00Z";
 let caller=null,reads=0,writes=0,acks=0,receiptFailure=false,ackOutcome="denied";
 const adapters={verifyAppCaller:async()=>caller,getAppRevocationStatus:async()=>({checkpointSequence:0,latestSequence:1,pendingCount:1}),getAppRevocationHealth:async()=>({freshnessState:"stale"}),listAppRevocations:async()=>{reads++;return [{sequenceNo:1}]},recordAppRevocationDelivery:async()=>{writes++;if(receiptFailure)throw Error("synthetic");},acknowledgeAppRevocations:async()=>{acks++;return {outcome:ackOutcome,reasonCode:"synthetic",checkpointSequence:ackOutcome==="advanced"?1:0}}};
 const feed=createRevocationFeedService({adapters,clock,idFactory:()=>id}),ack=createRevocationAckService({adapters,clock,idFactory:()=>id});
 const envelope={revocationAck:"shine-foundation/revocation-ack-v1",schemaVersion:"1.0.0",requestId:id,deliveryId:id,appId,sequenceNo:1,requestedAt:clock()};
 eq("anonymous feed denied",(await feed({appId})).status,"denied");eq("anonymous ack denied",(await ack({envelope})).status,"denied");
 caller={appId:"shine.travel"};eq("cross-app feed denied",(await feed({appId})).reasonCode,"app-caller-mismatch");eq("cross-app ack denied",(await ack({envelope})).reasonCode,"app-caller-mismatch");
 eq("no reads before verified app",reads,0);eq("no writes before verified app",writes,0);eq("no ack before verified app",acks,0);
 caller={appId};eq("cursor cannot skip checkpoint",(await feed({appId,afterSequence:1})).reasonCode,"revocation-feed-ahead-of-checkpoint");eq("no read for skipped checkpoint",reads,0);
 receiptFailure=true;let out=await feed({appId});eq("delivery receipt failure unavailable",out.status,"unavailable");eq("no events on receipt failure",out.events,undefined);
 receiptFailure=false;out=await feed({appId});eq("verified scoped feed",out.status,"ok");eq("delivery receipt returned",out.deliveryId,id);
 eq("stale ack denied",(await ack({envelope:{...envelope,requestedAt:"2026-12-01T00:00:00Z"}})).status,"invalid");eq("stale ack never calls writer",acks,0);
 eq("persistence denial preserved",(await ack({envelope})).status,"denied");ackOutcome="advanced";eq("verified persistence success",(await ack({envelope})).status,"acknowledged");
 return checks;
}
test('revocation feed and acknowledgement isolation',async()=>{await runChecks(createRevocationFeedService,createRevocationAckService);});
