import test from 'node:test';
import assert from 'node:assert/strict';
import {assertVeteranCareRestoreCIEnvironment,assertVeteranCareRestoreDatabaseName} from '../onboarding/verify-veteran-care-isolated-restore-v1.mjs';
// Synthetic guard tests only. No database or restore runner invoked.
const cases=[
  [
    "synthetic CI accepted",
    {
      "CI": "true",
      "GITHUB_ACTIONS": "true",
      "FOUNDATION_VC_SYNTHETIC_RESTORE": "1",
      "FOUNDATION_VC_POSTGRES_CONTAINER": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "PGHOST": "127.0.0.1",
      "PGPORT": "5432",
      "PGUSER": "postgres",
      "PGDATABASE": "postgres",
      "PGPASSWORD": "postgres"
    },
    true
  ],
  [
    "remote host rejected",
    {
      "CI": "true",
      "GITHUB_ACTIONS": "true",
      "FOUNDATION_VC_SYNTHETIC_RESTORE": "1",
      "FOUNDATION_VC_POSTGRES_CONTAINER": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "PGHOST": "synthetic.invalid",
      "PGPORT": "5432",
      "PGUSER": "postgres",
      "PGDATABASE": "postgres",
      "PGPASSWORD": "postgres"
    },
    false
  ],
  [
    "wrong database rejected",
    {
      "CI": "true",
      "GITHUB_ACTIONS": "true",
      "FOUNDATION_VC_SYNTHETIC_RESTORE": "1",
      "FOUNDATION_VC_POSTGRES_CONTAINER": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "PGHOST": "127.0.0.1",
      "PGPORT": "5432",
      "PGUSER": "postgres",
      "PGDATABASE": "production",
      "PGPASSWORD": "postgres"
    },
    false
  ],
  [
    "missing opt-in rejected",
    {
      "CI": "true",
      "GITHUB_ACTIONS": "true",
      "FOUNDATION_VC_SYNTHETIC_RESTORE": "0",
      "FOUNDATION_VC_POSTGRES_CONTAINER": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "PGHOST": "127.0.0.1",
      "PGPORT": "5432",
      "PGUSER": "postgres",
      "PGDATABASE": "postgres",
      "PGPASSWORD": "postgres"
    },
    false
  ],
  [
    "invalid container ID rejected",
    {
      "CI": "true",
      "GITHUB_ACTIONS": "true",
      "FOUNDATION_VC_SYNTHETIC_RESTORE": "1",
      "FOUNDATION_VC_POSTGRES_CONTAINER": "unknown",
      "PGHOST": "127.0.0.1",
      "PGPORT": "5432",
      "PGUSER": "postgres",
      "PGDATABASE": "postgres",
      "PGPASSWORD": "postgres"
    },
    false
  ],
  [
    "non-CI rejected",
    {
      "CI": "false",
      "GITHUB_ACTIONS": "true",
      "FOUNDATION_VC_SYNTHETIC_RESTORE": "1",
      "FOUNDATION_VC_POSTGRES_CONTAINER": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "PGHOST": "127.0.0.1",
      "PGPORT": "5432",
      "PGUSER": "postgres",
      "PGDATABASE": "postgres",
      "PGPASSWORD": "postgres"
    },
    false
  ],
  [
    "nonstandard port rejected",
    {
      "CI": "true",
      "GITHUB_ACTIONS": "true",
      "FOUNDATION_VC_SYNTHETIC_RESTORE": "1",
      "FOUNDATION_VC_POSTGRES_CONTAINER": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "PGHOST": "127.0.0.1",
      "PGPORT": "5433",
      "PGUSER": "postgres",
      "PGDATABASE": "postgres",
      "PGPASSWORD": "postgres"
    },
    false
  ],
  [
    "wrong role rejected",
    {
      "CI": "true",
      "GITHUB_ACTIONS": "true",
      "FOUNDATION_VC_SYNTHETIC_RESTORE": "1",
      "FOUNDATION_VC_POSTGRES_CONTAINER": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "PGHOST": "127.0.0.1",
      "PGPORT": "5432",
      "PGUSER": "other",
      "PGDATABASE": "postgres",
      "PGPASSWORD": "postgres"
    },
    false
  ]
];
const names=[
  [
    "generated source",
    "vc_restore_source_aaaaaaaaaaaaaaaaaaaaaaaa",
    true
  ],
  [
    "generated target",
    "vc_restore_target_bbbbbbbbbbbbbbbbbbbbbbbb",
    true
  ],
  [
    "production name refused",
    "postgres",
    false
  ],
  [
    "arbitrary name refused",
    "vc_restore_target_other",
    false
  ]
];
for(const [name,value,want] of cases)test(name,()=>{if(want)assert.doesNotThrow(()=>assertVeteranCareRestoreCIEnvironment(value));else assert.throws(()=>assertVeteranCareRestoreCIEnvironment(value));});
for(const [name,value,want] of names)test(name,()=>{if(want)assert.equal(assertVeteranCareRestoreDatabaseName(value),value);else assert.throws(()=>assertVeteranCareRestoreDatabaseName(value));});
