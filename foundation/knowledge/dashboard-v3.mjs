import {createDashboardV2} from './dashboard-v2.mjs';
// Offline final-sprint evidence envelope. No registration or production authority.
export function createDashboardV3(input){
 if(!input||Object.keys(input).sort().join(',')!=='baseline,finalAcceptance')throw Error('invalid final dashboard input');
 const base=createDashboardV2(input.baseline),f=input.finalAcceptance;
 if(!f||Object.keys(f).sort().join(',')!=='dashboardCases,head,lifecycleCases,runId'||typeof f.head!=='string'||!/^[0-9a-f]{40}$/.test(f.head)||!Number.isSafeInteger(f.runId)||f.runId<1)throw Error('invalid final evidence');
 for(const [v,n] of [[f.lifecycleCases,6],[f.dashboardCases,5]])if(v!==null&&(!Number.isSafeInteger(v)||v<0||v>n))throw Error('invalid final counts');
 const same=f.head===base.engineering.testedHead&&f.runId===base.engineering.ci.foundationRunId;
 const accepted=base.engineering.state==='offline-accepted'&&same&&f.lifecycleCases===6&&f.dashboardCases===5&&base.development.tgs002.addressed===10;
 const counts=base.engineering.internalCases;
 return {...base,contract:'ske-dashboard-v3',engineering:{...base.engineering,state:accepted?'offline-accepted':'not-certified',internalCases:{passed:counts.passed+(same?(f.lifecycleCases??0)+(f.dashboardCases??0):0),total:counts.total+11,unknown:counts.unknown+(same?(f.lifecycleCases===null?6:0)+(f.dashboardCases===null?5:0):11)},finalAcceptance:{...f,exactHeadAndRun:same}},productionState:'HOLD'};
}
