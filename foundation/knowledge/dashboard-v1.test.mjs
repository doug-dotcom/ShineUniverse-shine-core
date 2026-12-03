import {test} from 'node:test';
import {createDashboardSnapshot} from './dashboard-v1.mjs';
function dashboardCases(make){
 const head="a".repeat(40),ci={head,foundation:"success",defence:"success",postgres:"success",suites:[["acquisition",25],["verification",28],["green",28],["graph",30],["doom",28]].map(([name,n])=>({name,total:n,passed:n}))};
 const input={candidateHead:head,ci,developmentStages:10,observedAt:100,foundationBytes:2625957011,foundationObservedAt:99,productionInventory:null,releaseHolds:["SKE-T1-001"]};
 const names=[];const eq=(a,b)=>{if(a!==b)throw Error("expected "+b+" got "+a)};const test=(n,f)=>{f();names.push(n)};const throws=f=>{let ok=false;try{f()}catch{ok=true}if(!ok)throw Error("expected rejection")};
 test("exact head accepts offline only",()=>{let r=make(input);eq(r.engineering.state,"offline-accepted");eq(r.productionState,"HOLD");eq(r.engineering.internalCases.passed,139)});
 test("old head not certified",()=>eq(make({...input,candidateHead:"b".repeat(40)}).engineering.state,"not-certified"));
 test("pending defence not certified",()=>eq(make({...input,ci:{...ci,defence:"pending"}}).engineering.state,"not-certified"));
 test("failed postgres not certified",()=>eq(make({...input,ci:{...ci,postgres:"failure"}}).engineering.state,"not-certified"));
 test("partial suite not certified",()=>eq(make({...input,ci:{...ci,suites:ci.suites.map(s=>s.name==="doom"?{...s,passed:27}:s)}}).engineering.state,"not-certified"));
 test("synthetic count never inventory",()=>eq(make(input).knowledge.verifiedProductionConcepts,null));
 test("fabricated inventory rejected",()=>throws(()=>make({...input,productionInventory:139})));
 test("duplicate suite rejected",()=>throws(()=>make({...input,ci:{...ci,suites:[...ci.suites.slice(0,4),ci.suites[0]]}})));
 test("release hold cannot disappear",()=>throws(()=>make({...input,releaseHolds:[]})));
 test("no inferred savings",()=>eq(make(input).spend.representativeSavings,null));
 test("capacity not inferred from size",()=>eq(make(input).foundation.capacity,"unverified"));
 test("future observation rejected",()=>throws(()=>make({...input,foundationObservedAt:101})));
 return names;
}
test('SKE dashboard evidence contract',()=>{const cases=dashboardCases(createDashboardSnapshot);if(cases.length!==12)throw Error('unexpected case count');console.log(cases.join('\n'));});
