import {execFileSync} from 'node:child_process';
import {createVerificationEngine,canonicalDigest} from './verification-v1.mjs';
import {sealSyntheticTransfer,verifySyntheticTransfer} from './transfer-integrity-v1.mjs';
import {generateKeyPairSync} from 'node:crypto';
// Only invoked by existing disposable PostgreSQL CI service after candidate schema installation.
// Require explicit opt-in and loopback database, reject accidental hosted invocation.
if(process.env.SKE_DISPOSABLE_POSTGRES!=='1'||process.env.PGHOST!=='localhost'||process.env.PGDATABASE!=='postgres'||process.env.PGUSER!=='postgres')throw Error('disposable PostgreSQL required');
const literal=s=>"'"+s.replaceAll("'","''")+"'";
const query=sql=>execFileSync('psql',['-X','-qAt','-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8',maxBuffer:1024*1024,timeout:10000}).trimEnd();
const {privateKey,publicKey}=generateKeyPairSync('ed25519'),scope={app:'doom',generation:1,keyId:'parity-fixture'};
for(const [i,summary] of ['Fictional knowledge','Unicode café 🌱 and "quotes"','Line one\nLine two; backslash \\ and apostrophe \''].entries()){
 const claims=[{proposition:'Fictional assertion '+i,locator:'line "1"',uncertainty:'Synthetic only',sourceUri:'https://example.invalid/source',rightsId:'00000000-0000-4000-8000-000000000006',proofHash:'f'.repeat(64)}];
 if(i===2)claims.push({...claims[0],proposition:'Second assertion',locator:'line 2'});
 const candidate={canonicalKey:'science:fixture-'+i+':en-AU:global:general',domain:'science',locale:'en-AU',jurisdiction:'global',context:'general',summary,claims,attribution:'Fixture credit',state:'proposed',verified:false,publishable:false,synthetic:true};
 const engine=createVerificationEngine({readStaged:()=>({jobState:'staged',author:'ske-synthetic-ingest',candidate}),rights:new Map(),evidence:new Map(),reviewers:new Map(),clock:()=>1000});
 const record=engine.register('fixture-'+i);
 const c=record.candidate;
 const args=[c.canonicalKey,c.domain,c.locale,c.jurisdiction,c.context,c.summary,JSON.stringify(c.claims),c.attribution].map(literal);
 args[6]+='::jsonb';
 const sql='select knowledge.canonical_candidate_json('+args.join(',')+');';
 const json=query(sql);
 if(json!==JSON.stringify(c)||canonicalDigest(json)!==record.contentHash)throw Error('canonical byte parity failure '+i);
 const digest=query("select encode(sha256(convert_to(knowledge.canonical_candidate_json("+args.join(',')+"),'UTF8')),'hex');");
 if(digest!==record.contentHash)throw Error('SQL SHA-256 mismatch '+i);
 const payload={canonicalKey:c.canonicalKey,revisionId:record.id,contentHash:digest,evidenceHash:'a'.repeat(64),summary:c.summary,claims:c.claims,attribution:c.attribution,validUntil:2000,synthetic:true,publishable:false};
 const signed=sealSyntheticTransfer(payload,scope,privateKey);
 if(!verifySyntheticTransfer(signed,scope,publicKey))throw Error('signed transfer parity '+i);
 console.log('SKE canonical byte/hash/transfer parity case '+(i+1)+' PASS');
}
console.log('SKE-TGS-002 GO 02 parity: 3/3 PASS');
