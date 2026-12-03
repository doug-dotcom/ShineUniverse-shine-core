// Commercial offer candidate; not a Stripe price or an activated entitlement.
export const DOOM_PLANS=Object.freeze({
 lite:Object.freeze({monthlyAudCents:0,aiQuestions:0,memory:false}),
 pro:Object.freeze({monthlyAudCents:499,aiQuestions:300,memory:true}),
 pro_plus:Object.freeze({monthlyAudCents:999,aiQuestions:null,memory:true})
});
export const isPaidPlan=plan=>plan==='pro'||plan==='pro_plus';
// A Plus snapshot is recognised only when the server-side rollout is approved.
// The current reservation ledger is intentionally not an unlimited allowance.
export const isEnabledPaidPlan=(plan,plusEnabled=false)=>plan==='pro'||(plan==='pro_plus'&&plusEnabled===true);
