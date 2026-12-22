import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDB } from '../../config/db.js';
import { authenticate, requireApprovedSeller, requireRole } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { buildIdFilter, toObjectId } from '../../utils/objectId.js';
import { createNotification } from '../notifications/notifications.routes.js';

const router = Router();

const createListingSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters').max(150),
  description: z.string().min(10, 'Description must be at least 10 characters').max(3000),
  images: z.array(z.string().min(1)).min(1, 'At least one product image is required').max(6),
  price: z.number().positive('Price must be greater than 0'),
  categoryId: z.string().min(1, 'Category is required'),
  condition: z.enum(['new', 'like-new', 'used', 'refurbished']),
  location: z.string().min(2, 'Location is required').max(120),
});

// PUBLIC: Advanced search, filtering, sorting, pagination using MongoDB query operators
router.get('/', async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const {
      search = '',
      category = '',
      minPrice = '',
      maxPrice = '',
      condition = '',
      location = '',
      featured = '',
      sort = 'newest',
      page = '1',
      limit = '9',
    } = req.query as Record<string, string>;

    const filter: Record<string, unknown> = {
      status: { $in: ['approved', 'active'] },
    };

    if (search.trim()) {
      filter.$or = [
        { title: { $regex: search.trim(), $options: 'i' } },
        { description: { $regex: search.trim(), $options: 'i' } },
      ];
    }

    if (category.trim()) {
      filter.categoryId = category.trim();
    }

    if (condition.trim()) {
      const conditions = condition.split(',').map((c) => c.trim()).filter(Boolean);
      if (conditions.length === 1) {
        filter.condition = conditions[0];
      } else if (conditions.length > 1) {
        filter.condition = { $in: conditions };
      }
    }

    if (location.trim()) {
      filter.location = { $regex: location.trim(), $options: 'i' };
    }

    if (featured === 'true') {
      filter.isFeatured = true;
    }

    if (minPrice !== '' || maxPrice !== '') {
      const priceFilter: Record<string, number> = {};
      if (minPrice !== '' && !Number.isNaN(Number(minPrice))) {
        priceFilter.$gte = Number(minPrice);
      }
      if (maxPrice !== '' && !Number.isNaN(Number(maxPrice))) {
        priceFilter.$lte = Number(maxPrice);
      }
      if (Object.keys(priceFilter).length > 0) {
        filter.price = priceFilter;
      }
    }

    let sortQuery: Record<string, 1 | -1> = { createdAt: -1 };
    if (sort === 'price_asc') sortQuery = { price: 1, createdAt: -1 };
    else if (sort === 'price_desc') sortQuery = { price: -1, createdAt: -1 };
    else if (sort === 'popular') sortQuery = { views: -1, createdAt: -1 };
    else if (sort === 'newest') sortQuery = { createdAt: -1 };

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(48, Math.max(1, parseInt(limit, 10) || 9));
    const skip = (pageNum - 1) * limitNum;

    const [items, total] = await Promise.all([
      db.collection('listings').find(filter).sort(sortQuery).skip(skip).limit(limitNum).toArray(),
      db.collection('listings').countDocuments(filter),
    ]);

    // Enrich with category & seller names
    const [categories, sellers] = await Promise.all([
      db.collection('categories').find({}).toArray(),
      db
        .collection('users')
        .find(
          { $or: items.map((i) => buildIdFilter(i.sellerId)) },
          { projection: { name: 1, businessName: 1, profileImage: 1, sellerStatus: 1 } }
        )
        .toArray()
        .catch(() => []),
    ]);

    const catMap = new Map(categories.map((c) => [String(c._id), c.name]));
    const sellerMap = new Map(sellers.map((s) => [String(s._id), s]));

    const enriched = items.map((item) => {
      const seller = sellerMap.get(item.sellerId);
      return {
        ...item,
        _id: String(item._id),
        categoryName: catMap.get(item.categoryId) || 'General',
        sellerName: seller?.businessName || seller?.name || 'Verified Seller',
        sellerVerified: seller?.sellerStatus === 'approved',
      };
    });

    return sendSuccess(res, enriched, 'Listings fetched successfully', 200, {
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(total / limitNum)),
    });
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch listings');
  }
});

