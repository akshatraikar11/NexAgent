/**
 * cmdb.ts — Service Dependency Graph & Blast-Radius Assessment (CMDB)
 *
 * Implements ServiceNow CSDM-style service dependency topology so CCEP can score
 * downstream blast radius and gate high-impact mutations automatically before executing
 * host or external remediation playbooks.
 */

export type ServiceTier = 'CRITICAL_CORE' | 'HIGH_DEPENDENCY' | 'STANDARD' | 'EDGE';

export interface ServiceNode {
  id: string;
  name: string;
  tier: ServiceTier;
  ownerTeam: string;
  keywords: string[];
  dependsOn: string[];
  dependedBy: string[];
  /** Minimum CCEP reversibility signal [0..1] enforced when this service is impacted. */
  reversibilityFloor: number;
  description: string;
}

export interface CmdbBlastRadiusAssessment {
  matchedNode: ServiceNode | null;
  tier: ServiceTier;
  downstreamServices: string[];
  blastRadiusScore: number;
  reversibilityFloor: number;
  safeForAutoRemediation: boolean;
  reason: string;
}

const DEFAULT_CMDB_NODES: ServiceNode[] = [
  {
    id: 'postgres-primary',
    name: 'Core PostgreSQL Primary',
    tier: 'CRITICAL_CORE',
    ownerTeam: 'Database SRE',
    keywords: ['postgres', 'postgresql', 'primary db', 'database lock', 'schema migration', 'rds primary'],
    dependsOn: [],
    dependedBy: ['checkout-api', 'auth-okta', 'catalog-service', 'erp-billing'],
    reversibilityFloor: 0.88,
    description: 'Primary transactional relational store backing identity, billing, and storefront services.',
  },
  {
    id: 'auth-okta',
    name: 'Enterprise IdP / Okta SSO',
    tier: 'CRITICAL_CORE',
    ownerTeam: 'Identity & Access',
    keywords: ['okta', 'sso outage', 'idp', 'oauth provider', 'active directory forest', 'directory sync'],
    dependsOn: ['postgres-primary'],
    dependedBy: ['checkout-api', 'storefront-web', 'employee-portal'],
    reversibilityFloor: 0.80,
    description: 'Centralized identity provider and SSO token issuer for employees and customers.',
  },
  {
    id: 'checkout-api',
    name: 'Checkout & Payments API',
    tier: 'HIGH_DEPENDENCY',
    ownerTeam: 'Core Commerce',
    keywords: ['checkout-api', 'payment gateway', 'stripe webhook', 'order processing', 'checkout service'],
    dependsOn: ['postgres-primary', 'auth-okta', 'redis-session'],
    dependedBy: ['storefront-web'],
    reversibilityFloor: 0.72,
    description: 'High-throughput transaction processing API handling cart checkout and payment settlement.',
  },
  {
    id: 'erp-billing',
    name: 'ERP Billing & Ledger',
    tier: 'HIGH_DEPENDENCY',
    ownerTeam: 'Finance Systems',
    keywords: ['erp', 'billing ledger', 'payroll sync', 'invoice engine'],
    dependsOn: ['postgres-primary'],
    dependedBy: [],
    reversibilityFloor: 0.74,
    description: 'Enterprise billing and financial reconciliation service.',
  },
  {
    id: 'redis-session',
    name: 'Redis Session & Cache Cluster',
    tier: 'HIGH_DEPENDENCY',
    ownerTeam: 'Platform Infra',
    keywords: ['redis cluster', 'session store', 'cache eviction', 'redis-session'],
    dependsOn: [],
    dependedBy: ['checkout-api', 'catalog-service'],
    reversibilityFloor: 0.55,
    description: 'Distributed in-memory session and catalog cache cluster.',
  },
  {
    id: 'catalog-service',
    name: 'Product Catalog Service',
    tier: 'STANDARD',
    ownerTeam: 'Storefront Platform',
    keywords: ['catalog-service', 'inventory feed', 'product api', 'sku index'],
    dependsOn: ['postgres-primary', 'redis-session'],
    dependedBy: ['storefront-web'],
    reversibilityFloor: 0.38,
    description: 'Read-heavy product catalog and availability service.',
  },
  {
    id: 'storefront-web',
    name: 'Customer Storefront Web',
    tier: 'STANDARD',
    ownerTeam: 'Web Experience',
    keywords: ['storefront-web', 'web cdn', 'frontend bundle'],
    dependsOn: ['checkout-api', 'catalog-service', 'auth-okta'],
    dependedBy: [],
    reversibilityFloor: 0.35,
    description: 'Customer-facing web application tier.',
  },
  {
    id: 'employee-portal',
    name: 'Internal Employee Portal',
    tier: 'STANDARD',
    ownerTeam: 'IT Workplace',
    keywords: ['employee portal', 'intranet', 'it portal'],
    dependsOn: ['auth-okta'],
    dependedBy: [],
    reversibilityFloor: 0.25,
    description: 'Internal self-service IT portal and knowledge portal.',
  },
  {
    id: 'corporate-dns',
    name: 'Corporate DNS & Resolver',
    tier: 'STANDARD',
    ownerTeam: 'Network Ops',
    keywords: ['dns', 'resolver', 'nslookup', 'domain resolution'],
    dependsOn: [],
    dependedBy: ['vpn-gateway'],
    reversibilityFloor: 0.22,
    description: 'Internal DNS resolution and split-horizon corporate DNS service.',
  },
  {
    id: 'vpn-gateway',
    name: 'Remote VPN Concentrator',
    tier: 'EDGE',
    ownerTeam: 'Network Ops',
    keywords: ['vpn', 'rasman', 'remote access', 'tunnel', 'adapter', 'wifi', 'wi-fi', 'gateway'],
    dependsOn: ['corporate-dns'],
    dependedBy: [],
    reversibilityFloor: 0.20,
    description: 'Client VPN gateway and endpoint tunneling service.',
  },
  {
    id: 'workstation-host',
    name: 'Managed Endpoint / Host Agent',
    tier: 'EDGE',
    ownerTeam: 'Desktop Engineering',
    keywords: ['disk', 'temp', 'cache', 'spooler', 'printer', 'lockout', 'password reset', 'ssl', 'tls', 'cert', 'workstation', 'laptop'],
    dependsOn: [],
    dependedBy: [],
    reversibilityFloor: 0.15,
    description: 'Single-endpoint workstation or host cache/certificate/session remediation target.',
  },
];

