// Offline owner-dashboard contract; no production metrics provider or release authority.
export function createDashboardSnapshot(input){
 const exact=(x,ks)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===ks.split(",").sort().join(",");
 const int=x=>Number.isSafeInteger(x)&&x>=0,sha=x=>typeof x==="string"&&/^[0-9a-f]{40}$/.test(x);
 if(!exact(input,"candidateHead,ci,developmentStages,observedAt,foundationBytes,foundationObservedAt,productionInventory,releaseHolds")||!sha(input.candidateHead)||!int(input.observedAt)||!int(input.foundationObservedAt)||input.foundationObservedAt>input.observedAt||!int(input.foundationBytes)||input.developmentStages!==10||input.productionInventory!==null||!Array.isArray(input.releaseHolds)||input.releaseHolds.length===0||input.releaseHolds.length>30||input.releaseHolds.some(x=>typeof x!=="string"||!/^SKE-T1-[0-9]{3}$/.test(x))||new Set(input.releaseHolds).size!==input.releaseHolds.length)throw Error("invalid-dashboard-evidence");
 const ci=input.ci;
 if(!exact(ci,"head,foundation,defence,suites,postgres")||!sha(ci.head)||!["success","failure","pending","unknown"].includes(ci.foundation)||!["success","failure","pending","unknown"].includes(ci.defence)||!["success","failure","pending","unknown"].includes(ci.postgres)||!Array.isArray(ci.suites)||ci.suites.length!==5)throw Error("invalid-ci-evidence");
 const expected={acquisition:25,verification:28,green:28,graph:30,doom:28};let passed=0,total=0,all=true;
 const seen=new Set();
 for(const s of ci.suites){
  if(!exact(s,"name,passed,total")||!Object.hasOwn(expected,s.name)||seen.has(s.name)||s.total!==expected[s.name]||!int(s.passed)||s.passed>s.total)throw Error("invalid-suite-evidence");
  seen.add(s.name);passed+=s.passed;total+=s.total;all&&=s.passed===s.total;
 }
 const same=ci.head===input.candidateHead;
 const accepted=same&&ci.foundation==="success"&&ci.defence==="success"&&ci.postgres==="success"&&all;
 return {contract:"ske-dashboard-v1",syntheticOnly:true,productionState:"HOLD",development:{addressed:10,total:10},engineering:{state:accepted?"offline-accepted":"not-certified",candidateHead:input.candidateHead,testedHead:ci.head,foundation:ci.foundation,defence:ci.defence,postgres:ci.postgres,internalCases:{passed,total},exactHead:same},knowledge:{verifiedProductionConcepts:null,approvedProductionSources:null,publishedProductionSnapshots:null,productionMeasurement:"not-established",target:1000000},foundation:{databaseBytes:input.foundationBytes,observedAt:input.foundationObservedAt,capacity:"unverified"},spend:{additionalInfrastructureAuthorised:0,paidProviderCalls:0,representativeSavings:null},releaseHolds:[...input.releaseHolds],observedAt:input.observedAt};
}
