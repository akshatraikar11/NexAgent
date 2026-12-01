/**
 * gen-openapi.ts — generate OpenAPI 3.1 spec from the Zod schemas.
 * Uses zod-to-json-schema (already installed) to convert each schema,
 * then assembles a minimal but complete openapi.json.
 *
 * Run: cd backend && npx tsx scripts/gen-openapi.ts
 * Output: docs/openapi.json  (served at /docs in production)
 */
import { writeFileSync, mkdirSync } from 'fs';
import path from 'path';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { RegisterInputSchema, LoginInputSchema } from '../src/schemas/auth.schema.js';
import { RunPipelineInputSchema } from '../src/schemas/pipeline.schema.js';
import { CreateTicketInputSchema } from '../src/schemas/ticket.schema.js';
import { UpdateSettingsInputSchema } from '../src/schemas/settings.schema.js';
import { OverrideDecisionInputSchema } from '../src/schemas/decision.schema.js';

const components: Record<string, unknown> = {};

function schema(name: string, zod: unknown): string {
  components[name] = zodToJsonSchema(zod as any, { target: 'openApi3' });
  return `#/components/schemas/${name}`;
}

const spec = {
  openapi: '3.1.0',
  info: {
    title: 'NexAgent API',
    version: '1.1.0',
    description: 'CCEP-driven IT/DevOps automation platform. Org-scoped multi-tenant endpoints.',
  },
  servers: [{ url: '/api', description: 'Default' }, { url: 'http://localhost:3001', description: 'Local dev' }],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas: components,
  },
  paths: {
    '/auth/register': {
      post: {
        summary: 'Register a new user',
        tags: ['Auth'],
        security: [],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: schema('RegisterInput', RegisterInputSchema) } } } },
        responses: { '201': { description: 'Created' }, '400': { description: 'Validation error' } },
      },
    },
    '/auth/login': {
      post: {
        summary: 'Login and receive JWT (also set as httpOnly cookie)',
        tags: ['Auth'],
        security: [],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: schema('LoginInput', LoginInputSchema) } } } },
        responses: { '200': { description: 'OK' }, '401': { description: 'Invalid credentials' } },
      },
    },
    '/orgs': {
      get: { summary: 'List orgs the caller belongs to', tags: ['Orgs'], responses: { '200': { description: 'OK' } } },
      post: { summary: 'Create an org (caller becomes OWNER)', tags: ['Orgs'], responses: { '201': { description: 'Created' }, '409': { description: 'Slug taken' } } },
    },
    '/orgs/switch': {
      post: { summary: 'Switch active org; returns new org-scoped JWT', tags: ['Orgs'], responses: { '200': { description: 'OK' }, '403': { description: 'Not a member' } } },
    },
    '/pipelines/run': {
      post: {
        summary: 'Start a pipeline run (async, returns runId for SSE)',
        tags: ['Pipelines'],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: schema('RunPipelineInput', RunPipelineInputSchema) } } } },
        responses: { '202': { description: 'Accepted' } },
      },
    },
    '/pipelines/{runId}': {
      get: { summary: 'Poll final result of a pipeline run', tags: ['Pipelines'], parameters: [{ in: 'path', name: 'runId', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'OK' }, '404': { description: 'Not found' } } },
    },
    '/tickets': {
      get: { summary: 'List tickets (org-scoped)', tags: ['Tickets'], responses: { '200': { description: 'OK' } } },
      post: {
        summary: 'Create a ticket',
        tags: ['Tickets'],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: schema('CreateTicketInput', CreateTicketInputSchema) } } } },
        responses: { '201': { description: 'Created' } },
      },
    },
    '/decisions': {
      get: { summary: 'List decisions (org-scoped, paginated)', tags: ['Decisions'], responses: { '200': { description: 'OK' } } },
    },
    '/decisions/{id}/override': {
      post: {
        summary: 'Override a decision (ADMIN only)',
        tags: ['Decisions'],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: schema('OverrideDecisionInput', OverrideDecisionInputSchema) } } } },
        responses: { '201': { description: 'Created' }, '200': { description: 'Already overridden (idempotent)' }, '404': { description: 'Not found / wrong org' } },
      },
    },
    '/settings': {
      get: { summary: 'Get active CCEP policy', tags: ['Settings'], responses: { '200': { description: 'OK' } } },
      put: {
        summary: 'Update CCEP settings (ADMIN only)',
        tags: ['Settings'],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: schema('UpdateSettingsInput', UpdateSettingsInputSchema) } } } },
        responses: { '200': { description: 'OK' } },
      },
    },
    '/health': {
      get: { summary: 'Public health/telemetry endpoint', tags: ['Ops'], security: [], responses: { '200': { description: 'OK' } } },
    },
    '/health/live': {
      get: { summary: 'Kubernetes liveness probe', tags: ['Ops'], security: [], responses: { '200': { description: 'Alive' } } },
    },
    '/health/ready': {
      get: { summary: 'Kubernetes readiness probe', tags: ['Ops'], security: [], responses: { '200': { description: 'Ready' }, '503': { description: 'Not ready' } } },
    },
    '/metrics': {
      get: { summary: 'Prometheus metrics exposition', tags: ['Ops'], responses: { '200': { description: 'text/plain metrics' }, '401': { description: 'Unauthorized' } } },
    },
  },
};

const outDir = path.resolve('../docs');
mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'openapi.json');
writeFileSync(outPath, JSON.stringify(spec, null, 2));
console.log(`[GEN-OPENAPI] Wrote ${outPath}`);
