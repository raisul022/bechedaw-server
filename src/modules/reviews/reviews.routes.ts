import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDB } from '../../config/db.js';
import { authenticate, requireRole } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { toObjectId } from '../../utils/objectId.js';
import { createNotification } from '../notifications/notifications.routes.js';

const router = Router();

const createReviewSchema = z.object({
  orderId: z.string().min(1, 'Order ID is required'),
  rating: z.number().int().min(1).max(5),
  comment: z.string().min(3, 'Review comment is required').max(1000),
});

// PUBLIC: Recent reviews for homepage testimonials
router.get('/public', async (_req: Request, res: Response) => {
  try {
    const db = getDB();
    const reviews = await db
      .collection('reviews')
      .find({ rating: { $gte: 4 } })
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray();

    const users = await db
      .collection('users')
      .find({}, { projection: { name: 1, profileImage: 1 } })
      .toArray();
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const enriched = reviews.map((r) => ({
      ...r,
      _id: String(r._id),
      reviewerName: userMap.get(r.reviewerId)?.name || 'Community Member',
      reviewerImage: userMap.get(r.reviewerId)?.profileImage || '',
    }));

    return sendSuccess(res, enriched, 'Public testimonials fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch testimonials');
  }
});

// BUYER: Submit review for a delivered order (only once per order)
router.post('/', authenticate, async (req: Request, res: Response) => {
  try {
    const parsed = createReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    const orderOid = toObjectId(parsed.data.orderId);
    if (!orderOid) return sendError(res, 'Invalid order ID', 400);

    const db = getDB();
    const order = await db.collection('orders').findOne({ _id: orderOid });
    if (!order) return sendError(res, 'Order not found', 404);

    if (order.buyerId !== req.user!.id) {
      return sendError(res, 'Forbidden: You can only review orders you placed', 403);
    }

    if (order.status !== 'delivered') {
      return sendError(res, 'You can only leave a review after the order is delivered', 400);
    }

    const existing = await db.collection('reviews').findOne({ orderId: String(order._id) });
    if (existing) {
      return sendError(res, 'You have already submitted a review for this order', 409);
    }

    const doc = {
      orderId: String(order._id),
      reviewerId: req.user!.id,
      sellerId: order.sellerId,
      listingId: order.listingId,
      listingTitle: order.listingSnapshot?.title || 'Product',
      rating: parsed.data.rating,
      comment: parsed.data.comment.trim(),
      createdAt: new Date(),
    };

    const result = await db.collection('reviews').insertOne(doc);

    await createNotification({
      userId: order.sellerId,
      title: 'New Buyer Review',
      message: `${req.user!.name} rated your item "${doc.listingTitle}" ${doc.rating}/5 stars.`,
      type: 'info',
      link: '/dashboard/seller/sales',
    });

    return sendSuccess(res, { ...doc, _id: String(result.insertedId) }, 'Review submitted', 201);
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to submit review');
  }
});

// BUYER: Get reviews submitted by current user
router.get('/my-reviews', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const reviews = await db
      .collection('reviews')
      .find({ reviewerId: req.user!.id })
      .sort({ createdAt: -1 })
      .toArray();

    return sendSuccess(res, reviews, 'My reviews fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch reviews');
  }
});

// ADMIN: List all reviews
router.get('/admin/all', authenticate, requireRole('admin'), async (_req: Request, res: Response) => {
  try {
    const db = getDB();
    const reviews = await db.collection('reviews').find({}).sort({ createdAt: -1 }).toArray();
    const users = await db
      .collection('users')
      .find({}, { projection: { name: 1, email: 1, businessName: 1 } })
      .toArray();
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const enriched = reviews.map((r) => ({
      ...r,
      _id: String(r._id),
      reviewerName: userMap.get(r.reviewerId)?.name || 'Buyer',
      sellerName:
        userMap.get(r.sellerId)?.businessName || userMap.get(r.sellerId)?.name || 'Seller',
    }));

    return sendSuccess(res, enriched, 'All reviews fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch reviews');
  }
});

// ADMIN: Remove abusive/fraudulent review
router.delete('/admin/:id', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid review ID', 400);

    const db = getDB();
    const deleted = await db.collection('reviews').deleteOne({ _id: oid });
    if (deleted.deletedCount === 0) return sendError(res, 'Review not found', 404);

    return sendSuccess(res, null, 'Review removed');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to remove review');
  }
});

export const reviewsRouter = router;
