import {test} from 'node:test';
import {reconcileFullSchemaCapacity as make} from './capacity-evidence-v1.mjs';
test('SKE full-schema capacity evidence',()=>{
 const i={head:'a'.repeat(40),runId:1,foundation:{databaseBytes:2635361427,knowledgeSchemaExists:false,capacityBytes:null,computeHeadroom:null}};
 const b={contract:'ske-full-schema-benchmark-v1',fixture:'actual-logged-synthetic-reviewed-pipeline',finalRecords:2,stopReason:'wall-budget',stages:[{records:2,rows:{claims:4,evidence:8,signedReceipts:2,pins:2,snapshots:2},storage:{relationGrowthBytes:32768,indexGrowthBytes:16384,walBytes:10000}}],revocation:{records:2,elapsedMs:100,standalone:true}};
 let n=0;const check=(x,m)=>{if(!x)throw Error(m);n++;console.log('PASS '+m)};
 const reject=(f,m)=>{let ok=false;try{f()}catch{ok=true}check(ok,m)};
 check(make(i).fullSchema===null,'unmeasured full schema remains unknown');
 const o=make({...i,benchmark:b});check(o.fullSchema.maxCompleteSyntheticRecords===2&&o.simplifiedBenchmark.maxRecords===200000&&!o.fullSchema.completeMillionRecordScale,'separate fixture scopes');
 check(o.productionState==='HOLD'&&o.productionInventory===null&&o.incrementalCost===null,'no inferred production inventory or billing');
 reject(()=>make({...i,foundation:{...i.foundation,capacityBytes:8000000000}}),'unverified hosted allocation denied');
 reject(()=>make({...i,benchmark:{...b,fixture:'simplified-unlogged-canonical-pin'}}),'wrong fixture denied');
 reject(()=>make({...i,benchmark:{...b,stages:[{...b.stages[0],rows:{...b.stages[0].rows,evidence:4}}]}}),'incomplete evidence count denied');
 reject(()=>make({...i,benchmark:{...b,revocation:null}}),'missing withdrawal receipt denied');
 reject(()=>make({...i,benchmark:{...b,finalRecords:1000000}}),'unmeasured scale denied');
 console.log('SKE-TGS-003 GO 06 capacity evidence: '+n+' cases PASS');
});
