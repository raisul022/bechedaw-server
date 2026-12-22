import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDB } from '../../config/db.js';
import { authenticate, requireApprovedSeller, requireRole } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { buildIdFilter, toObjectId } from '../../utils/objectId.js';
import { createNotification } from '../notifications/notifications.routes.js';

const router = Router();

const createOrderSchema = z.object({
  listingId: z.string().min(1, 'Listing ID is required'),
  shippingAddress: z.object({
    fullName: z.string().min(2, 'Full name is required'),
    phone: z.string().min(6, 'Phone number is required'),
    address: z.string().min(5, 'Shipping address is required'),
    city: z.string().min(2, 'City is required'),
  }),
});

// BUYER: Place order (amount always fetched from DB)
router.post('/', authenticate, async (req: Request, res: Response) => {
  try {
    const parsed = createOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    const db = getDB();
    const listingOid = toObjectId(parsed.data.listingId);
    if (!listingOid) return sendError(res, 'Invalid listing ID', 400);

    const listing = await db.collection('listings').findOne({ _id: listingOid });
    if (!listing) return sendError(res, 'Listing not found', 404);

    if (!['approved', 'active'].includes(listing.status)) {
      return sendError(res, 'This listing is not available for purchase', 400);
    }

    if (listing.sellerId === req.user!.id) {
      return sendError(res, 'You cannot purchase your own listing', 400);
    }

    const now = new Date();
    const orderDoc = {
      buyerId: req.user!.id,
      sellerId: listing.sellerId,
      listingId: String(listing._id),
      listingSnapshot: {
        title: listing.title,
        price: listing.price,
        image: listing.images?.[0] || '',
        condition: listing.condition,
        location: listing.location,
      },
      amount: Number(listing.price), // Strictly from DB
      status: 'pending',
      paymentStatus: 'unpaid',
      shippingAddress: parsed.data.shippingAddress,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('orders').insertOne(orderDoc);

    await createNotification({
      userId: listing.sellerId,
      title: 'New Order Received',
      message: `${req.user!.name} placed an order for "${listing.title}" (৳${listing.price}).`,
      type: 'info',
      link: '/dashboard/seller/sales',
    });

    return sendSuccess(
      res,
      { ...orderDoc, _id: String(result.insertedId) },
      'Order created successfully. Proceed to payment.',
      201
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to create order');
  }
});

// BUYER / SELLER-AS-BUYER: Get my purchases
router.get('/my-purchases', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const orders = await db
      .collection('orders')
      .find({ buyerId: req.user!.id })
      .sort({ createdAt: -1 })
      .toArray();

    const orderIds = orders.map((o) => String(o._id));
    const [reviews, sellers] = await Promise.all([
      db.collection('reviews').find({ orderId: { $in: orderIds } }).toArray(),
      db
        .collection('users')
        .find(
          { $or: orders.map((o) => buildIdFilter(o.sellerId)) },
          { projection: { name: 1, businessName: 1, email: 1 } }
        )
        .toArray()
        .catch(() => []),
    ]);

    const reviewedOrderIds = new Set(reviews.map((r) => r.orderId));
    const sellerMap = new Map(sellers.map((s) => [String(s._id), s]));

    const enriched = orders.map((order) => {
      const seller = sellerMap.get(order.sellerId);
      return {
        ...order,
        _id: String(order._id),
        hasReviewed: reviewedOrderIds.has(String(order._id)),
        sellerName: seller?.businessName || seller?.name || 'Seller',
      };
    });

    return sendSuccess(res, enriched, 'Purchases fetched successfully');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch purchases');
  }
});

// SELLER: Get orders received for seller's listings
router.get(
  '/my-sales',
  authenticate,
  requireApprovedSeller,
  async (req: Request, res: Response) => {
    try {
      const db = getDB();
      const orders = await db
        .collection('orders')
        .find({ sellerId: req.user!.id })
        .sort({ createdAt: -1 })
        .toArray();

      const buyers = await db
        .collection('users')
        .find(
          { $or: orders.map((o) => buildIdFilter(o.buyerId)) },
          { projection: { name: 1, email: 1, phone: 1 } }
        )
        .toArray()
        .catch(() => []);
      const buyerMap = new Map(buyers.map((b) => [String(b._id), b]));

      const enriched = orders.map((order) => {
        const buyer = buyerMap.get(order.buyerId);
        return {
          ...order,
          _id: String(order._id),
          buyerName: buyer?.name || order.shippingAddress?.fullName || 'Buyer',
          buyerEmail: buyer?.email || '',
        };
      });

      return sendSuccess(res, enriched, 'Sales fetched successfully');
    } catch (error) {
      console.error(error);
      return sendError(res, 'Failed to fetch sales');
    }
  }
);

