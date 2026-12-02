import test from 'node:test';
import assert from 'node:assert/strict';
// Source-only diagnostic. It does not grant authority or change release gates.
export function comparePurposeMaps(contract,sql){
 const documented=contract?.allowedPurposes;
 if(!documented||typeof documented!=="object"||Array.isArray(documented)||typeof sql!=="string")return {state:"unknown",missing:[],unexpected:[],authorityChanged:false};
 const section=sql.match(/v_allowed\s*:=\s*case\s+p_audience([\s\S]*?)\belse\s+false\s+end\s*;/i);
 if(!section)return {state:"unknown",missing:[],unexpected:[],authorityChanged:false};
 const map={};let leftover=section[1];
 const pattern=/when\s+'([^']+)'\s+then\s+p_operation\s*(?:=\s*'([^']+)'|in\s*\(([^)]*)\))/gi;
 for(const m of section[1].matchAll(pattern)){
   if(Object.hasOwn(map,m[1]))return {state:"unknown",missing:[],unexpected:[],authorityChanged:false};
   const operations=m[2]?[m[2]]:[...m[3].matchAll(/'([^']+)'/g)].map(x=>x[1]);
   if(!operations.length||(!m[2]&&m[3].replace(/'[^']+'/g,"").replace(/[\s,]/g,"")))return {state:"unknown",missing:[],unexpected:[],authorityChanged:false};
   map[m[1]]=operations;leftover=leftover.replace(m[0],"");
 }
 if(leftover.trim()||!Object.keys(map).length||Object.values(documented).some(v=>!Array.isArray(v)||!v.length||v.some(x=>typeof x!=="string")))return {state:"unknown",missing:[],unexpected:[],authorityChanged:false};
 const pairs=o=>Object.entries(o).flatMap(([a,ops])=>ops.map(op=>`${a}/${op}`)).sort();
 const d=pairs(documented),r=pairs(map);const missing=r.filter(x=>!d.includes(x)),unexpected=d.filter(x=>!r.includes(x));
 return {state:missing.length||unexpected.length?"drift":"aligned",missing,unexpected,authorityChanged:false};
}
const scenarios=[
  [
    "exact equality",
    {
      "allowedPurposes": {
        "a": [
          "one"
        ],
        "b": [
          "two",
          "three"
        ]
      }
    },
    "v_allowed := case p_audience when 'a' then p_operation='one' when 'b' then p_operation in ('two','three') else false end;",
    "aligned",
    0,
    0
  ],
  [
    "missing documentation",
    {
      "allowedPurposes": {
        "a": [
          "one"
        ]
      }
    },
    "v_allowed := case p_audience when 'a' then p_operation='one' when 'b' then p_operation in ('two','three') else false end;",
    "drift",
    2,
    0
  ],
  [
    "unexpected documentation",
    {
      "allowedPurposes": {
        "a": [
          "one",
          "extra"
        ],
        "b": [
          "two",
          "three"
        ]
      }
    },
    "v_allowed := case p_audience when 'a' then p_operation='one' when 'b' then p_operation in ('two','three') else false end;",
    "drift",
    0,
    1
  ],
  [
    "unsupported SQL shape",
    {
      "allowedPurposes": {
        "a": [
          "one"
        ]
      }
    },
    "select 1",
    "unknown",
    0,
    0
  ],
  [
    "duplicate audience",
    {
      "allowedPurposes": {
        "a": [
          "one"
        ]
      }
    },
    "v_allowed := case p_audience when 'a' then p_operation='one' when 'a' then p_operation='two' else false end;",
    "unknown",
    0,
    0
  ],
  [
    "unparsed expression",
    {
      "allowedPurposes": {
        "a": [
          "one"
        ]
      }
    },
    "v_allowed := case p_audience when 'a' then true else false end;",
    "unknown",
    0,
    0
  ]
];
for(const [name,c,s,state,m,u] of scenarios)test(name,()=>{const a=comparePurposeMaps(c,s);assert.equal(a.state,state);assert.equal(a.missing.length,m);assert.equal(a.unexpected.length,u);assert.equal(a.authorityChanged,false);});
