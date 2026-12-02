// Diagnostic only: never modifies canonical health or thresholds. Inputs use UTC epoch milliseconds, exact unique probe identity; only synthetic fixtures below.
import test from 'node:test';
import assert from 'node:assert/strict';
export function assessProbeTiming(rows) {
  if (!Array.isArray(rows) || rows.length===0) return {state:"unknown",reason:"missing-samples",readinessChanged:false};
  const ids=new Set();let mismatches=0,slow=0,invalid=0;const durations=[],harvest=[];
  for(const r of rows){
    const {id,queuedMs,responseMs,recordedMs,roundtripMs}=r??{};
    if(typeof id!=="string"||!id||ids.has(id)||![queuedMs,responseMs,recordedMs,roundtripMs].every(Number.isFinite)||responseMs<queuedMs||recordedMs<responseMs||roundtripMs<0){invalid++;continue;}
    ids.add(id);
    const elapsed=responseMs-queuedMs;
    if(Math.abs(roundtripMs-elapsed)>1)mismatches++;
    if(roundtripMs>=5000)slow++;
    durations.push(roundtripMs);harvest.push(recordedMs-responseMs);
  }
  if(invalid||mismatches)return {state:"review",invalid,mismatches,readinessChanged:false};
  durations.sort((a,b)=>a-b);const ix=(durations.length-1)*.95,lo=Math.floor(ix),hi=Math.ceil(ix);
  return {state:"diagnostic-only",samples:durations.length,atLeastFiveSeconds:slow,p95Ms:durations[lo]+(durations[hi]-durations[lo])*(ix-lo),averageHarvestDelayMs:harvest.reduce((a,b)=>a+b,0)/harvest.length,readinessChanged:false};
}
const checks = [
  [
    "harvest delay excluded from latency",
    [
      {
        "id": "synthetic-1",
        "queuedMs": 1000,
        "responseMs": 6000,
        "recordedMs": 66000,
        "roundtripMs": 5000
      }
    ],
    {
      "state": "diagnostic-only",
      "samples": 1,
      "atLeastFiveSeconds": 1,
      "p95Ms": 5000,
      "averageHarvestDelayMs": 60000,
      "readinessChanged": false
    }
  ],
  [
    "timestamp mismatch retained",
    [
      {
        "id": "synthetic-1",
        "queuedMs": 1000,
        "responseMs": 6000,
        "recordedMs": 66000,
        "roundtripMs": 4000
      }
    ],
    {
      "state": "review",
      "invalid": 0,
      "mismatches": 1,
      "readinessChanged": false
    }
  ],
  [
    "clock inversion rejected",
    [
      {
        "id": "synthetic-1",
        "queuedMs": 1000,
        "responseMs": 999,
        "recordedMs": 66000,
        "roundtripMs": 5000
      }
    ],
    {
      "state": "review",
      "invalid": 1,
      "mismatches": 0,
      "readinessChanged": false
    }
  ],
  [
    "duplicate sample rejected",
    [
      {
        "id": "synthetic-1",
        "queuedMs": 1000,
        "responseMs": 6000,
        "recordedMs": 66000,
        "roundtripMs": 5000
      },
      {
        "id": "synthetic-1",
        "queuedMs": 1000,
        "responseMs": 6000,
        "recordedMs": 66000,
        "roundtripMs": 5000
      }
    ],
    {
      "state": "review",
      "invalid": 1,
      "mismatches": 0,
      "readinessChanged": false
    }
  ],
  [
    "empty evidence unknown",
    [],
    {
      "state": "unknown",
      "reason": "missing-samples",
      "readinessChanged": false
    }
  ],
  [
    "invalid numeric values rejected",
    [
      {
        "id": "synthetic-1",
        "queuedMs": 1000,
        "responseMs": 6000,
        "recordedMs": 66000,
        "roundtripMs": null
      }
    ],
    {
      "state": "review",
      "invalid": 1,
      "mismatches": 0,
      "readinessChanged": false
    }
  ],
  [
    "p95 uses linear interpolation",
    [
      {
        "id": "a",
        "queuedMs": 1000,
        "responseMs": 1100,
        "recordedMs": 66000,
        "roundtripMs": 100
      },
      {
        "id": "b",
        "queuedMs": 1000,
        "responseMs": 6100,
        "recordedMs": 66000,
        "roundtripMs": 5100
      }
    ],
    {
      "state": "diagnostic-only",
      "samples": 2,
      "atLeastFiveSeconds": 1,
      "p95Ms": 4850,
      "averageHarvestDelayMs": 62400,
      "readinessChanged": false
    }
  ]
];
for(const [name,rows,want] of checks) test(name,()=>assert.deepEqual(assessProbeTiming(rows),want));