// SELLER: Get my listings
router.get(
  '/seller/mine',
  authenticate,
  requireApprovedSeller,
  async (req: Request, res: Response) => {
    try {
      const db = getDB();
      const listings = await db
        .collection('listings')
        .find({ sellerId: req.user!.id })
        .sort({ createdAt: -1 })
        .toArray();

      const categories = await db.collection('categories').find({}).toArray();
      const catMap = new Map(categories.map((c) => [String(c._id), c.name]));

      const enriched = listings.map((item) => ({
        ...item,
        _id: String(item._id),
        categoryName: catMap.get(item.categoryId) || 'General',
      }));

      return sendSuccess(res, enriched, 'Seller listings fetched');
    } catch (error) {
      console.error(error);
      return sendError(res, 'Failed to fetch seller listings');
    }
  }
);

// ADMIN: Get all listings across platform
router.get('/admin/all', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const { search = '', status = '', category = '', sort = 'newest' } = req.query as Record<
      string,
      string
    >;

    const filter: Record<string, unknown> = {};
    if (status) filter.status = status;
    if (category) filter.categoryId = category;
    if (search) {
      filter.$or = [
        { title: { $regex: search, $options: 'i' } },
        { location: { $regex: search, $options: 'i' } },
      ];
    }

    const sortQuery: Record<string, 1 | -1> =
      sort === 'price_asc'
        ? { price: 1 }
        : sort === 'price_desc'
          ? { price: -1 }
          : { createdAt: -1 };

    const listings = await db.collection('listings').find(filter).sort(sortQuery).toArray();
    const categories = await db.collection('categories').find({}).toArray();
    const catMap = new Map(categories.map((c) => [String(c._id), c.name]));

    const users = await db
      .collection('users')
      .find({}, { projection: { name: 1, email: 1, businessName: 1 } })
      .toArray();
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const enriched = listings.map((l) => {
      const seller = userMap.get(l.sellerId);
      return {
        ...l,
        _id: String(l._id),
        categoryName: catMap.get(l.categoryId) || 'General',
        sellerName: seller?.businessName || seller?.name || 'Unknown',
        sellerEmail: seller?.email || '',
      };
    });

    return sendSuccess(res, enriched, 'Admin listings fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch admin listings');
  }
});

// PUBLIC: Get single listing details & increment views
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid listing ID', 400);

    const db = getDB();
    const listing = await db
      .collection('listings')
      .findOneAndUpdate({ _id: oid }, { $inc: { views: 1 } }, { returnDocument: 'after' });

    if (!listing) return sendError(res, 'Listing not found', 404);

    const [category, seller, reviews] = await Promise.all([
      toObjectId(listing.categoryId)
        ? db.collection('categories').findOne({ _id: toObjectId(listing.categoryId)! })
        : null,
      db
        .collection('users')
        .findOne(buildIdFilter(listing.sellerId), {
          projection: {
            name: 1,
            profileImage: 1,
            businessName: 1,
            businessDescription: 1,
            sellerStatus: 1,
            createdAt: 1,
          },
        }),
      db.collection('reviews').find({ sellerId: listing.sellerId }).sort({ createdAt: -1 }).toArray(),
    ]);

    const avgRating =
      reviews.length > 0
        ? Number((reviews.reduce((sum, r) => sum + (r.rating || 0), 0) / reviews.length).toFixed(1))
        : 0;

    return sendSuccess(
      res,
      {
        ...listing,
        _id: String(listing._id),
        categoryName: category?.name || 'General',
        seller: seller
          ? {
              ...seller,
              _id: String(seller._id),
              avgRating,
              reviewCount: reviews.length,
            }
          : null,
        reviews: reviews.slice(0, 10),
      },
      'Listing details fetched'
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch listing details');
  }
});

