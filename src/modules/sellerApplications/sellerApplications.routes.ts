import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDB } from '../../config/db.js';
import { authenticate, requireRole } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { buildIdFilter, toObjectId } from '../../utils/objectId.js';
import { createNotification } from '../notifications/notifications.routes.js';

const router = Router();

const applySchema = z.object({
  businessName: z.string().min(2, 'Business name is required').max(150),
  businessDescription: z.string().min(10, 'Description must be at least 10 characters').max(1500),
  nidOrDocument: z.string().min(3, 'NID or verification document is required').max(500),
});

// Submit a seller application (for existing users)
router.post('/', authenticate, async (req: Request, res: Response) => {
  try {
    if (req.user!.role === 'seller' && req.user!.sellerStatus === 'approved') {
      return sendError(res, 'You are already an approved seller', 400);
    }

    const parsed = applySchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    const db = getDB();
    const existingPending = await db.collection('sellerApplications').findOne({
      userId: req.user!.id,
      status: 'pending',
    });

    if (existingPending) {
      return sendError(res, 'You already have a pending seller application', 409);
    }

    const doc = {
      userId: req.user!.id,
      businessName: parsed.data.businessName,
      businessDescription: parsed.data.businessDescription,
      nidOrDocument: parsed.data.nidOrDocument,
      status: 'pending',
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date(),
    };

    const result = await db.collection('sellerApplications').insertOne(doc);

    return sendSuccess(
      res,
      { ...doc, _id: result.insertedId },
      'Seller application submitted successfully',
      201
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to submit seller application');
  }
});

// Get current user's seller application
router.get('/me', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const application = await db
      .collection('sellerApplications')
      .find({ userId: req.user!.id })
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray();

    return sendSuccess(res, application[0] || null, 'Seller application fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch seller application');
  }
});

// ADMIN: List all seller applications
router.get('/', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const { status = '' } = req.query as Record<string, string>;
    const match: Record<string, unknown> = {};
    if (status) match.status = status;

    const apps = await db
      .collection('sellerApplications')
      .find(match)
      .sort({ createdAt: -1 })
      .toArray();

    // Enrich with applicant details
    const userIds = apps.map((a) => a.userId);
    const users = await db
      .collection('users')
      .find(
        {
          $or: userIds.map((id) => buildIdFilter(id)),
        },
        { projection: { password: 0 } }
      )
      .toArray();

    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const enriched = apps.map((app) => ({
      ...app,
      applicant: userMap.get(app.userId) || null,
    }));

    return sendSuccess(res, enriched, 'Seller applications fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch seller applications');
  }
});

// ADMIN: Approve or reject a seller application
router.patch(
  '/:id/decision',
  authenticate,
  requireRole('admin'),
  async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        status: z.enum(['approved', 'rejected']),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 'Invalid decision status', 400, parsed.error.flatten());
      }

      const db = getDB();
      const oid = toObjectId(req.params.id);
      if (!oid) return sendError(res, 'Invalid application ID', 400);

      const application = await db.collection('sellerApplications').findOne({ _id: oid });
      if (!application) return sendError(res, 'Application not found', 404);

      const decision = parsed.data.status;

      await db.collection('sellerApplications').updateOne(
        { _id: oid },
        {
          $set: {
            status: decision,
            reviewedBy: req.user!.id,
            reviewedAt: new Date(),
          },
        }
      );

      if (decision === 'approved') {
        await db.collection('users').updateOne(buildIdFilter(application.userId), {
          $set: {
            role: 'seller',
            sellerStatus: 'approved',
            businessName: application.businessName,
            businessDescription: application.businessDescription,
            updatedAt: new Date(),
          },
        });

        await createNotification({
          userId: application.userId,
          title: 'Seller Application Approved!',
          message:
            'Congratulations! Your seller application has been approved. You can now create listings and manage your seller dashboard.',
          type: 'success',
          link: '/dashboard/seller',
        });
      } else {
        await db.collection('users').updateOne(buildIdFilter(application.userId), {
          $set: {
            sellerStatus: 'rejected',
            updatedAt: new Date(),
          },
        });

        await createNotification({
          userId: application.userId,
          title: 'Seller Application Rejected',
          message:
            'Your seller application was not approved at this time. Please review your details and feel free to apply again.',
          type: 'error',
          link: '/dashboard/user/become-seller',
        });
      }

      return sendSuccess(res, { status: decision }, `Application ${decision} successfully`);
    } catch (error) {
      console.error(error);
      return sendError(res, 'Failed to process seller application');
    }
  }
);

export const sellerApplicationsRouter = router;
