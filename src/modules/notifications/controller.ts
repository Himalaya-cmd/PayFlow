import type { Request, Response } from 'express';
import { AuthenticationError, NotFoundError } from '../../shared/errors/index.js';
import type { HistoryQuery } from '../transfers/validation/transfer.schema.js';
import { findNotifications } from './repository.js';

export async function listNotifications(req: Request, res: Response) {
  if (!req.user) throw new AuthenticationError();
  const { limit, offset } = req.query as unknown as HistoryQuery;
  const notifications = await findNotifications(req.user.id, limit, offset);
  res.set('Cache-Control', 'no-store').json({ notifications, limit, offset });
}

export async function getNotification(req: Request, res: Response) {
  if (!req.user) throw new AuthenticationError();
  const id = req.params['eventId'];
  if (!id) throw new NotFoundError('Notification');
  const [notification] = await findNotifications(req.user.id, 1, 0, id);
  if (!notification) throw new NotFoundError('Notification');
  res.set('Cache-Control', 'no-store').json(notification);
}
