/**
 * Semantic Data-Flow & Enterprise Architecture DSL (`flow`) vocabulary (spec v2 additive).
 *
 * Pure L0 leaf module: zero runtime dependencies, 100% vendor-independent component archetypes,
 * semantic traits, Mermaid fallback shape mapping, vendor-alias auto-fix table, and EA attribute enums.
 */

export type FlowMermaidShape =
  | 'cylinder'    // [("…")]
  | 'hexagon'     // {{"…"}}
  | 'asymmetric'  // >"…"]
  | 'subroutine'  // [["…"]]
  | 'stadium'     // (["…"])
  | 'rhombus'     // {"…"}
  | 'rect';       // ["…"]

export type FlowKindFamily =
  | 'data'
  | 'storage'
  | 'messaging'
  | 'compute'
  | 'actors'
  | 'network'
  | 'observability'
  | 'subresource';

export interface FlowKindTraits {
  /** Holds durable or replicated state (checked by `flow/tier0-readiness` for `rpo=` and retention pills). */
  readonly stateful?: boolean;
  /** Buffers asynchronous load and absorbs synchronous blast radius. */
  readonly buffered?: boolean;
  /** Valid DMZ / perimeter ingress gate for `trust=untrusted` -> `trust=restricted` flows. */
  readonly dmzGate?: boolean;
  /** Identity or authorization policy gate. */
  readonly authGate?: boolean;
  /** Secret vault, HSM/KMS, or PKI authority. */
  readonly cryptoGate?: boolean;
  /** Analytics, AI, external partner, or notification sink checked for unmasked `pii`/`pci`. */
  readonly complianceSink?: boolean;
  /** Human actor, client device, or edge entry origin/sink. */
  readonly perimeter?: boolean;
  /** Internal zoomed sub-resource (`a.b.c` L3+ leaf). */
  readonly subresource?: boolean;
}

export interface FlowKindSpec {
  readonly family: FlowKindFamily;
  readonly label: string;
  readonly mermaidShape: FlowMermaidShape;
  readonly traits: FlowKindTraits;
}

/**
 * All 58 vendor-independent component archetypes:
 * 52 primary L1/L2 archetypes + 6 zoomed L3+ sub-resource archetypes.
 */
