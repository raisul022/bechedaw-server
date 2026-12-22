import { Router, Request, Response } from 'express';
import Stripe from 'stripe';
import crypto from 'crypto';
import { z } from 'zod';
import { getDB } from '../../config/db.js';
import { env } from '../../config/env.js';
import { authenticate, requireRole } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { toObjectId } from '../../utils/objectId.js';
import { createNotification } from '../notifications/notifications.routes.js';

const router = Router();

const hasRealStripeKey =
  Boolean(env.stripeSecretKey) &&
  env.stripeSecretKey.startsWith('sk_') &&
  !env.stripeSecretKey.includes('replace');

const stripe = hasRealStripeKey ? new Stripe(env.stripeSecretKey) : null;

// Create Stripe Checkout Session (or test gateway session if Stripe key is not configured)
router.post('/create-checkout-session', authenticate, async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      orderId: z.string().min(1, 'Order ID is required'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Validation failed', 400, parsed.error.flatten());
    }

    const oid = toObjectId(parsed.data.orderId);
    if (!oid) return sendError(res, 'Invalid order ID', 400);

    const db = getDB();
    const order = await db.collection('orders').findOne({ _id: oid });
    if (!order) return sendError(res, 'Order not found', 404);

    if (order.buyerId !== req.user!.id) {
      return sendError(res, 'Forbidden: You can only pay for your own orders', 403);
    }

    if (order.status === 'cancelled' || order.status === 'refunded') {
      return sendError(res, 'Cannot initiate payment for a cancelled or refunded order', 400);
    }

    if (order.paymentStatus === 'paid') {
      return sendError(res, 'This order has already been paid', 409);
    }

    const existingPaid = await db.collection('payments').findOne({
      orderId: String(order._id),
      status: 'paid',
    });
    if (existingPaid) {
      return sendError(res, 'Duplicate payment prevented: Order already has a verified payment', 409);
    }

    // Retrieve final amount strictly from DB
    const amount = Number(order.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return sendError(res, 'Invalid order amount', 400);
    }

    if (stripe) {
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer_email: req.user!.email,
        line_items: [
          {
            price_data: {
              currency: 'bdt',
              product_data: {
                name: order.listingSnapshot?.title || 'Bechedaw Marketplace Item',
                description: `Order #${String(order._id)}`,
              },
              unit_amount: Math.round(amount * 100),
            },
            quantity: 1,
          },
        ],
        metadata: {
          orderId: String(order._id),
          buyerId: req.user!.id,
        },
        success_url: `${env.clientUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}&order_id=${String(order._id)}`,
        cancel_url: `${env.clientUrl}/checkout/cancel?order_id=${String(order._id)}`,
      });

      // Record pending payment attempt
      const txId = `TXN-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      await db.collection('payments').insertOne({
        orderId: String(order._id),
        buyerId: order.buyerId,
        sellerId: order.sellerId,
        transactionId: txId,
        stripeSessionId: session.id,
        amount,
        method: 'stripe',
        status: 'pending',
        gatewayResponse: { sessionId: session.id },
        createdAt: new Date(),
      });

      return sendSuccess(
        res,
        { url: session.url, sessionId: session.id, mode: 'stripe' },
        'Stripe checkout session created'
      );
    }

    // Sandbox test mode when STRIPE_SECRET_KEY is not configured in environment
    const demoSessionId = `demo_sess_${crypto.randomBytes(8).toString('hex')}`;
    const txId = `TXN-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    await db.collection('payments').insertOne({
      orderId: String(order._id),
      buyerId: order.buyerId,
      sellerId: order.sellerId,
      transactionId: txId,
      stripeSessionId: demoSessionId,
      amount,
      method: 'stripe-test',
      status: 'pending',
      gatewayResponse: { sessionId: demoSessionId, mode: 'sandbox' },
      createdAt: new Date(),
    });

    return sendSuccess(
      res,
      {
        url: `${env.clientUrl}/checkout/success?session_id=${demoSessionId}&order_id=${String(order._id)}`,
        sessionId: demoSessionId,
        mode: 'sandbox',
      },
      'Test checkout session created'
    );
  } catch (error) {
    console.error('Payment session error:', error);
    return sendError(res, 'Failed to create checkout session');
  }
});

