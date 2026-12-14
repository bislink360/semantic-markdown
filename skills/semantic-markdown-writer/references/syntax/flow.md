# Semantic Data-Flow & Enterprise Architecture DSL (`flow`)

Use ```` ```flow ```` fenced blocks (optionally wrapped in `:::figure{#fig-id} Caption`) for system topology, service/data-flow pipelines, C4 multi-layer architectures, security/PII lineage, resilience reviews, and FinOps architecture diagrams. Keep ```` ```mermaid ```` for sequence diagrams, state machines, ER diagrams, class hierarchies, and Gantt charts.

Every ```` ```flow ```` block validates in `smd validate`, links directly into `DocumentGraph` (`F12`, `F2` rename, `smd query --follow`), renders an interactive zoomable explorer in HTML/VS Code preview, and transpiles automatically to valid GitHub ```` ```mermaid ```` on `smd export --to md`.

## Minimal & Multi-Layer Syntax (`a.b.c` Automatic Edge Roll-Up)

```flow title="Order & Stream Pipeline"
lens zone
direction lr
zoom 2

phase as-is  "Current (As-Is)"
phase target "Target State"

boundary dmz "Edge DMZ"         {lens=zone cidr="10.0.1.0/24" trust=dmz region=eu-gdpr color=amber}
boundary vpc "Private Data VPC" {lens=zone cidr="10.20.0.0/16" trust=restricted region=eu-gdpr egress-cost="$0.02/GB" decision=#D1 color=blue}

gw    "Edge API Gateway"   {kind=gateway tech="Envoy" stage=ingest zone=dmz owner=@team-edge tier=0 ha=active-active api=#ingest-api}
kafka "Event Stream Bus"   {kind=bus tech="Kafka" stage=ingest zone=vpc owner=@team-stream tier=0 ha=multi-az rpo="0s" rto="2m" retention="7d" cost="$4800/mo"}
flink "Stream Processor"   {kind=compute tech="Flink" stage=process zone=vpc owner=@team-data tier=1 cost="$3600/mo"}
lake  "Lakehouse"          {kind=lakehouse tech="Iceberg" stage=serve zone=vpc owner=@team-bi tier=2 retention="7y"}

# Zoomable L3 internals (flat dot-paths `parent.child` — no nested braces!)
gw.post      "POST /events"     {kind=endpoint api=#ingest-api}
kafka.orders "orders.events.v2" {kind=topic partitions=24 schema=#OrderEvent}
flink.masker "pii-tokenizer"    {kind=operator transforms=mask-pii}
lake.gold    "gold.orders_7y"   {kind=table retention="7y"}

# Declare edges ONCE at the most specific leaf — rolled up automatically when zoomed out!
gw.post      -> kafka.orders "Avro + mTLS"  {mode=async data=pii auth=mtls schema=#OrderEvent compat=backward delivery=at-least-once idempotent=true throughput="95 MB/s"}
kafka.orders -> flink.masker "Stream Read"  {mode=stream data=pii delivery=exactly-once}
flink.masker -> lake.gold    "Parquet ACID" {mode=stream data=masked transforms=mask-pii delivery=exactly-once}
```

- **Multi-layer zoom (`a.b.c`)**: Dot-paths (`platform`, `platform.kafka`, `platform.kafka.orders`) nest arbitrarily deep (`L1 → LN`). Edges targeting deep children (`gw.post -> kafka.orders`) automatically roll up to visible ancestors (`gw -> kafka`) at higher zoom levels while badging containers with **`⊕ N`**.
- **Cross-file drill-down (`drill=`)**: Large multi-team specs link executive diagrams to team files with `drill=checkout/flow.smd#l2` (validated for file/anchor existence and `flow/drill-cycle` loops).

## Statement Forms

1. **Directives**:
   - `lens <zone|owner|domain|region|stage|lifecycle|none>`
   - `direction <lr|tb>`
   - `zoom <1..9>`
   - `stage <id> ["<Title>"]`
   - `phase <id> ["<Title>"]`
2. **Boundaries**: `boundary <id> "<Label>" [{lens=zone trust=untrusted|dmz|private|restricted cidr="…" region="…" egress-cost="$0.02/GB" color=blue decision=#D1 runbook=ops.smd#rb}]`
3. **Component Nodes**: `[node] <a.b.c> "<Label>" [{attrs}]`
4. **Directed Edges**: `<from.path> (->|-->|<->|-.>|-.->) <to.path> ["<Label>"] [{attrs}]` (`-.>` defaults to `mode=async`; `<->` is bidirectional).

## 58 Vendor-Independent `kind=` Archetypes

**Always use vendor-neutral nouns for `kind=`** and place cloud/OSS product names in `tech="…"`. (`smd validate --fix` auto-rewrites `kind=s3` → `kind=object-store tech="S3"` via `flow/vendor-kind`.)

- **Databases & Stores (7)**: `db`, `nosql`, `graph`, `timeseries`, `cache`, `lakehouse`, `vector`
- **Storage Tiers (4)**: `object-store` (S3/GCS/Blob), `file-storage` (NAS/NFS/EFS), `block-storage` (SAN/EBS/PVC), `archive` (WORM/Glacier)
- **Messaging & Data Integration (5)**: `queue`, `bus`, `dlq`, `etl`, `catalog`
- **Compute & Infra Substrates (7)**: `service` *(default)*, `function`, `compute`, `worker`, `container`, `vm`, `gpu`
- **Actors, Clients & Functional SaaS (7)**: `actor`, `client`, `mobile`, `iot`, `external`, `notify`, `payment`
- **Edge, Network & Security/Vault (13)**: `dns`, `cdn`, `lb`, `gateway`, `vpn`, `proxy`, `mesh`, `firewall`, `idp`, `policy`, `secrets` (Vault), `kms`, `pki`
- **AI, Analytics, Logs & Ops (9)**: `ai`, `analytics`, `logs`, `metrics`, `traces`, `alerting`, `siem`, `registry`, `cicd`
- **Zoomed Sub-Resources (6)**: `topic`, `consumer`, `table`, `endpoint`, `operator`, `shard`

## Enterprise Architecture Attributes & Policy Lints

- **Grouping Lenses (node)**: `stage`, `zone`, `owner`, `domain`, `region` (`eu-gdpr`, `us-east`, `apac`, `global`).
- **Compliance & PII (Pillar 1)**: edge/node `data` (`public` · `internal` · `confidential` · `restricted` · `pii` · `pci` · `masked`), `transforms` (`mask-pii` · `tokenize` · `encrypt` · `anonymize` · `aggregate`), node `retention` (`"7d"`, `"7y"`). Checked by `flow/unmasked-pii` and `flow/residency-violation`.
- **Resilience & DR (Pillar 2)**: node `tier` (`0`–`3`), `ha` (`single-az` · `multi-az` · `multi-region` · `active-passive` · `active-active`), `rto`, `rpo`, `slo`; edge `resilience` (`circuit-breaker` · `cache-fallback` · `retry-backoff` · `bulkhead`), `fallback=true`. Checked by `flow/tier-inversion` and `flow/tier0-readiness` (live `tier=0` components need `rto=`, `runbook=`, and `rpo=` when stateful).
- **Coupling & Contracts (Pillar 3)**: edge `mode` (`sync` · `async` · `stream` · `batch` · `control`), `delivery` (`at-most-once` · `at-least-once` · `exactly-once`), `idempotent=true`, `compat` (`backward` · `forward` · `full` · `none`), `auth` (`mtls` · `oauth2` · `jwt` · `iam` · `api-key` · `none`), `throughput` (`"95 MB/s"`), `sla`.
- **Lifecycle Roadmap (Pillar 4)**: `lifecycle` (`live` · `transition` · `planned` · `deprecated`), `phase`, `sunset` (`"2027-Q2"`).
- **FinOps & Performance (Pillar 6)**: `cost` (`"$4800/mo"`), `p99` (`"18ms"`), `saturation` (`"81%"`), `partitions`, boundary `egress-cost` (`"$0.09/GB"`).
- **Governance & Drill Links (Pillar 7)**: `api`, `schema`, `decision`, `risk`, `requirement`, `constraint`, `runbook`, `drill` (`#id` or `path/to/doc.smd#id`).
- **Querying**: `smd query "flow[kind=secrets]" docs/`, `smd query "flow[data=pii][tier=0]" docs/`.