export const FLOW_KIND_SPECS = {
  // 1. Databases & Stores (7)
  db: {
    family: 'data',
    label: 'Relational DB',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  nosql: {
    family: 'data',
    label: 'NoSQL / Key-Value Store',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  graph: {
    family: 'data',
    label: 'Graph Database',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  timeseries: {
    family: 'data',
    label: 'Time-Series Database',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  cache: {
    family: 'data',
    label: 'In-Memory Cache',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  lakehouse: {
    family: 'data',
    label: 'Analytical Lakehouse',
    mermaidShape: 'cylinder',
    traits: { stateful: true, complianceSink: true },
  },
  vector: {
    family: 'data',
    label: 'Vector / Search Index',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },

  // 2. Storage Tiers (4)
  'object-store': {
    family: 'storage',
    label: 'Object Store Bucket',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  'file-storage': {
    family: 'storage',
    label: 'Shared File / NAS Storage',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  'block-storage': {
    family: 'storage',
    label: 'Block Storage Volume',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  archive: {
    family: 'storage',
    label: 'Cold Backup / Archive',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },

  // 3. Messaging & Data Integration (5)
  queue: {
    family: 'messaging',
    label: 'Message Queue',
    mermaidShape: 'asymmetric',
    traits: { buffered: true },
  },
  bus: {
    family: 'messaging',
    label: 'Event Stream Bus',
    mermaidShape: 'hexagon',
    traits: { buffered: true, stateful: true },
  },
  dlq: {
    family: 'messaging',
    label: 'Dead-Letter Queue',
    mermaidShape: 'asymmetric',
    traits: { buffered: true, stateful: true },
  },
  etl: {
    family: 'messaging',
    label: 'CDC / ETL Pipeline',
    mermaidShape: 'subroutine',
    traits: {},
  },
  catalog: {
    family: 'messaging',
    label: 'Data Catalog & Lineage',
    mermaidShape: 'subroutine',
    traits: { stateful: true },
  },

  // 4. Compute & Infra Substrates (7)
  service: {
    family: 'compute',
    label: 'Service / API',
    mermaidShape: 'rect',
    traits: {},
  },
  function: {
    family: 'compute',
    label: 'Serverless Function',
    mermaidShape: 'rect',
    traits: {},
  },
  compute: {
    family: 'compute',
    label: 'Stream Processor',
    mermaidShape: 'subroutine',
    traits: { stateful: true },
  },
  worker: {
    family: 'compute',
    label: 'Batch / Background Worker',
    mermaidShape: 'subroutine',
    traits: {},
  },
  container: {
    family: 'compute',
    label: 'Container / Pod Workload',
    mermaidShape: 'rect',
    traits: {},
  },
  vm: {
    family: 'compute',
    label: 'Virtual Machine / Host',
    mermaidShape: 'rect',
    traits: {},
  },
  gpu: {
    family: 'compute',
    label: 'GPU / Accelerator Pool',
    mermaidShape: 'subroutine',
    traits: {},
  },

  // 5. Actors, Clients & Functional SaaS (7)
  actor: {
    family: 'actors',
    label: 'User / Actor',
    mermaidShape: 'stadium',
    traits: { perimeter: true },
  },
  client: {
    family: 'actors',
    label: 'Web / Desktop Client',
    mermaidShape: 'stadium',
    traits: { perimeter: true },
  },
  mobile: {
    family: 'actors',
    label: 'Mobile Application',
    mermaidShape: 'stadium',
    traits: { perimeter: true },
  },
  iot: {
    family: 'actors',
    label: 'IoT / Edge Device',
    mermaidShape: 'stadium',
    traits: { perimeter: true },
  },
  external: {
    family: 'actors',
    label: 'External Partner / SaaS',
    mermaidShape: 'stadium',
    traits: { perimeter: true, complianceSink: true },
  },
  notify: {
    family: 'actors',
    label: 'Notification Dispatcher',
    mermaidShape: 'stadium',
    traits: { complianceSink: true },
  },
  payment: {
    family: 'actors',
    label: 'Payment / Billing Gateway',
    mermaidShape: 'stadium',
    traits: { complianceSink: true },
  },

  // 6. Edge, Network & Security/Vault (13)
  dns: {
    family: 'network',
    label: 'DNS / Traffic Router',
    mermaidShape: 'stadium',
    traits: { perimeter: true, dmzGate: true },
  },
  cdn: {
    family: 'network',
    label: 'CDN / Edge Cache',
    mermaidShape: 'stadium',
    traits: { perimeter: true, dmzGate: true },
  },
  lb: {
    family: 'network',
    label: 'Load Balancer',
    mermaidShape: 'rhombus',
    traits: { dmzGate: true },
  },
  gateway: {
    family: 'network',
    label: 'API Gateway',
    mermaidShape: 'rhombus',
    traits: { dmzGate: true },
  },
  vpn: {
    family: 'network',
    label: 'VPN / Private Interconnect',
    mermaidShape: 'rhombus',
    traits: { dmzGate: true },
  },
  proxy: {
    family: 'network',
    label: 'NAT / Outbound Proxy',
    mermaidShape: 'rhombus',
    traits: { dmzGate: true },
  },
  mesh: {
    family: 'network',
    label: 'Service Mesh',
    mermaidShape: 'rhombus',
    traits: {},
  },
  firewall: {
    family: 'network',
    label: 'WAF / Network Firewall',
    mermaidShape: 'rhombus',
    traits: { dmzGate: true },
  },
  idp: {
    family: 'network',
    label: 'Identity Provider (IdP)',
    mermaidShape: 'rhombus',
    traits: { authGate: true },
  },
  policy: {
    family: 'network',
    label: 'Policy / AuthZ Engine',
    mermaidShape: 'rhombus',
    traits: { authGate: true },
  },
  secrets: {
    family: 'network',
    label: 'Secret & Credential Vault',
    mermaidShape: 'rhombus',
    traits: { stateful: true, cryptoGate: true },
  },
  kms: {
    family: 'network',
    label: 'HSM / KMS Key Service',
    mermaidShape: 'rhombus',
    traits: { stateful: true, cryptoGate: true },
  },
  pki: {
    family: 'network',
    label: 'PKI / Certificate Authority',
    mermaidShape: 'rhombus',
    traits: { stateful: true, cryptoGate: true },
  },

  // 7. AI, Analytics, Logs & Ops (9)
  ai: {
    family: 'observability',
    label: 'AI / LLM / Agent Runtime',
    mermaidShape: 'rect',
    traits: { complianceSink: true },
  },
  analytics: {
    family: 'observability',
    label: 'BI & Analytics Engine',
    mermaidShape: 'rect',
    traits: { complianceSink: true },
  },
  logs: {
    family: 'observability',
    label: 'Centralized Log Store',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  metrics: {
    family: 'observability',
    label: 'Metrics & Telemetry',
    mermaidShape: 'rect',
    traits: { stateful: true },
  },
  traces: {
    family: 'observability',
    label: 'Distributed Tracing / APM',
    mermaidShape: 'rect',
    traits: { stateful: true },
  },
  alerting: {
    family: 'observability',
    label: 'Alert Router & On-Call',
    mermaidShape: 'rect',
    traits: {},
  },
  siem: {
    family: 'observability',
    label: 'SIEM / Security Audit',
    mermaidShape: 'cylinder',
    traits: { stateful: true },
  },
  registry: {
    family: 'observability',
    label: 'Schema / Config Registry',
    mermaidShape: 'subroutine',
    traits: { stateful: true },
  },
  cicd: {
    family: 'observability',
    label: 'GitOps / CI-CD Pipeline',
    mermaidShape: 'subroutine',
    traits: {},
  },

  // 8. Sub-Resources (6)
  topic: {
    family: 'subresource',
    label: 'Stream Topic',
    mermaidShape: 'hexagon',
    traits: { subresource: true, buffered: true, stateful: true },
  },
  consumer: {
    family: 'subresource',
    label: 'Consumer Group',
    mermaidShape: 'subroutine',
    traits: { subresource: true },
  },
  table: {
    family: 'subresource',
    label: 'Table / Dataset',
    mermaidShape: 'cylinder',
    traits: { subresource: true, stateful: true },
  },
  endpoint: {
    family: 'subresource',
    label: 'API Endpoint / Route',
    mermaidShape: 'rect',
    traits: { subresource: true },
  },
  operator: {
    family: 'subresource',
    label: 'Stream / Compute Operator',
    mermaidShape: 'subroutine',
    traits: { subresource: true },
  },
  shard: {
    family: 'subresource',
    label: 'Partition / Shard',
    mermaidShape: 'cylinder',
    traits: { subresource: true, stateful: true },
  },
} as const satisfies Record<string, FlowKindSpec>;

export type FlowKind = keyof typeof FLOW_KIND_SPECS;

export const FLOW_KINDS: readonly FlowKind[] = Object.keys(FLOW_KIND_SPECS) as FlowKind[];

export const FLOW_PRIMARY_KINDS: readonly FlowKind[] = FLOW_KINDS.filter(
  (k) => !(FLOW_KIND_SPECS[k].traits as FlowKindTraits).subresource,
);

export const FLOW_SUBRESOURCE_KINDS: readonly FlowKind[] = FLOW_KINDS.filter(
  (k) => Boolean((FLOW_KIND_SPECS[k].traits as FlowKindTraits).subresource),
);

/**
 * Cloud/product brand names commonly typed on `kind=` mapped to their canonical vendor-independent `FlowKind`
 * and `tech="..."` display string for `flow/vendor-kind` `--fix` auto-devendoring.
 */
export const FLOW_VENDOR_ALIASES: Readonly<Record<string, { readonly kind: FlowKind; readonly tech: string }>> = {
  // Storage
  s3: { kind: 'object-store', tech: 'S3' },
  gcs: { kind: 'object-store', tech: 'GCS' },
  blob: { kind: 'object-store', tech: 'Blob Storage' },
  'azure-blob': { kind: 'object-store', tech: 'Azure Blob' },
  minio: { kind: 'object-store', tech: 'MinIO' },
  efs: { kind: 'file-storage', tech: 'EFS' },
  nas: { kind: 'file-storage', tech: 'NAS' },
  nfs: { kind: 'file-storage', tech: 'NFS' },
  smb: { kind: 'file-storage', tech: 'SMB' },
  'azure-files': { kind: 'file-storage', tech: 'Azure Files' },
  filestore: { kind: 'file-storage', tech: 'Filestore' },
  ebs: { kind: 'block-storage', tech: 'EBS' },
  san: { kind: 'block-storage', tech: 'SAN' },
  pvc: { kind: 'block-storage', tech: 'K8s PVC' },
  glacier: { kind: 'archive', tech: 'Glacier' },
  // Databases & Caches
  rds: { kind: 'db', tech: 'RDS' },
  postgres: { kind: 'db', tech: 'PostgreSQL' },
  postgresql: { kind: 'db', tech: 'PostgreSQL' },
  mysql: { kind: 'db', tech: 'MySQL' },
  oracle: { kind: 'db', tech: 'Oracle' },
  spanner: { kind: 'db', tech: 'Spanner' },
  aurora: { kind: 'db', tech: 'Aurora' },
  sqlserver: { kind: 'db', tech: 'SQL Server' },
  dynamodb: { kind: 'nosql', tech: 'DynamoDB' },
  mongodb: { kind: 'nosql', tech: 'MongoDB' },
  cassandra: { kind: 'nosql', tech: 'Cassandra' },
  cosmosdb: { kind: 'nosql', tech: 'Cosmos DB' },
  firestore: { kind: 'nosql', tech: 'Firestore' },
  neo4j: { kind: 'graph', tech: 'Neo4j' },
  neptune: { kind: 'graph', tech: 'Neptune' },
  clickhouse: { kind: 'timeseries', tech: 'ClickHouse' },
  influxdb: { kind: 'timeseries', tech: 'InfluxDB' },
  timescaledb: { kind: 'timeseries', tech: 'TimescaleDB' },
  redis: { kind: 'cache', tech: 'Redis' },
  valkey: { kind: 'cache', tech: 'Valkey' },
  memcached: { kind: 'cache', tech: 'Memcached' },
  elasticache: { kind: 'cache', tech: 'ElastiCache' },
  snowflake: { kind: 'lakehouse', tech: 'Snowflake' },
  bigquery: { kind: 'lakehouse', tech: 'BigQuery' },
  databricks: { kind: 'lakehouse', tech: 'Databricks' },
  redshift: { kind: 'lakehouse', tech: 'Redshift' },
  iceberg: { kind: 'lakehouse', tech: 'Iceberg' },
  pinecone: { kind: 'vector', tech: 'Pinecone' },
  qdrant: { kind: 'vector', tech: 'Qdrant' },
  milvus: { kind: 'vector', tech: 'Milvus' },
  weaviate: { kind: 'vector', tech: 'Weaviate' },
  opensearch: { kind: 'vector', tech: 'OpenSearch' },
  // Messaging & Data Integration
  sqs: { kind: 'queue', tech: 'SQS' },
  rabbitmq: { kind: 'queue', tech: 'RabbitMQ' },
  servicebus: { kind: 'queue', tech: 'Service Bus' },
  kafka: { kind: 'bus', tech: 'Kafka' },
  redpanda: { kind: 'bus', tech: 'Redpanda' },
  pulsar: { kind: 'bus', tech: 'Pulsar' },
  nats: { kind: 'bus', tech: 'NATS' },
  eventbridge: { kind: 'bus', tech: 'EventBridge' },
  pubsub: { kind: 'bus', tech: 'Pub/Sub' },
  kinesis: { kind: 'bus', tech: 'Kinesis' },
  debezium: { kind: 'etl', tech: 'Debezium' },
  airbyte: { kind: 'etl', tech: 'Airbyte' },
  fivetran: { kind: 'etl', tech: 'Fivetran' },
  glue: { kind: 'etl', tech: 'Glue' },
  // Compute & Infra
  lambda: { kind: 'function', tech: 'Lambda' },
  'cloud-functions': { kind: 'function', tech: 'Cloud Functions' },
  workers: { kind: 'function', tech: 'Workers' },
  flink: { kind: 'compute', tech: 'Flink' },
  spark: { kind: 'compute', tech: 'Spark' },
  airflow: { kind: 'worker', tech: 'Airflow' },
  temporal: { kind: 'worker', tech: 'Temporal' },
  sidekiq: { kind: 'worker', tech: 'Sidekiq' },
  docker: { kind: 'container', tech: 'Docker' },
  kubernetes: { kind: 'container', tech: 'Kubernetes' },
  k8s: { kind: 'container', tech: 'Kubernetes' },
  eks: { kind: 'container', tech: 'EKS' },
  aks: { kind: 'container', tech: 'AKS' },
  gke: { kind: 'container', tech: 'GKE' },
  ecs: { kind: 'container', tech: 'ECS' },
  fargate: { kind: 'container', tech: 'Fargate' },
  'cloud-run': { kind: 'container', tech: 'Cloud Run' },
  ec2: { kind: 'vm', tech: 'EC2' },
  // Security, Vault & Edge Network
  vault: { kind: 'secrets', tech: 'Vault' },
  openbao: { kind: 'secrets', tech: 'OpenBao' },
  'secrets-manager': { kind: 'secrets', tech: 'Secrets Manager' },
  'key-vault': { kind: 'secrets', tech: 'Key Vault' },
  okta: { kind: 'idp', tech: 'Okta' },
  auth0: { kind: 'idp', tech: 'Auth0' },
  keycloak: { kind: 'idp', tech: 'Keycloak' },
  entra: { kind: 'idp', tech: 'Entra ID' },
  cognito: { kind: 'idp', tech: 'Cognito' },
  opa: { kind: 'policy', tech: 'OPA' },
  cloudfront: { kind: 'cdn', tech: 'CloudFront' },
  cloudflare: { kind: 'cdn', tech: 'Cloudflare' },
  fastly: { kind: 'cdn', tech: 'Fastly' },
  route53: { kind: 'dns', tech: 'Route 53' },
  nginx: { kind: 'lb', tech: 'NGINX' },
  envoy: { kind: 'gateway', tech: 'Envoy' },
  kong: { kind: 'gateway', tech: 'Kong' },
  apigee: { kind: 'gateway', tech: 'Apigee' },
  waf: { kind: 'firewall', tech: 'WAF' },
  wireguard: { kind: 'vpn', tech: 'WireGuard' },
  istio: { kind: 'mesh', tech: 'Istio' },
  linkerd: { kind: 'mesh', tech: 'Linkerd' },
  // Observability, SIEM & SaaS
  cloudwatch: { kind: 'logs', tech: 'CloudWatch' },
  loki: { kind: 'logs', tech: 'Loki' },
  elk: { kind: 'logs', tech: 'ELK' },
  datadog: { kind: 'metrics', tech: 'Datadog' },
  prometheus: { kind: 'metrics', tech: 'Prometheus' },
  grafana: { kind: 'metrics', tech: 'Grafana' },
  jaeger: { kind: 'traces', tech: 'Jaeger' },
  tempo: { kind: 'traces', tech: 'Tempo' },
  zipkin: { kind: 'traces', tech: 'Zipkin' },
  pagerduty: { kind: 'alerting', tech: 'PagerDuty' },
  opsgenie: { kind: 'alerting', tech: 'Opsgenie' },
  alertmanager: { kind: 'alerting', tech: 'Alertmanager' },
  splunk: { kind: 'siem', tech: 'Splunk' },
  sentinel: { kind: 'siem', tech: 'Sentinel' },
  chronicle: { kind: 'siem', tech: 'Chronicle' },
  wazuh: { kind: 'siem', tech: 'Wazuh' },
  sns: { kind: 'notify', tech: 'SNS' },
  twilio: { kind: 'notify', tech: 'Twilio' },
  sendgrid: { kind: 'notify', tech: 'SendGrid' },
  stripe: { kind: 'payment', tech: 'Stripe' },
  argocd: { kind: 'cicd', tech: 'ArgoCD' },
  'github-actions': { kind: 'cicd', tech: 'GitHub Actions' },
};

export const FLOW_LENSES: readonly string[] = ['zone', 'owner', 'domain', 'region', 'stage', 'lifecycle', 'none'];
export const FLOW_DIRECTIONS: readonly string[] = ['lr', 'tb'];
export const FLOW_TRUST_LEVELS: readonly string[] = ['untrusted', 'dmz', 'private', 'restricted'];
export const FLOW_MODES: readonly string[] = ['sync', 'async', 'stream', 'batch', 'control'];
export const FLOW_DELIVERIES: readonly string[] = ['at-most-once', 'at-least-once', 'exactly-once'];
export const FLOW_RESILIENCE_MODES: readonly string[] = ['circuit-breaker', 'cache-fallback', 'retry-backoff', 'bulkhead'];
export const FLOW_BOOLEANS: readonly string[] = ['true', 'false'];
export const FLOW_DATA_CLASSES: readonly string[] = ['public', 'internal', 'confidential', 'restricted', 'pii', 'pci', 'masked'];
export const FLOW_TRANSFORMS: readonly string[] = ['mask-pii', 'tokenize', 'encrypt', 'anonymize', 'aggregate'];
export const FLOW_COMPAT_MODES: readonly string[] = ['backward', 'forward', 'full', 'none'];
export const FLOW_AUTH_MODES: readonly string[] = ['mtls', 'oauth2', 'jwt', 'iam', 'api-key', 'none'];
export const FLOW_TIERS: readonly string[] = ['0', '1', '2', '3'];
export const FLOW_HA_MODES: readonly string[] = ['single-az', 'multi-az', 'multi-region', 'active-passive', 'active-active'];
export const FLOW_LIFECYCLES: readonly string[] = ['live', 'transition', 'planned', 'deprecated'];
export const FLOW_ARROWS: readonly string[] = ['->', '-->', '<->', '-.>', '-.->'];

/** Attributes inside `flow` statements that reference `.smd` block IDs (`#id`, `id`, or `file.smd#id`). */
export const FLOW_REF_ATTRS: readonly string[] = [
  'api', 'schema', 'decision', 'risk', 'requirement', 'constraint', 'runbook', 'drill',
];

export const FLOW_BOUNDARY_ATTRS: readonly string[] = [
  'lens', 'trust', 'cidr', 'region', 'owner', 'egress-cost', 'color',
  'decision', 'risk', 'runbook', 'constraint', 'requirement', 'drill', 'api', 'schema',
];

export const FLOW_NODE_ATTRS: readonly string[] = [
  'kind', 'tech', 'drill', 'stage', 'zone', 'owner', 'domain', 'region',
  'retention', 'partitions', 'tier', 'ha', 'rto', 'rpo', 'slo',
  'lifecycle', 'phase', 'sunset', 'cost', 'p99', 'saturation', 'throughput',
  'transforms', 'compat', 'auth', 'data', 'color',
  'api', 'schema', 'decision', 'risk', 'requirement', 'constraint', 'runbook',
];

export const FLOW_EDGE_ATTRS: readonly string[] = [
  'mode', 'delivery', 'idempotent', 'resilience', 'fallback',
  'data', 'transforms', 'compat', 'auth',
  'throughput', 'p99', 'saturation', 'cost', 'sla',
  'lifecycle', 'phase', 'sunset', 'color',
  'api', 'schema', 'decision', 'risk', 'requirement', 'constraint', 'runbook', 'drill',
];

export const FLOW_ENUM_VALUES: Readonly<Record<string, readonly string[]>> = {
  kind: FLOW_KINDS,
  lens: FLOW_LENSES,
  trust: FLOW_TRUST_LEVELS,
  mode: FLOW_MODES,
  delivery: FLOW_DELIVERIES,
  resilience: FLOW_RESILIENCE_MODES,
  idempotent: FLOW_BOOLEANS,
  fallback: FLOW_BOOLEANS,
  data: FLOW_DATA_CLASSES,
  transforms: FLOW_TRANSFORMS,
  compat: FLOW_COMPAT_MODES,
  auth: FLOW_AUTH_MODES,
  tier: FLOW_TIERS,
  ha: FLOW_HA_MODES,
  lifecycle: FLOW_LIFECYCLES,
};