// Server-side payment verification callback
router.post('/verify', authenticate, async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      sessionId: z.string().min(1),
      orderId: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Invalid verification payload', 400, parsed.error.flatten());
    }

    const { sessionId, orderId } = parsed.data;
    const oid = toObjectId(orderId);
    if (!oid) return sendError(res, 'Invalid order ID', 400);

    const db = getDB();
    const order = await db.collection('orders').findOne({ _id: oid });
    if (!order) return sendError(res, 'Order not found', 404);

    if (order.buyerId !== req.user!.id && req.user!.role !== 'admin') {
      return sendError(res, 'Forbidden: Not authorized to verify this payment', 403);
    }

    // Prevent duplicate processing
    if (order.paymentStatus === 'paid') {
      const existingPayment = await db
        .collection('payments')
        .findOne({ orderId: String(order._id), status: 'paid' });
      return sendSuccess(
        res,
        { order, payment: existingPayment },
        'Payment already verified for this order'
      );
    }

    let verified = false;
    let gatewayResponse: Record<string, unknown> = {};

    if (stripe && !sessionId.startsWith('demo_sess_')) {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.payment_status === 'paid' && session.metadata?.orderId === String(order._id)) {
        verified = true;
        gatewayResponse = {
          id: session.id,
          payment_intent: session.payment_intent,
          payment_status: session.payment_status,
          amount_total: session.amount_total,
        };
      }
    } else if (sessionId.startsWith('demo_sess_')) {
      const pendingTx = await db.collection('payments').findOne({
        orderId: String(order._id),
        stripeSessionId: sessionId,
      });
      if (pendingTx) {
        verified = true;
        gatewayResponse = { id: sessionId, payment_status: 'paid', mode: 'sandbox' };
      }
    }

    if (!verified) {
      await db
        .collection('payments')
        .updateOne({ stripeSessionId: sessionId }, { $set: { status: 'failed' } });
      return sendError(res, 'Payment verification failed at gateway', 400);
    }

    // Update or create payment record
    const existingPending = await db.collection('payments').findOne({ stripeSessionId: sessionId });
    let paymentDoc;
    if (existingPending) {
      paymentDoc = await db.collection('payments').findOneAndUpdate(
        { _id: existingPending._id },
        {
          $set: {
            status: 'paid',
            gatewayResponse,
            verifiedAt: new Date(),
          },
        },
        { returnDocument: 'after' }
      );
    } else {
      const txId = `TXN-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      const newPayment = {
        orderId: String(order._id),
        buyerId: order.buyerId,
        sellerId: order.sellerId,
        transactionId: txId,
        stripeSessionId: sessionId,
        amount: order.amount,
        method: 'stripe',
        status: 'paid',
        gatewayResponse,
        createdAt: new Date(),
        verifiedAt: new Date(),
      };
      const ins = await db.collection('payments').insertOne(newPayment);
      paymentDoc = { ...newPayment, _id: ins.insertedId };
    }

    // Update order to paid & confirmed
    const updatedOrder = await db.collection('orders').findOneAndUpdate(
      { _id: oid },
      {
        $set: {
          paymentStatus: 'paid',
          status: 'confirmed',
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' }
    );

    // Mark listing as sold
    const listingOid = toObjectId(order.listingId);
    if (listingOid) {
      await db
        .collection('listings')
        .updateOne({ _id: listingOid }, { $set: { status: 'sold', updatedAt: new Date() } });
    }

    // Notify buyer and seller
    await Promise.all([
      createNotification({
        userId: order.buyerId,
        title: 'Payment Successful',
        message: `Your payment of ৳${order.amount} for "${order.listingSnapshot?.title}" was verified.`,
        type: 'success',
        link: `/dashboard/user/orders/${order._id}`,
      }),
      createNotification({
        userId: order.sellerId,
        title: 'Order Paid — Ready to Ship',
        message: `Payment confirmed for "${order.listingSnapshot?.title}". Please ship the item soon.`,
        type: 'success',
        link: '/dashboard/seller/sales',
      }),
    ]);

    return sendSuccess(
      res,
      { order: updatedOrder, payment: paymentDoc },
      'Payment verified and order confirmed'
    );
  } catch (error) {
    console.error('Payment verify error:', error);
    return sendError(res, 'Failed to verify payment');
  }
});

// Get payment history for current user (as buyer or seller)
router.get('/my-payments', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const payments = await db
      .collection('payments')
      .find({
        $or: [{ buyerId: req.user!.id }, { sellerId: req.user!.id }],
      })
      .sort({ createdAt: -1 })
      .toArray();

    return sendSuccess(res, payments, 'Payment history fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch payment history');
  }
});

// ADMIN: View all transactions
router.get('/admin/all', authenticate, requireRole('admin'), async (_req: Request, res: Response) => {
  try {
    const db = getDB();
    const payments = await db.collection('payments').find({}).sort({ createdAt: -1 }).toArray();
    const users = await db
      .collection('users')
      .find({}, { projection: { name: 1, email: 1, businessName: 1 } })
      .toArray();
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const enriched = payments.map((p) => ({
      ...p,
      _id: String(p._id),
      buyerName: userMap.get(p.buyerId)?.name || 'Buyer',
      sellerName: userMap.get(p.sellerId)?.businessName || userMap.get(p.sellerId)?.name || 'Seller',
    }));

    return sendSuccess(res, enriched, 'All transactions fetched');
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch transactions');
  }
});

export const paymentsRouter = router;
