import { Router, Response } from 'express';
import { prisma } from '../db/client.js';
import { CreateTicketInputSchema } from '../schemas/ticket.schema.js';
import { authenticateJWT, AuthenticatedRequest } from '../middleware/auth.js';
import { slaHoursForPriority } from './sla.routes.js';

export const ticketRouter = Router();

ticketRouter.post('/', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = CreateTicketInputSchema.parse(req.body);
    const ticket = await prisma.ticket.create({
      data: {
        externalId: input.externalId,
        title: input.title,
        description: input.description,
        categoryId: input.categoryId,
        ...(req.user?.orgId ? { orgId: req.user.orgId } : {}),
        priority: input.priority || 'MEDIUM',
        source: input.source || 'JIRA',
        metadata: {
          ...JSON.parse(JSON.stringify(input.metadata || {})),
          createdBy: req.user!.userId,
        },
      },
    });

    // Auto-create SLA record based on DB SLAPolicy (or default priority SLA hours)
    const priority = ticket.priority || 'MEDIUM';
    const slaHours = await slaHoursForPriority(priority);
    const slaBreachAt = new Date(ticket.createdAt.getTime() + slaHours * 60 * 60 * 1000);
    await prisma.ticketSLA.create({
      data: { ticketId: ticket.id, priority, slaHours, slaBreachAt },
    }).catch(() => {}); // non-blocking — don't fail ticket creation if SLA fails

    res.status(201).json(ticket);
  } catch (error) {
    next(error);
  }
});

ticketRouter.get('/', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const limit = Math.min(parseInt(String(req.query.limit ?? '50'), 10), 100);
    const page = Math.max(parseInt(String(req.query.page ?? '1'), 10), 1);
    const skip = (page - 1) * limit;

    const callerOrgId = req.user?.orgId;
    const tickets = await prisma.ticket.findMany({
      skip,
      take: limit,
      ...(callerOrgId ? { where: { orgId: callerOrgId } } : {}),
      orderBy: { createdAt: 'desc' },
      include: { category: true, decisions: true },
    });

    // Org members see ONLY their org's tickets (filter out any legacy unscoped rows).
    if (callerOrgId) {
      res.json(tickets);
      return;
    }

    // IDOR enforcement matching GET /tickets/:id: non-ADMIN callers only see
    // tickets they created or system/unassigned tickets (createdBy unset).
    const scoped =
      req.user!.role === 'ADMIN'
        ? tickets
        : tickets.filter((t) => {
            const meta = (t.metadata as Record<string, unknown> | null) || {};
            const createdBy = meta.createdBy as string | undefined;
            return !createdBy || createdBy === req.user!.userId;
          });

    res.json(scoped);
  } catch (error) {
    next(error);
  }
});

ticketRouter.get('/:id', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const ticket = await prisma.ticket.findUnique({
      where: { id: String(req.params.id) },
      include: { category: true, decisions: { include: { humanOverrides: true } } },
    });

    if (!ticket) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Ticket not found' });
      return;
    }

    // Org isolation: an org-scoped ticket is only visible to that org's members.
    if (ticket.orgId && ticket.orgId !== req.user?.orgId) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Ticket not found' });
      return;
    }

    const meta = (ticket.metadata as Record<string, unknown> | null) || {};
    const createdBy = meta.createdBy as string | undefined;

    // IDOR protection: if ticket has a specific creator, only that user or ADMIN can access
    if (req.user!.role !== 'ADMIN' && createdBy && createdBy !== req.user!.userId) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied to this ticket' });
      return;
    }

    res.json(ticket);
  } catch (error) {
    next(error);
  }
});
