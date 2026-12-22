import { Router, Request, Response } from 'express';
import { ObjectId } from 'mongodb';
import { getDB } from '../../config/db.js';
import { authenticate } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { toObjectId } from '../../utils/objectId.js';

export async function createNotification(params: {
  userId: string;
  title: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
  link?: string;
}) {
  try {
    const db = getDB();
    await db.collection('notifications').insertOne({
      userId: params.userId,
      title: params.title,
      message: params.message,
      type: params.type,
      link: params.link || '',
      isRead: false,
      createdAt: new Date(),
    });
  } catch (err) {
    console.error('Failed to create notification:', err);
  }
}

const router = Router();

router.get('/', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const notifications = await db
      .collection('notifications')
      .find({ userId: req.user!.id })
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray();

    return sendSuccess(res, notifications, 'Notifications fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch notifications');
  }
});

router.patch('/read-all', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    await db
      .collection('notifications')
      .updateMany({ userId: req.user!.id, isRead: false }, { $set: { isRead: true } });

    return sendSuccess(res, null, 'All notifications marked as read');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to mark notifications as read');
  }
});

router.patch('/:id/read', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid notification ID', 400);

    await db
      .collection('notifications')
      .updateOne({ _id: oid, userId: req.user!.id }, { $set: { isRead: true } });

    return sendSuccess(res, null, 'Notification marked as read');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to update notification');
  }
});

export const notificationsRouter = router;
