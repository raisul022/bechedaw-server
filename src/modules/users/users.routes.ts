import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDB } from '../../config/db.js';
import { authenticate, requireRole } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { buildIdFilter, normalizeParam, toObjectId } from '../../utils/objectId.js';
import { createNotification } from '../notifications/notifications.routes.js';

const router = Router();

const updateProfileSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  profileImage: z.string().optional(),
  phone: z.string().max(30).optional(),
  address: z.string().max(300).optional(),
  businessName: z.string().max(150).optional(),
  businessDescription: z.string().max(1000).optional(),
});

// Get current user profile
router.get('/me', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const user = await db.collection('users').findOne(buildIdFilter(req.user!.id), {
      projection: { password: 0 },
    });
    if (!user) return sendError(res, 'User not found', 404);

    const unreadNotifications = await db
      .collection('notifications')
      .countDocuments({ userId: String(user._id), isRead: false });

    return sendSuccess(
      res,
      {
        ...user,
        _id: String(user._id),
        unreadNotifications,
      },
      'Profile fetched successfully'
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch profile');
  }
});

// Update current user profile
router.patch('/me', authenticate, async (req: Request, res: Response) => {
  try {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    const db = getDB();
    const updates: Record<string, unknown> = {
      ...parsed.data,
      updatedAt: new Date(),
    };
    if (parsed.data.profileImage !== undefined) {
      updates.image = parsed.data.profileImage;
    }

    await db.collection('users').updateOne(buildIdFilter(req.user!.id), { $set: updates });
    const updated = await db.collection('users').findOne(buildIdFilter(req.user!.id), {
      projection: { password: 0 },
    });

    return sendSuccess(res, updated, 'Profile updated successfully');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to update profile');
  }
});

// Get wishlist listings
router.get('/me/wishlist', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const user = await db.collection('users').findOne(buildIdFilter(req.user!.id));
    const wishlistIds: string[] = Array.isArray(user?.wishlist) ? user.wishlist : [];

    if (!wishlistIds.length) {
      return sendSuccess(res, [], 'Wishlist is empty');
    }

    const objectIds = wishlistIds.map((id) => toObjectId(id)).filter(Boolean);
    const listings = await db
      .collection('listings')
      .find({
        $or: [{ _id: { $in: objectIds as never[] } }, { _id: { $in: wishlistIds as never[] } }],
      })
      .toArray();

    return sendSuccess(res, listings, 'Wishlist fetched successfully');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch wishlist');
  }
});

// Toggle wishlist item
router.post('/me/wishlist/:listingId', authenticate, async (req: Request, res: Response) => {
  try {
    const listingId = normalizeParam(req.params.listingId);
    const db = getDB();

    const user = await db.collection('users').findOne(buildIdFilter(req.user!.id));
    if (!user) return sendError(res, 'User not found', 404);

    const wishlist: string[] = Array.isArray(user.wishlist) ? user.wishlist : [];
    const exists = wishlist.includes(listingId);

    const nextWishlist = exists
      ? wishlist.filter((id) => id !== listingId)
      : [...wishlist, listingId];

    await db
      .collection('users')
      .updateOne(buildIdFilter(req.user!.id), { $set: { wishlist: nextWishlist, updatedAt: new Date() } });

    return sendSuccess(
      res,
      { wishlist: nextWishlist, added: !exists },
      exists ? 'Removed from wishlist' : 'Added to wishlist'
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to update wishlist');
  }
});

// ADMIN: List all users or sellers
router.get('/admin/all', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const { search = '', role = '', sellerStatus = '' } = req.query as Record<string, string>;

    const filter: Record<string, unknown> = {};
    if (role) filter.role = role;
    if (sellerStatus) filter.sellerStatus = sellerStatus;
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { businessName: { $regex: search, $options: 'i' } },
      ];
    }

    const users = await db
      .collection('users')
      .find(filter, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    return sendSuccess(res, users, 'Users fetched successfully');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch users');
  }
});

// ADMIN: Get user details with orders & listings
router.get('/admin/:id', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const user = await db.collection('users').findOne(buildIdFilter(req.params.id), {
      projection: { password: 0 },
    });
    if (!user) return sendError(res, 'User not found', 404);

    const userId = String(user._id);
    const [orders, listings, sales] = await Promise.all([
      db.collection('orders').find({ buyerId: userId }).sort({ createdAt: -1 }).toArray(),
      db.collection('listings').find({ sellerId: userId }).sort({ createdAt: -1 }).toArray(),
      db.collection('orders').find({ sellerId: userId }).sort({ createdAt: -1 }).toArray(),
    ]);

    return sendSuccess(res, { user, orders, listings, sales }, 'User details fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch user details');
  }
});

// ADMIN: Ban or unban user
router.patch('/admin/:id/ban', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const user = await db.collection('users').findOne(buildIdFilter(req.params.id));
    if (!user) return sendError(res, 'User not found', 404);

    if (String(user._id) === req.user!.id) {
      return sendError(res, 'You cannot ban your own admin account', 400);
    }

    const isBanned = typeof req.body.isBanned === 'boolean' ? req.body.isBanned : !user.isBanned;
    await db
      .collection('users')
      .updateOne(buildIdFilter(req.params.id), { $set: { isBanned, updatedAt: new Date() } });

    return sendSuccess(res, { isBanned }, isBanned ? 'User banned' : 'User unbanned');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to update ban status');
  }
});

// ADMIN: Promote user to approved seller
router.patch('/admin/:id/promote', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const user = await db.collection('users').findOne(buildIdFilter(req.params.id));
    if (!user) return sendError(res, 'User not found', 404);

    await db.collection('users').updateOne(buildIdFilter(req.params.id), {
      $set: {
        role: 'seller',
        sellerStatus: 'approved',
        updatedAt: new Date(),
      },
    });

    await createNotification({
      userId: String(user._id),
      title: 'Promoted to Seller',
      message: 'An administrator has promoted your account to an approved Seller on Bechedaw.com!',
      type: 'success',
      link: '/dashboard/seller',
    });

    return sendSuccess(res, null, 'User promoted to approved seller');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to promote user');
  }
});

// ADMIN: Update seller status (approve / reject / suspend)
router.patch(
  '/admin/:id/seller-status',
  authenticate,
  requireRole('admin'),
  async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        sellerStatus: z.enum(['pending', 'approved', 'rejected']),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 'Invalid sellerStatus', 400, parsed.error.flatten());
      }

      const db = getDB();
      const user = await db.collection('users').findOne(buildIdFilter(req.params.id));
      if (!user) return sendError(res, 'Seller not found', 404);

      await db.collection('users').updateOne(buildIdFilter(req.params.id), {
        $set: {
          sellerStatus: parsed.data.sellerStatus,
          updatedAt: new Date(),
        },
      });

      await createNotification({
        userId: String(user._id),
        title: `Seller Status: ${parsed.data.sellerStatus}`,
        message: `Your seller status has been updated to ${parsed.data.sellerStatus}.`,
        type: parsed.data.sellerStatus === 'approved' ? 'success' : 'warning',
        link: '/dashboard/seller',
      });

      return sendSuccess(res, { sellerStatus: parsed.data.sellerStatus }, 'Seller status updated');
    } catch (error) {
      console.error(error);
      return sendError(res, 'Failed to update seller status');
    }
  }
);

export const usersRouter = router;