// ADMIN: List all orders across the platform
router.get('/admin/all', authenticate, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const { status = '', paymentStatus = '', search = '' } = req.query as Record<string, string>;

    const filter: Record<string, unknown> = {};
    if (status) filter.status = status;
    if (paymentStatus) filter.paymentStatus = paymentStatus;
    if (search.trim()) {
      const oid = toObjectId(search.trim());
      filter.$or = [
        ...(oid ? [{ _id: oid }] : []),
        { 'listingSnapshot.title': { $regex: search.trim(), $options: 'i' } },
        { 'shippingAddress.fullName': { $regex: search.trim(), $options: 'i' } },
      ];
    }

    const orders = await db.collection('orders').find(filter).sort({ createdAt: -1 }).toArray();
    const users = await db
      .collection('users')
      .find({}, { projection: { name: 1, email: 1, businessName: 1 } })
      .toArray();
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const enriched = orders.map((o) => ({
      ...o,
      _id: String(o._id),
      buyerName: userMap.get(o.buyerId)?.name || 'Buyer',
      buyerEmail: userMap.get(o.buyerId)?.email || '',
      sellerName:
        userMap.get(o.sellerId)?.businessName || userMap.get(o.sellerId)?.name || 'Seller',
    }));

    return sendSuccess(res, enriched, 'All orders fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch all orders');
  }
});

// Get single order details (buyer, seller, or admin only)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid order ID', 400);

    const db = getDB();
    const order = await db.collection('orders').findOne({ _id: oid });
    if (!order) return sendError(res, 'Order not found', 404);

    if (
      order.buyerId !== req.user!.id &&
      order.sellerId !== req.user!.id &&
      req.user!.role !== 'admin'
    ) {
      return sendError(res, 'Forbidden: You cannot view this order', 403);
    }

    const [buyer, seller, payment, review] = await Promise.all([
      db
        .collection('users')
        .findOne(buildIdFilter(order.buyerId), { projection: { name: 1, email: 1, phone: 1 } }),
      db.collection('users').findOne(buildIdFilter(order.sellerId), {
        projection: { name: 1, businessName: 1, email: 1, phone: 1 },
      }),
      db.collection('payments').findOne({ orderId: String(order._id), status: 'paid' }),
      db.collection('reviews').findOne({ orderId: String(order._id) }),
    ]);

    return sendSuccess(
      res,
      {
        ...order,
        _id: String(order._id),
        buyer,
        seller,
        payment,
        review,
      },
      'Order details fetched'
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch order details');
  }
});

// Update order status (role-checked transitions)
router.patch('/:id/status', authenticate, async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      status: z.enum(['confirmed', 'shipped', 'delivered', 'cancelled', 'refunded']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Invalid order status', 400, parsed.error.flatten());
    }

    const oid = toObjectId(req.params.id);
    if (!oid) return sendError(res, 'Invalid order ID', 400);

    const db = getDB();
    const order = await db.collection('orders').findOne({ _id: oid });
    if (!order) return sendError(res, 'Order not found', 404);

    const nextStatus = parsed.data.status;
    const isBuyer = order.buyerId === req.user!.id;
    const isSeller = order.sellerId === req.user!.id;
    const isAdmin = req.user!.role === 'admin';

    if (!isBuyer && !isSeller && !isAdmin) {
      return sendError(res, 'Forbidden: Not authorized for this order', 403);
    }

    // Validate allowed transitions per role
    if (nextStatus === 'shipped') {
      if (!isSeller && !isAdmin) {
        return sendError(res, 'Only the seller can mark an order as shipped', 403);
      }
      if (order.paymentStatus !== 'paid') {
        return sendError(res, 'Order must be paid before it can be shipped', 400);
      }
    } else if (nextStatus === 'delivered') {
      if (!isBuyer && !isSeller && !isAdmin) {
        return sendError(res, 'Unauthorized to mark delivered', 403);
      }
      if (!['confirmed', 'shipped'].includes(order.status)) {
        return sendError(res, 'Order must be confirmed or shipped before delivery', 400);
      }
    } else if (nextStatus === 'cancelled') {
      if (order.paymentStatus === 'paid' && !isAdmin) {
        return sendError(res, 'Paid orders can only be cancelled/refunded by Admin', 400);
      }
    } else if (nextStatus === 'refunded') {
      if (!isAdmin) {
        return sendError(res, 'Only administrators can process refunds', 403);
      }
    }

    const updates: Record<string, unknown> = {
      status: nextStatus,
      updatedAt: new Date(),
    };
    if (nextStatus === 'refunded') {
      updates.paymentStatus = 'refunded';
      await db
        .collection('payments')
        .updateMany({ orderId: String(order._id) }, { $set: { status: 'refunded' } });
    }

    const updated = await db
      .collection('orders')
      .findOneAndUpdate({ _id: oid }, { $set: updates }, { returnDocument: 'after' });

    const notifyTarget = isSeller ? order.buyerId : order.sellerId;
    await createNotification({
      userId: notifyTarget,
      title: `Order ${nextStatus.charAt(0).toUpperCase() + nextStatus.slice(1)}`,
      message: `Order for "${order.listingSnapshot?.title}" is now ${nextStatus}.`,
      type: nextStatus === 'delivered' ? 'success' : 'info',
      link: isSeller ? `/dashboard/user/orders/${order._id}` : '/dashboard/seller/sales',
    });

    return sendSuccess(res, updated, `Order marked as ${nextStatus}`);
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to update order status');
  }
});

export const ordersRouter = router;
