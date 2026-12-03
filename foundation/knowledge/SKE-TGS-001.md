# SKE-TGS-001 — Operation Shine Knowledge Engine
Date: 2026-12-02 (Brisbane). Owner: Shine Foundation. First consumer: Doom. Status: GO 01 audit candidate; no production authority.
## Mission
To discover, understand, verify, preserve and connect knowledge, transforming information into trusted, reusable intelligence that empowers every application within the Shine Universe.
WHY: Accumulate verified knowledge rather than unnecessarily rediscovering it; inspire curiosity and improve collective understanding.
WHAT: A continuously evolving shared knowledge infrastructure owned by Foundation, with a long-term ambition of one million verified canonical records (not generated cards or a sprint quota).
HOW: Discover, understand, verify, retain, connect, apply and evolve; Foundation owns storage and access, Shine AI provides bounded reasoning, Green provides reviewed reuse and efficiency, Defence protects release and access boundaries, applications consume approved material independently.
Principles: curiosity, integrity, understanding, retention, connection, efficiency, responsibility.
Motto: Discover. Understand. Retain. Connect. Share. Evolve.
## GO 01 evidence receipt
- Repository: doug-dotcom/ShineUniverse-shine-core; canonical Foundation code under foundation/. Existing gateway design: foundation/layers/layer-005-foundation-gateway.md (verified file read); transport identity, registered scope, Defence veto, audit and fail-closed/minimal response. Existing Foundation and Defence PR workflows inspected. No changes to these contracts.
- Foundation database sjpxqeyewahraxvidvcc: read-only metadata query on 2026-12-02 returned PostgreSQL 17.6, 2,595,638,419 database bytes; 228 Foundation, 82 public and 15 universe tables reported RLS enabled (325/325 in aggregate query). RLS enabled is not proof of safe grants or policies. No knowledge schema or vector extension observed. Existing public Veteran Care table definitions and veteran_care_private schema present; no records read. Existing app registry, capability tickets, gateway operation policies/audit, service registry and Defence evidence tables provide reuse candidates. Universe dataset/source/relationship registry and epistemic/provenance tables need compatibility review; no assumption that these are a knowledge store.
- Shine AI docs/app-onboarding.md verified: signed server identities, private default, budget/token limits, bounded response verification. Green docs/RESPONSE-REUSE-PLAN.md and README search evidence: reviewed exact-match public reuse, no blanket semantic acceptance. Existing Green association/transfer branch not audited in full.
- Doom repository doug-dotcom/Shine-Doom-Scroll-: docs/integration-recall.md, docs/integration-connections.md and README search excerpts show source notes, learning and cross-domain association. Doom Supabase qgryvndosnsiseescqvm metadata shows 10 tables in doom_pro_internal; actual Micro Learning 5000 staging inventory and active development branch not yet reconciled. Main README counts are historical, not live inventory. No content or private records read.
- Proposed dedicated non-exposed knowledge schema in existing Foundation project; separate bounded roles and gateway-only access, never share privileged credentials or allow joins into private app schemas. No automatic import of personal notes or historical app content. Canonical knowledge separate from derived cards, evidence, rights and publication receipts. Quarantine missing rights, unverified, disputed or stale claims. Published snapshots remain usable independently subject to revocation/rights correction policies.
- Capacity is not established: current disk allocation/free space, compute headroom, index size, backup/restore and load impact need measurement. Illustrative one million concepts at 2–8 KiB each = ~2–8 GB raw before evidence, versions, indexes and derived content. Embeddings optional, deferred pending capacity and cost proof. No live migrations or paid calls.
## TGS manifest and acceptance gates
| GO | Deliverable | Required acceptance |
|---|---|---|
| 01 | Charter, read-only audit, branch, manifest | Evidence and gaps recorded; no production change; exact-head CI status reported |
| 02 | Architecture and governance | Threat model, ownership, classification, contracts, denial and revocation lifecycle; no private-data path |
| 03 | Schema migration candidate | Offline PostgreSQL tests for constraints, RLS/grants and cross-schema denial; rollback plan |
| 04 | Source/licence registry | Commercial-use, attribution, permission expiry, unknown-rights quarantine fixtures |
| 05 | Acquisition pipeline | Offline synthetic job, dedupe, idempotency, retry, budget and failure recovery |
| 06 | Verification | Evidence/claim links, contradictions, freshness, uncertainty and quarantine; cannot self-approve |
| 07 | Green integration | Reviewed reuse, exact context match, semantic suggestions not proof, no private transfer, bounded budget |
| 08 | Graph/retrieval | Authorised query contract, bounded retrieval, provenance and isolation tests |
| 09 | Doom consumer | Synthetic export/import, idempotency, rights correction, offline published snapshot, no live publishing |
| 10 | Integrated acceptance | Exact-head CI, synthetic negative/positive journey, measured capacity or explicit gaps, cost model, handover and release hold |
## Controls
Development branch only; no merge, deployment, production writes, migrations, additional infrastructure, paid AI/embeddings, new costs, real private records or external data transmission. Existing release and Defence holds unchanged. Each GO records exact commit, tests run, results, limitations, approvals and next-stage readiness; missing evidence is not a pass. No unrestricted scraping. Source content is untrusted. Treat high-stakes content separately; no clinical or financial decision authority.
## Titan 1 / outstanding
Confirm current disk/compute allocation and peak utilisation; review Data API exposed schema configuration and actual effective roles/grants; run isolated local Postgres capacity and denial tests before any promotion. Reconcile current Green/Shine AI branches and Doom staging receipts during GO 02/09. Verify exact-head CI; no release certification inferred. GO 02 may proceed as design-only with these holds retained.
