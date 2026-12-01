/**
 * Notification Center Routes — in-app notification system
 * Mirrors ServiceNow's notification panel and PagerDuty's alert feed.
 *
 * GET    /notifications              — list notifications for current user (+ broadcasts)
 * GET    /notifications/unread-count — quick badge count
 * PATCH  /notifications/:id/read     — mark one as read
 * PATCH  /notifications/read-all     — mark all as read
 * POST   /notifications              — create notification (internal/admin only)
 * DELETE /notifications/:id          — delete a notification
 */
import { Router, Response } from 'express';
import { prisma } from '../db/client.js';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { CreateNotificationSchema } from '../schemas/sla.schema.js';

export const notificationsRouter = Router();

// Helper: create a notification (used internally by other routes too)
export async function createNotification(params: {
  userId?: string | null;
  type: string;
  title: string;
  body: string;
  severity?: string;
  entityType?: string;
  entityId?: string;
}) {
  return prisma.notification.create({
    data: {
      userId: params.userId ?? null,
      type: params.type,
      title: params.title,
      body: params.body,
      severity: params.severity ?? 'INFO',
      entityType: params.entityType ?? null,
      entityId: params.entityId ?? null,
    },
  });
}

// GET /notifications
notificationsRouter.get('/', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const userId = req.user!.userId;
    const limit = Math.min(parseInt(String(req.query.limit ?? '50'), 10), 100);
    const unreadOnly = req.query.unreadOnly === 'true';

    const rawNotifications = await prisma.notification.findMany({
      where: {
        OR: [{ userId }, { userId: null }], // personal + broadcasts
      },
      include: {
        receipts: {
          where: { userId },
          select: { readAt: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: unreadOnly ? limit * 3 : limit,
    });

    const mapped = rawNotifications.map(({ receipts, ...n }) => {
      const receipt = receipts?.[0];
      const userIsRead = n.userId === null ? Boolean(receipt) : n.isRead;
      return {
        ...n,
        isRead: userIsRead,
        readAt: receipt?.readAt ?? n.readAt,
      };
    });

    const filtered = unreadOnly ? mapped.filter((n) => !n.isRead).slice(0, limit) : mapped;
    res.json(filtered);
  } catch (err) { next(err); }
});

// GET /notifications/unread-count
notificationsRouter.get('/unread-count', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const userId = req.user!.userId;
    const [personalUnread, broadcastUnread] = await Promise.all([
      prisma.notification.count({
        where: { userId, isRead: false },
      }),
      prisma.notification.count({
        where: {
          userId: null,
          receipts: { none: { userId } },
        },
      }),
    ]);
    res.json({ count: personalUnread + broadcastUnread });
  } catch (err) { next(err); }
});

// PATCH /notifications/:id/read — IDOR protected + per-user receipts for broadcast notifications
notificationsRouter.patch('/:id/read', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const notifId = String(req.params.id);
    const userId = req.user!.userId;
    const existing = await prisma.notification.findUnique({ where: { id: notifId } });
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Notification not found' });
      return;
    }

    if (req.user!.role !== 'ADMIN' && existing.userId !== null && existing.userId !== userId) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied to this notification' });
      return;
    }

    if (existing.userId === null) {
      const receipt = await prisma.notificationReceipt.upsert({
        where: { notificationId_userId: { notificationId: notifId, userId } },
        update: { readAt: new Date() },
        create: { notificationId: notifId, userId },
      });
      res.json({ ...existing, isRead: true, readAt: receipt.readAt });
      return;
    }

    const notification = await prisma.notification.update({
      where: { id: notifId },
      data: { isRead: true, readAt: new Date() },
    });
    res.json(notification);
  } catch (err) { next(err); }
});

// PATCH /notifications/read-all
notificationsRouter.patch('/read-all', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const userId = req.user!.userId;
    const unreadBroadcasts = await prisma.notification.findMany({
      where: {
        userId: null,
        receipts: { none: { userId } },
      },
      select: { id: true },
    });

    await prisma.$transaction([
      prisma.notification.updateMany({
        where: { userId, isRead: false },
        data: { isRead: true, readAt: new Date() },
      }),
      ...(unreadBroadcasts.length > 0
        ? [
            prisma.notificationReceipt.createMany({
              data: unreadBroadcasts.map((b) => ({ notificationId: b.id, userId })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

// POST /notifications (admin/internal only)
notificationsRouter.post('/', authenticateJWT, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = CreateNotificationSchema.parse(req.body);
    const notification = await createNotification(input);
    res.status(201).json(notification);
  } catch (err) { next(err); }
});

// DELETE /notifications/:id — IDOR protected: users can only delete their own notifications; admins can delete any
notificationsRouter.delete('/:id', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const notifId = String(req.params.id);
    const existing = await prisma.notification.findUnique({ where: { id: notifId } });
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Notification not found' });
      return;
    }

    if (req.user!.role !== 'ADMIN' && existing.userId !== req.user!.userId) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied to delete this notification' });
      return;
    }

    await prisma.notification.delete({ where: { id: notifId } });
    res.status(204).send();
  } catch (err) { next(err); }
});