let topologyNodes: ServiceNode[] = structuredClone(DEFAULT_CMDB_NODES);

export function getCmdbTopology(): ServiceNode[] {
  return structuredClone(topologyNodes);
}

export function resetCmdbTopology(): ServiceNode[] {
  topologyNodes = structuredClone(DEFAULT_CMDB_NODES);
  return getCmdbTopology();
}

export function updateCmdbNode(
  id: string,
  patch: Partial<Pick<ServiceNode, 'tier' | 'reversibilityFloor' | 'dependsOn' | 'dependedBy' | 'keywords' | 'ownerTeam' | 'description'>>
): ServiceNode | null {
  const target = topologyNodes.find((n) => n.id === id);
  if (!target) return null;

  if (patch.tier) target.tier = patch.tier;
  if (typeof patch.reversibilityFloor === 'number' && Number.isFinite(patch.reversibilityFloor)) {
    target.reversibilityFloor = Math.max(0, Math.min(1, patch.reversibilityFloor));
  }
  if (Array.isArray(patch.dependsOn)) target.dependsOn = [...patch.dependsOn];
  if (Array.isArray(patch.dependedBy)) target.dependedBy = [...patch.dependedBy];
  if (Array.isArray(patch.keywords)) target.keywords = [...patch.keywords];
  if (typeof patch.ownerTeam === 'string' && patch.ownerTeam.trim()) target.ownerTeam = patch.ownerTeam.trim();
  if (typeof patch.description === 'string') target.description = patch.description;

  return structuredClone(target);
}

const TIER_BASE_WEIGHT: Record<ServiceTier, number> = {
  CRITICAL_CORE: 0.55,
  HIGH_DEPENDENCY: 0.40,
  STANDARD: 0.22,
  EDGE: 0.10,
};

function collectDownstreamBfs(startId: string, nodes: ServiceNode[]): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>([startId]);
  const downstream: string[] = [];
  const queue: string[] = [...(byId.get(startId)?.dependedBy ?? [])];

  while (queue.length > 0) {
    const nextId = queue.shift()!;
    if (visited.has(nextId)) continue;
    visited.add(nextId);
    downstream.push(nextId);
    const node = byId.get(nextId);
    if (node) {
      for (const dep of node.dependedBy) {
        if (!visited.has(dep)) queue.push(dep);
      }
    }
  }

  return downstream;
}

/**
 * Matches ticket/incident text against the CMDB service topology and traverses
 * reverse dependency edges (dependedBy) via BFS to score downstream blast radius.
 */
export function assessCmdbBlastRadius(text: string, category?: string): CmdbBlastRadiusAssessment {
  const normalized = `${text || ''} ${category || ''}`.toLowerCase();
  const nodes = topologyNodes;

  let bestNode: ServiceNode | null = null;
  let bestScore = 0;

  for (const node of nodes) {
    let matches = 0;
    for (const kw of node.keywords) {
      if (normalized.includes(kw.toLowerCase())) {
        matches += kw.includes(' ') || kw.includes('-') ? 2 : 1;
      }
    }
    if (normalized.includes(node.id.toLowerCase())) {
      matches += 2;
    }
    if (matches > bestScore) {
      bestScore = matches;
      bestNode = node;
    }
  }

  if (!bestNode) {
    return {
      matchedNode: null,
      tier: 'EDGE',
      downstreamServices: [],
      blastRadiusScore: 0.10,
      reversibilityFloor: 0.10,
      safeForAutoRemediation: true,
      reason: 'No shared multi-tenant core CMDB service matched; treated as isolated single-target scope.',
    };
  }

  const downstreamServices = collectDownstreamBfs(bestNode.id, nodes);
  const rawScore = TIER_BASE_WEIGHT[bestNode.tier] + downstreamServices.length * 0.12;
  const blastRadiusScore = Math.min(1, Number(rawScore.toFixed(2)));
  const safeForAutoRemediation =
    bestNode.tier !== 'CRITICAL_CORE' && blastRadiusScore < 0.70;

  return {
    matchedNode: structuredClone(bestNode),
    tier: bestNode.tier,
    downstreamServices,
    blastRadiusScore,
    reversibilityFloor: bestNode.reversibilityFloor,
    safeForAutoRemediation,
    reason: downstreamServices.length > 0
      ? `CMDB impact on ${bestNode.name} (${bestNode.tier}) affects ${downstreamServices.length} downstream service(s): ${downstreamServices.join(', ')}.`
      : `CMDB impact scoped to ${bestNode.name} (${bestNode.tier}) with 0 downstream dependents.`,
  };
}
