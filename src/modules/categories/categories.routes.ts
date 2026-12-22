import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDB } from '../../config/db.js';
import { authenticate, requireRole } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { toObjectId } from '../../utils/objectId.js';

const router = Router();

const categorySchema = z.object({
  name: z.string().min(2, 'Category name is required').max(80),
  description: z.string().min(5, 'Description is required').max(500),
  image: z.string().min(1, 'Image URL is required'),
  isActive: z.boolean().optional().default(true),
});

// PUBLIC: Get active categories with approved/active listing counts
router.get('/', async (_req: Request, res: Response) => {
  try {
    const db = getDB();
    const categories = await db
      .collection('categories')
      .find({ isActive: true })
      .sort({ name: 1 })
      .toArray();

    const listingCounts = await db
      .collection('listings')
      .aggregate([
        { $match: { status: { $in: ['approved', 'active'] } } },
        { $group: { _id: '$categoryId', count: { $sum: 1 } } },
      ])
      .toArray();

    const countMap = new Map(listingCounts.map((c) => [String(c._id), c.count as number]));

    const result = categories.map((cat) => ({
      ...cat,
      _id: String(cat._id),
      listingCount: countMap.get(String(cat._id)) || 0,
    }));

    return sendSuccess(res, result, 'Categories fetched successfully');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch categories');
  }
});

// ADMIN: Get all categories (including inactive)
router.get('/admin/all', authenticate, requireRole('admin'), async (_req: Request, res: Response) => {
  try {
    const db = getDB();
    const categories = await db.collection('categories').find({}).sort({ createdAt: -1 }).toArray();

    const listingCounts = await db
      .collection('listings')
      .aggregate([{ $group: { _id: '$categoryId', count: { $sum: 1 } } }])
      .toArray();
    const countMap = new Map(listingCounts.map((c) => [String(c._id), c.count as number]));

    const result = categories.map((cat) => ({
      ...cat,
      _id: String(cat._id),
      listingCount: countMap.get(String(cat._id)) || 0,
    }));

    return sendSuccess(res, result, 'All categories fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch categories');
  }
});

// ADMIN: Create category
router.post('/', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const parsed = categorySchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    const db = getDB();
    const existing = await db.collection('categories').findOne({
      name: { $regex: `^${parsed.data.name.trim()}$`, $options: 'i' },
    });
    if (existing) {
      return sendError(res, 'A category with this name already exists', 409);
    }

    const doc = {
      ...parsed.data,
      name: parsed.data.name.trim(),
      createdAt: new Date(),
    };
    const result = await db.collection('categories').insertOne(doc);

    return sendSuccess(res, { ...doc, _id: String(result.insertedId) }, 'Category created', 201);
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to create category');
  }
});

// ADMIN: Update category
router.patch('/:id', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid category ID', 400);

    const parsed = categorySchema.partial().safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    const db = getDB();
    const result = await db
      .collection('categories')
      .findOneAndUpdate({ _id: oid }, { $set: parsed.data }, { returnDocument: 'after' });

    if (!result) return sendError(res, 'Category not found', 404);
    return sendSuccess(res, result, 'Category updated');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to update category');
  }
});

// ADMIN: Delete category (prevent deletion if listings are attached)
router.delete('/:id', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid category ID', 400);

    const db = getDB();
    const attachedListings = await db
      .collection('listings')
      .countDocuments({ categoryId: req.params.id });

    if (attachedListings > 0) {
      return sendError(
        res,
        `Cannot delete category: ${attachedListings} listing(s) are currently attached to it.`,
        400
      );
    }

    const deleted = await db.collection('categories').deleteOne({ _id: oid });
    if (deleted.deletedCount === 0) {
      return sendError(res, 'Category not found', 404);
    }

    return sendSuccess(res, null, 'Category deleted successfully');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to delete category');
  }
});

export const categoriesRouter = router;
