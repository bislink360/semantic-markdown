import type { FlowKind } from './flowSpec';

/**
 * 58 vendor-independent pure-SVG component glyphs (`24x24` viewBox, `currentColor` stroke, < 8 KB total).
 * Zero cloud-vendor trademarks, zero external network/CDN requests.
 */
export const FLOW_ICON_PATHS: Readonly<Record<FlowKind, string>> = {
  // 1. Databases & Stores (7)
  db: '<ellipse cx="12" cy="5" rx="7.5" ry="2.8"/><path d="M4.5 5v14c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V5"/><path d="M4.5 12c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8"/>',
  nosql: '<path d="M12 2L4 6.5l8 4.5 8-4.5L12 2z"/><path d="M4 12l8 4.5 8-4.5"/><path d="M4 17.5L12 22l8-4.5"/>',
  graph: '<circle cx="12" cy="4.5" r="2.3"/><circle cx="5" cy="17.5" r="2.3"/><circle cx="19" cy="17.5" r="2.3"/><path d="M10.7 6.5l-4.5 9M13.3 6.5l4.5 9M7.3 17.5h9.4"/>',
  timeseries: '<ellipse cx="12" cy="4.8" rx="7.5" ry="2.5"/><path d="M4.5 4.8v14.4c0 1.4 3.36 2.5 7.5 2.5s7.5-1.1 7.5-2.5V4.8"/><path d="M7.5 15.5l2.8-3 2.5 2 3.7-4.2"/>',
  cache: '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M13 8l-3 4h4l-3 4"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  lakehouse: '<path d="M3 9.5L12 4l9 5.5v10.5H3V9.5z"/><ellipse cx="12" cy="12.5" rx="4.5" ry="1.6"/><path d="M7.5 12.5v4.5c0 .9 2 1.6 4.5 1.6s4.5-.7 4.5-1.6v-4.5"/>',
  vector: '<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="7" r="2.2"/><circle cx="11" cy="18" r="2.5"/><circle cx="18" cy="17" r="1.8"/><path d="M8 7h8M7.2 8l3 7.8M16.5 8.8l-4.2 7.2M13.5 17.8l2.7-.5"/>',

  // 2. Storage Tiers (4)
  'object-store': '<path d="M4.5 6.5h15l-1.7 13a2 2 0 0 1-2 1.7H8.2a2 2 0 0 1-2-1.7l-1.7-13z"/><ellipse cx="12" cy="6.5" rx="7.5" ry="2.2"/><path d="M9 12.5h6"/>',
  'file-storage': '<path d="M3.5 6a1.8 1.8 0 0 1 1.8-1.8h4.2l1.8 2h7.4A1.8 1.8 0 0 1 20.5 8v6.5a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8V6z"/><path d="M12 16.3v3.7M6 20h12"/><circle cx="12" cy="20" r="1.3"/>',
  'block-storage': '<rect x="3" y="5" width="18" height="14" rx="2.2"/><path d="M3 13.5h18"/><circle cx="7" cy="16.3" r="0.9"/><circle cx="10" cy="16.3" r="0.9"/><path d="M15 9.2h2.5"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M4.5 8v10.5a1.8 1.8 0 0 0 1.8 1.8h11.4a1.8 1.8 0 0 0 1.8-1.8V8"/><circle cx="12" cy="14" r="3"/><path d="M12 12.6V14l1 1"/>',

  // 3. Messaging & Data Integration (5)
  queue: '<rect x="2.5" y="7" width="19" height="10" rx="2.5"/><path d="M8 7v10M13 7v10M17.5 10l2 2-2 2"/>',
  bus: '<path d="M3 7h15m0 0l-2.5-2.5M18 7l-2.5 2.5"/><path d="M3 12h18m0 0l-2.5-2.5M21 12l-2.5 2.5"/><path d="M3 17h15m0 0l-2.5-2.5M18 17l-2.5 2.5"/>',
  dlq: '<rect x="2.5" y="7.5" width="13.5" height="9" rx="2"/><path d="M7 7.5v9M11.5 7.5v9"/><path d="M19 10.5l3 5.5h-6l3-5.5z"/><path d="M19 13v1.2"/>',
  etl: '<path d="M4 7h10l3 5-3 5H4l3-5-3-5z"/><path d="M17 12h4m0 0l-2-2m2 2l-2 2"/>',
  catalog: '<path d="M4.5 4.5h11a3 3 0 0 1 3 3v12H7.5a3 3 0 0 0-3 3v-18z"/><path d="M8.5 9h6M8.5 12.5h4"/>',

  // 4. Compute & Infra Substrates (7)
  service: '<path d="M12 2.5l8 4.6v9.8l-8 4.6-8-4.6V7.1l8-4.6z"/><path d="M12 12l8-4.9M12 12v9.5M12 12L4 7.1"/>',
  function: '<path d="M13.5 2.5L5.5 13h6l-1 8.5L18.5 11h-6l1-8.5z"/>',
  compute: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M7 9.5c2-2 3 2 5 0s3 2 5 0"/><path d="M7 14.5c2-2 3 2 5 0s3 2 5 0"/>',
  worker: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.2 2"/><path d="M18.5 4.5l1.5 1.5"/>',
  container: '<rect x="3" y="6" width="18" height="12" rx="1.8"/><path d="M7.5 6v12M12 6v12M16.5 6v12"/>',
  vm: '<rect x="3" y="4.5" width="18" height="6" rx="1.5"/><rect x="3" y="13.5" width="18" height="6" rx="1.5"/><circle cx="6.5" cy="7.5" r="0.9"/><circle cx="6.5" cy="16.5" r="0.9"/><path d="M14 7.5h4M14 16.5h4"/>',
  gpu: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 9h3v2.5H8zM13 9h3v2.5h-3zM8 13.5h3V16H8zM13 13.5h3V16h-3z"/><path d="M2 9h2M2 15h2M20 9h2M20 15h2"/>',

  // 5. Actors, Clients & Functional SaaS (7)
  actor: '<circle cx="12" cy="7.5" r="3.8"/><path d="M5 20.5c0-3.6 3.1-6.2 7-6.2s7 2.6 7 6.2"/>',
  client: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M3 8h18M8 20h8M12 17v3"/>',
  mobile: '<rect x="7" y="2.5" width="10" height="19" rx="2.2"/><path d="M10.5 5.5h3"/><circle cx="12" cy="18.5" r="0.8"/>',
  iot: '<circle cx="12" cy="15.5" r="2.2"/><path d="M12 17.7V21M8.2 12a5.4 5.4 0 0 1 7.6 0M5.2 9a9.6 9.6 0 0 1 13.6 0"/>',
  external: '<path d="M6.5 18.5h10.5a4 4 0 0 0 .5-7.96A5.5 5.5 0 0 0 6.8 9.2 3.8 3.8 0 0 0 6.5 18.5z"/><path d="M13 12h4m0 0v4m0-4l-4.5 4.5"/>',
  notify: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3.8 6.5L12 13l8.2-6.5"/>',
  payment: '<rect x="2.5" y="5.5" width="19" height="13" rx="2.2"/><path d="M2.5 10h19"/><path d="M6.5 14.8h4"/>',

  // 6. Edge, Network & Security/Vault (13)
  dns: '<rect x="3.5" y="4.5" width="17" height="6" rx="1.5"/><path d="M12 10.5v9M7 19.5h10"/><circle cx="7" cy="7.5" r="0.9"/><path d="M10 7.5h7"/>',
  cdn: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3.5 9h17M3.5 15h17"/>',
  lb: '<circle cx="5" cy="12" r="2.2"/><circle cx="19" cy="6" r="2"/><circle cx="19" cy="12" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7.2 12H17M11 12l4-6h2M11 12l4 6h2"/>',
  gateway: '<rect x="9.5" y="3" width="5" height="18" rx="1.5"/><path d="M3 8h6.5M3 16h6.5M14.5 12H21m0 0l-2.5-2.5M21 12l-2.5 2.5"/>',
  vpn: '<path d="M3 9h5.5M3 15h5.5M15.5 9H21M15.5 15H21"/><rect x="8.5" y="7.5" width="7" height="9" rx="2"/><circle cx="12" cy="12" r="1.1"/>',
  proxy: '<path d="M9 3.5v17"/><path d="M3.5 8.5L9 12M3.5 15.5L9 12"/><path d="M9 12h11.5m0 0l-3-3m3 3l-3 3"/>',
  mesh: '<circle cx="6" cy="6" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/><path d="M8 6h8M6 8v8M18 8v8M8 18h8M7.5 7.5l9 9M16.5 7.5l-9 9"/>',
  firewall: '<path d="M12 2.5l7.5 3.2v5.8c0 5-3.2 8.6-7.5 10.2-4.3-1.6-7.5-5.2-7.5-10.2V5.7L12 2.5z"/><path d="M9 12h6M12 9v6"/>',
  idp: '<rect x="3" y="5" width="18" height="14" rx="2.2"/><circle cx="9" cy="10.5" r="2.1"/><path d="M5.8 16c0-1.7 1.4-2.8 3.2-2.8s3.2 1.1 3.2 2.8M14.5 10h4M14.5 13.5h2.8"/>',
  policy: '<path d="M12 2.5l7.5 3v5.8c0 4.9-3.1 8.5-7.5 10.2-4.4-1.7-7.5-5.3-7.5-10.2V5.5L12 2.5z"/><path d="M8.8 12.2l2.1 2.1 4.4-4.5"/>',
  secrets: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/><path d="M12 6.5V8M12 16v1.5M6.5 12H8M16 12h1.5M19 7v2M19 15v2"/>',
  kms: '<circle cx="8.5" cy="15.5" r="4"/><path d="M11.3 12.7L19.5 4.5M16 8l2.5 2.5M18.5 5.5L21 8"/>',
  pki: '<rect x="3.5" y="4" width="17" height="12.5" rx="2"/><path d="M7 8h6M7 11.5h4"/><circle cx="16" cy="14.5" r="2.8"/><path d="M14.8 17l-.8 4 2-1.2 2 1.2-.8-4"/>',

  // 7. AI, Analytics, Logs & Ops (9)
  ai: '<path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z"/><path d="M19 3v3M17.5 4.5h3"/>',
  analytics: '<path d="M4 19.5h16"/><rect x="6" y="12" width="2.8" height="5.5" rx="0.6"/><rect x="10.6" y="8.5" width="2.8" height="9" rx="0.6"/><rect x="15.2" y="5.5" width="2.8" height="12" rx="0.6"/>',
  logs: '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M7.5 8h2M11.5 8h5M7.5 12h2M11.5 12h5M7.5 16h2M11.5 16h3.5"/>',
  metrics: '<path d="M4.5 17.5a8.5 8.5 0 1 1 15 0"/><path d="M12 13.5l3.8-3.8"/><circle cx="12" cy="14" r="1.4"/><path d="M4 18.5h16"/>',
  traces: '<path d="M3.5 6.5h9"/><path d="M6.5 11h11"/><path d="M9.5 15.5h6"/><path d="M12.5 19.5h8"/>',
  alerting: '<path d="M6.5 16.5h11l-1.3-2V10a4.2 4.2 0 1 0-8.4 0v4.5l-1.3 2z"/><path d="M10.3 19a1.8 1.8 0 0 0 3.4 0"/><path d="M18.5 5.5a5 5 0 0 1 2 3.5M5.5 5.5a5 5 0 0 0-2 3.5"/>',
  siem: '<path d="M11 3L4.5 5.6V11c0 4.4 2.7 7.7 6.5 9.3"/><circle cx="15.5" cy="14.5" r="3.5"/><path d="M18.2 17.2L21 20"/>',
  registry: '<rect x="5" y="3.5" width="14" height="17" rx="2"/><path d="M8.5 8h7M8.5 12h7M8.5 16h4.5"/>',
  cicd: '<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M6 8.2v7.6M8.2 6c5 0 5 6 7.6 6"/>',

  // 8. Zoomed L3+ Sub-Resources (6)
  topic: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M7.5 5.5v13M12 5.5v13M16.5 5.5v13M3 12h18"/>',
  consumer: '<circle cx="9" cy="9" r="2.5"/><circle cx="15.5" cy="9.5" r="2"/><path d="M4.5 18c0-2.5 2-4.3 4.5-4.3s4.5 1.8 4.5 4.3M14 18c0-1.9 1.4-3.3 3.3-3.3 1.4 0 2.5.8 3 2.1"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10"/>',
  endpoint: '<rect x="3" y="6.5" width="18" height="11" rx="2"/><path d="M7 10l2.5 2L7 14M11.5 14H16"/>',
  operator: '<circle cx="12" cy="12" r="8"/><path d="M8.5 12h7m0 0l-2.5-2.5M15.5 12L13 14.5"/>',
  shard: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 3v18M4 7.5l16 9"/>',
};

/** Render a standalone `<svg>` element for a `FlowKind` icon. */
export function flowIconSvg(kind: FlowKind, size = 16): string {
  const inner = FLOW_ICON_PATHS[kind] ?? FLOW_ICON_PATHS.service;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

/** Render a translated `<g>` glyph inside a parent `<svg>` at `(x, y)` scaled to `size` px. */
export function flowIconGroup(kind: FlowKind, x: number, y: number, size = 16): string {
  const inner = FLOW_ICON_PATHS[kind] ?? FLOW_ICON_PATHS.service;
  const scale = (size / 24).toFixed(4);
  return `<g class="smd-flow-glyph" transform="translate(${x},${y}) scale(${scale})" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</g>`;
}
