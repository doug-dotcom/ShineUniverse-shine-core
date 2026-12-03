// Offline capacity evidence contract. No live Dashboard registration or release authority.
const int=x=>Number.isSafeInteger(x)&&x>=0;
const sha=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
const finite=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
export function reconcileFullSchemaCapacity({head,runId,foundation,baselineCases=608,benchmark=null}){
 if(!sha(head)||!int(runId)||runId<1||baselineCases!==608||foundation?.knowledgeSchemaExists!==false||!int(foundation?.databaseBytes)||foundation?.capacityBytes!==null||foundation?.computeHeadroom!==null)throw Error('invalid capacity evidence');
 let measured=null;
 if(benchmark!==null){
  if(benchmark.contract!=='ske-full-schema-benchmark-v1'||benchmark.fixture!=='actual-logged-synthetic-reviewed-pipeline'||!Array.isArray(benchmark.stages)||benchmark.stages.length>4||!int(benchmark.finalRecords)||benchmark.finalRecords>16||typeof benchmark.stopReason!=='string')throw Error('invalid benchmark evidence');
  let previous=0;
  for(const s of benchmark.stages){
   if(!int(s.records)||s.records<=previous||s.records>16||s.rows?.claims!==s.records*2||s.rows?.evidence!==s.records*4||s.rows?.signedReceipts!==s.records||s.rows?.pins!==s.records||s.rows?.snapshots!==s.records||!finite(s.storage?.relationGrowthBytes)||!finite(s.storage?.walBytes)||!finite(s.storage?.indexGrowthBytes)||s.storage.indexGrowthBytes>s.storage.relationGrowthBytes)throw Error('invalid full-schema measurements');
   previous=s.records;
  }
  if(previous!==benchmark.finalRecords||previous>0&&(benchmark.revocation?.records!==previous||!finite(benchmark.revocation?.elapsedMs)||benchmark.revocation?.standalone!==true))throw Error('incomplete benchmark receipt');
  measured={maxCompleteSyntheticRecords:previous,stopReason:benchmark.stopReason,stages:benchmark.stages,revocation:benchmark.revocation??null,completeMillionRecordScale:false};
 }
 return {contract:'ske-capacity-evidence-v1',head,runId,syntheticOnly:true,priorVerifiedCases:baselineCases,foundation:{...foundation,hostedCapacity:'unknown'},simplifiedBenchmark:{maxRecords:200000,fixture:'simplified-unlogged-canonical-pin',fullSchema:false},fullSchema:measured,productionInventory:null,additionalInfrastructureAuthorised:0,incrementalCost:null,productionState:'HOLD'};
}