// SELLER: Create listing (saves as pending for admin approval)
router.post('/', authenticate, requireApprovedSeller, async (req: Request, res: Response) => {
  try {
    const parsed = createListingSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    const db = getDB();
    const catOid = toObjectId(parsed.data.categoryId);
    if (!catOid) return sendError(res, 'Invalid category ID', 400);

    const category = await db.collection('categories').findOne({ _id: catOid, isActive: true });
    if (!category) return sendError(res, 'Selected category is invalid or inactive', 400);

    const now = new Date();
    const doc = {
      ...parsed.data,
      sellerId: req.user!.id,
      status: 'pending',
      isFeatured: false,
      views: 0,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('listings').insertOne(doc);

    return sendSuccess(
      res,
      { ...doc, _id: String(result.insertedId) },
      'Listing created and submitted for admin approval',
      201
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to create listing');
  }
});

// SELLER: Update own listing
router.patch('/:id', authenticate, requireApprovedSeller, async (req: Request, res: Response) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid listing ID', 400);

    const db = getDB();
    const listing = await db.collection('listings').findOne({ _id: oid });
    if (!listing) return sendError(res, 'Listing not found', 404);

    if (listing.sellerId !== req.user!.id && req.user!.role !== 'admin') {
      return sendError(res, 'Forbidden: You can only edit your own listings', 403);
    }

    const parsed = createListingSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    // Check if listing has confirmed/paid orders
    const activeOrdersCount = await db.collection('orders').countDocuments({
      listingId: req.params.id,
      status: { $in: ['confirmed', 'shipped', 'delivered'] },
    });

    if (activeOrdersCount > 0 && parsed.data.price !== undefined && parsed.data.price !== listing.price) {
      return sendError(
        res,
        'Cannot change the price of a listing that already has confirmed orders',
        400
      );
    }

    const updated = await db.collection('listings').findOneAndUpdate(
      { _id: oid },
      {
        $set: {
          ...parsed.data,
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' }
    );

    return sendSuccess(res, updated, 'Listing updated successfully');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to update listing');
  }
});

// SELLER or ADMIN: Delete listing (preserves historical orders)
router.delete('/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid listing ID', 400);

    const db = getDB();
    const listing = await db.collection('listings').findOne({ _id: oid });
    if (!listing) return sendError(res, 'Listing not found', 404);

    if (listing.sellerId !== req.user!.id && req.user!.role !== 'admin') {
      return sendError(res, 'Forbidden: You do not own this listing', 403);
    }

    await db.collection('listings').deleteOne({ _id: oid });

    return sendSuccess(res, null, 'Listing deleted successfully (order history preserved)');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to delete listing');
  }
});

// ADMIN: Approve or reject listing
router.patch(
  '/admin/:id/status',
  authenticate,
  requireRole('admin'),
  async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        status: z.enum(['approved', 'rejected', 'active', 'sold', 'pending']),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 'Invalid status', 400, parsed.error.flatten());
      }

      const oid = toObjectId(req.params.id);
      if (!oid) return sendError(res, 'Invalid listing ID', 400);

      const db = getDB();
      const updated = await db
        .collection('listings')
        .findOneAndUpdate(
          { _id: oid },
          { $set: { status: parsed.data.status, updatedAt: new Date() } },
          { returnDocument: 'after' }
        );

      if (!updated) return sendError(res, 'Listing not found', 404);

      if (parsed.data.status === 'approved' || parsed.data.status === 'rejected') {
        await createNotification({
          userId: updated.sellerId,
          title: `Listing ${parsed.data.status === 'approved' ? 'Approved' : 'Rejected'}`,
          message: `Your listing "${updated.title}" has been ${parsed.data.status} by an administrator.`,
          type: parsed.data.status === 'approved' ? 'success' : 'warning',
          link: '/dashboard/seller/listings',
        });
      }

      return sendSuccess(res, updated, `Listing status updated to ${parsed.data.status}`);
    } catch (error) {
      console.error(error);
      return sendError(res, 'Failed to update listing status');
    }
  }
);

// ADMIN: Feature or unfeature listing
router.patch(
  '/admin/:id/feature',
  authenticate,
  requireRole('admin'),
  async (req: Request, res: Response) => {
    try {
      const oid = toObjectId(req.params.id);
      if (!oid) return sendError(res, 'Invalid listing ID', 400);

      const db = getDB();
      const listing = await db.collection('listings').findOne({ _id: oid });
      if (!listing) return sendError(res, 'Listing not found', 404);

      const isFeatured =
        typeof req.body.isFeatured === 'boolean' ? req.body.isFeatured : !listing.isFeatured;

      await db
        .collection('listings')
        .updateOne({ _id: oid }, { $set: { isFeatured, updatedAt: new Date() } });

      return sendSuccess(res, { isFeatured }, isFeatured ? 'Listing featured' : 'Listing unfeatured');
    } catch (error) {
      console.error(error);
      return sendError(res, 'Failed to toggle featured status');
    }
  }
);

export const listingsRouter = router;
