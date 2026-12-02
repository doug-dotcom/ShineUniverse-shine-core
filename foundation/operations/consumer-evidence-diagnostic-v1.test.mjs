import test from 'node:test';
import assert from 'node:assert/strict';
// Offline evidence diagnostic only. Never used as runtime authority or release admission.
export function assessConsumerEvidence(input,now){
 const unknown=reason=>({state:"unknown",reason,authorityGranted:false,releaseApproved:false});
 if(!input||typeof input!=="object"||!Number.isFinite(now)||typeof input.appId!=="string"||!/^shine\.[a-z0-9][a-z0-9-]*$/.test(input.appId))return unknown("invalid-evidence");
 if(!Array.isArray(input.registrations)||!Array.isArray(input.deployments)||!Array.isArray(input.acceptance))return unknown("missing-inventory");
 const regs=input.registrations.filter(r=>r?.appId===input.appId);
 if(regs.length!==1)return unknown(regs.length?"duplicate-registration":"unregistered");
 const reg=regs[0];if(reg.status!=="active"||reg.credentialActive!==true)return {state:"blocked",reason:"registration-or-credential-inactive",authorityGranted:false,releaseApproved:false};
 const deps=input.deployments.filter(r=>r?.appId===input.appId);
 if(deps.length!==1)return unknown(deps.length?"duplicate-deployment":"deployment-unverified");
 const dep=deps[0];if(typeof dep.commit!=="string"||!/^[a-f0-9]{40}$/.test(dep.commit)||!Number.isFinite(dep.observedAt)||!Number.isFinite(dep.validUntil)||dep.observedAt>now||dep.validUntil<=now||dep.validUntil<=dep.observedAt)return unknown("stale-or-invalid-deployment");
 const proof=input.acceptance.filter(r=>r?.appId===input.appId&&r.commit===dep.commit);
 if(proof.length!==1)return unknown(proof.length?"duplicate-acceptance":"exact-release-acceptance-missing");
 const a=proof[0];if(!Number.isFinite(a.observedAt)||!Number.isFinite(a.validUntil)||a.observedAt>now||a.validUntil<=now||a.validUntil<=a.observedAt)return unknown("stale-or-invalid-acceptance");
 if(a.authenticated!==true||a.ownerIsolation!==true||a.revocationDenied!==true||a.syntheticOnly!==true)return {state:"blocked",reason:"acceptance-incomplete",authorityGranted:false,releaseApproved:false};
 return {state:"evidence-complete",reason:"review-required",authorityGranted:false,releaseApproved:false};
}
const cases=[
  [
    "complete evidence",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "evidence-complete"
  ],
  [
    "missing registry",
    {
      "appId": "shine.synthetic",
      "registrations": [],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "duplicate registration",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        },
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "inactive credential",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": false
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "blocked"
  ],
  [
    "wrong app deployment",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.other",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "stale deployment",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1000
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "duplicate deployment",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        },
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "wrong commit",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "stale proof",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1000,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "future proof",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 1001,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "duplicate proof",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        },
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "unknown"
  ],
  [
    "missing owner isolation",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": false,
          "revocationDenied": true,
          "syntheticOnly": true
        }
      ]
    },
    "blocked"
  ],
  [
    "missing revocation proof",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 950,
          "validUntil": 1050,
          "authenticated": true,
          "ownerIsolation": true,
          "revocationDenied": false,
          "syntheticOnly": true
        }
      ]
    },
    "blocked"
  ],
  [
    "health only",
    {
      "appId": "shine.synthetic",
      "registrations": [
        {
          "appId": "shine.synthetic",
          "status": "active",
          "credentialActive": true
        }
      ],
      "deployments": [
        {
          "appId": "shine.synthetic",
          "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "observedAt": 900,
          "validUntil": 1100
        }
      ],
      "acceptance": []
    },
    "unknown"
  ]
];
for(const [name,input,want] of cases)test(name,()=>{const r=assessConsumerEvidence(input,1000);assert.equal(r.state,want);assert.equal(r.authorityGranted,false);assert.equal(r.releaseApproved,false);});
