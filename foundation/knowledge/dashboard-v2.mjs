// Versioned offline evidence contract. No live Dashboard registration.
export function createDashboardV2(input){
 const exact=(x,k)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===k.split(",").sort().join(",");
 const int=x=>Number.isSafeInteger(x)&&x>=0,sha=x=>typeof x==="string"&&/^[0-9a-f]{40}$/.test(x);
 const expected={acquisition:25,verification:28,green:28,graph:30,doom:28,dashboardV1:12,lifecycle:1,transferIntegrity:25,sqlParity:3,durableAcquisition:36,durableVerification:31,durableGraph:33,durableRevocation:33,gateway:49,durableDoom:30,dashboardV2:16};
 if(!exact(input,"candidateHead,ci,observedAt,foundation,benchmark,developmentStages,productionInventory,releaseHolds")||!sha(input.candidateHead)||!int(input.observedAt)||!int(input.developmentStages)||input.developmentStages<8||input.developmentStages>10||input.productionInventory!==null||!Array.isArray(input.releaseHolds)||input.releaseHolds.length<1||input.releaseHolds.length>30||input.releaseHolds.some(x=>typeof x!=="string"||!/^SKE-T1-[0-9]{3}$/.test(x))||new Set(input.releaseHolds).size!==input.releaseHolds.length)throw Error("invalid dashboard evidence");
 const f=input.foundation;
 if(!exact(f,"bytes,observedAt,hostCapacityBytes,availableCompute,knowledgeSchemaExists")||!int(f.bytes)||!int(f.observedAt)||f.observedAt>input.observedAt||f.hostCapacityBytes!==null||f.availableCompute!==null||f.knowledgeSchemaExists!==false)throw Error("unverified capacity");
 const c=input.ci,status=["success","failure","pending","unknown"];
 if(!exact(c,"head,observedAt,foundation,defence,postgres,foundationRunId,defenceRunId,suites")||!sha(c.head)||!int(c.observedAt)||c.observedAt>input.observedAt||![c.foundation,c.defence,c.postgres].every(x=>status.includes(x))||!int(c.foundationRunId)||!int(c.defenceRunId)||!Array.isArray(c.suites)||c.suites.length!==Object.keys(expected).length)throw Error("invalid CI evidence");
 const seen=new Set();let passed=0,total=0,known=0;
 for(const s of c.suites){if(!exact(s,"name,passed,total")||!Object.hasOwn(expected,s.name)||seen.has(s.name)||s.total!==expected[s.name]||!(s.passed===null||int(s.passed)&&s.passed<=s.total))throw Error("invalid suite evidence");seen.add(s.name);total+=s.total;if(s.passed!==null){known+=s.total;passed+=s.passed}}
 const b=input.benchmark;
 let measured=null;
 if(b!==null){
 if(!exact(b,"head,runId,fixture,stages,stopReason")||!sha(b.head)||!int(b.runId)||b.fixture!=="simplified-unlogged-canonical-pin"||!Array.isArray(b.stages)||b.stages.length>4||typeof b.stopReason!=="string"||!b.stopReason)throw Error("invalid benchmark evidence");
 const steps=[5000,50000,200000,1000000];
 for(let i=0;i<b.stages.length;i++){const s=b.stages[i];if(!exact(s,"records,totalBytes,indexBytes")||s.records!==steps[i]||!int(s.totalBytes)||s.totalBytes===0||!int(s.indexBytes)||s.indexBytes>s.totalBytes)throw Error("invalid benchmark stage")}
 measured={...b,maxMeasuredRecords:b.stages.at(-1)?.records??null,completeVerifiedScale:false};
 }
 const same=c.head===input.candidateHead,stale=input.observedAt-c.observedAt>86400000;
 const accepted=same&&!stale&&c.foundation==="success"&&c.defence==="success"&&c.postgres==="success"&&passed===total&&known===total;
 return {contract:"ske-dashboard-v2",syntheticOnly:true,productionState:"HOLD",development:{tgs001:{addressed:10,total:10},tgs002:{addressed:input.developmentStages,total:10}},engineering:{state:accepted?"offline-accepted":"not-certified",candidateHead:input.candidateHead,testedHead:c.head,exactHead:same,stale,internalCases:{passed,total,unknown:total-known},ci:c},knowledge:{verifiedProductionConcepts:null,publishedProductionSnapshots:null,target:1000000},foundation:{...f,capacity:"unverified",stale:input.observedAt-f.observedAt>86400000},benchmark:measured,maturity:{architecture:"candidate",durablePipeline:"offline-tested",hostedOperations:"held",millionVerifiedRecords:"unproven"},spend:{additionalInfrastructureAuthorised:0,representativeSavings:null,incrementalHostedCost:null},releaseHolds:[...input.releaseHolds],observedAt:input.observedAt};
}
