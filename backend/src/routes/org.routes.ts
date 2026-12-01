import { Router, Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { config } from '../config/index.js';
import { authenticateJWT, AuthenticatedRequest } from '../middleware/auth.js';

export const orgRouter = Router();

const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'org';

const CreateOrgSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().regex(/^[a-z0-9-]{2,40}$/).optional(),
});

const SwitchOrgSchema = z.object({ orgId: z.string().uuid() });

/**
 * POST /orgs — create an organization. Creator becomes OWNER.
 * JWT gains orgId on next login; a fresh token with orgId is returned here.
 */
orgRouter.post('/', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    if (!(await isDatabaseConnected())) {
      res.status(503).json({ error: 'SERVICE_UNAVAILABLE', message: 'Database unavailable' });
      return;
    }
    const input = CreateOrgSchema.parse(req.body);
    const slug = slugify(input.slug ?? input.name);

    const existing = await prisma.organization.findUnique({ where: { slug } });
    if (existing) {
      res.status(409).json({ error: 'SLUG_TAKEN', message: `Organization slug "${slug}" is already in use` });
      return;
    }

    const org = await prisma.$transaction(async (tx) => {
      const created = await tx.organization.create({ data: { name: input.name, slug } });
      await tx.membership.create({
        data: { userId: req.user!.userId, orgId: created.id, role: 'OWNER' },
      });
      return created;
    });

    // Re-issue token carrying orgId
    const token = jwt.sign(
      { userId: req.user!.userId, email: req.user!.email, role: req.user!.role, orgId: org.id },
      config.jwtSecret,
      { expiresIn: '1h' }
    );
    res.cookie('nexagent_auth', token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 3600_000 });

    res.status(201).json({
      id: org.id,
      name: org.name,
      slug: org.slug,
      role: 'OWNER',
      token, // API clients use this org-scoped token
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /orgs — list organizations the caller belongs to (for the org switcher).
 */
orgRouter.get('/', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    if (!(await isDatabaseConnected())) { res.json([]); return; }
    const memberships = await prisma.membership.findMany({
      where: { userId: req.user!.userId },
      include: { org: { select: { id: true, name: true, slug: true } } },
    });
    res.json(memberships.map((m) => ({ ...m.org, role: m.role, active: m.orgId === req.user?.orgId })));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /orgs/switch — switch active org (must be a member). Issues a new token.
 */
orgRouter.post('/switch', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = SwitchOrgSchema.parse(req.body);
    const membership = await prisma.membership.findUnique({
      where: { userId_orgId: { userId: req.user!.userId, orgId: input.orgId } },
    });
    if (!membership) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Not a member of that organization' });
      return;
    }
    const token = jwt.sign(
      { userId: req.user!.userId, email: req.user!.email, role: req.user!.role, orgId: membership.orgId },
      config.jwtSecret,
      { expiresIn: '1h' }
    );
    res.cookie('nexagent_auth', token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 3600_000 });
    res.json({ orgId: membership.orgId, role: membership.role, token });
  } catch (error) {
    next(error);
  }
});
