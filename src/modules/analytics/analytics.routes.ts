import { Router, Request, Response } from 'express';
import { getDB } from '../../config/db.js';
import { authenticate, requireApprovedSeller, requireRole } from '../../middlewares/auth.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { buildIdFilter } from '../../utils/objectId.js';

const router = Router();

// USER DASHBOARD ANALYTICS (MongoDB Aggregation)
router.get('/user', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getDB();
    const userId = req.user!.id;

    const [orderStats, recentOrders, recentReviews, userDoc] = await Promise.all([
      db
        .collection('orders')
        .aggregate([
          { $match: { buyerId: userId } },
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              totalSpent: {
                $sum: {
                  $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0],
                },
              },
            },
          },
          { $project: { _id: 0, totalOrders: 1, totalSpent: 1 } },
        ])
        .toArray(),
      db.collection('orders').find({ buyerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
      db.collection('reviews').find({ reviewerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
      db.collection('users').findOne(buildIdFilter(userId), { projection: { wishlist: 1 } }),
    ]);

    const stats = orderStats[0] || { totalOrders: 0, totalSpent: 0 };

    return sendSuccess(
      res,
      {
        totalOrders: stats.totalOrders,
        totalSpent: stats.totalSpent,
        wishlistCount: Array.isArray(userDoc?.wishlist) ? userDoc.wishlist.length : 0,
        recentOrders,
        recentReviews,
      },
      'User analytics fetched'
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch user analytics');
  }
});

// SELLER DASHBOARD ANALYTICS (MongoDB Aggregation)
router.get(
  '/seller',
  authenticate,
  requireApprovedSeller,
  async (req: Request, res: Response) => {
    try {
      const db = getDB();
      const sellerId = req.user!.id;

      const [listingStats, orderStats, monthlyRevenue, recentOrders] = await Promise.all([
        db
          .collection('listings')
          .aggregate([
            { $match: { sellerId } },
            {
              $group: {
                _id: '$status',
                count: { $sum: 1 },
              },
            },
          ])
          .toArray(),
        db
          .collection('orders')
          .aggregate([
            { $match: { sellerId } },
            {
              $group: {
                _id: null,
                totalOrders: { $sum: 1 },
                totalRevenue: {
                  $sum: {
                    $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0],
                  },
                },
                pendingShipments: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $eq: ['$paymentStatus', 'paid'] },
                          { $eq: ['$status', 'confirmed'] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
            {
              $project: {
                _id: 0,
                totalOrders: 1,
                totalRevenue: 1,
                pendingShipments: 1,
              },
            },
          ])
          .toArray(),
        db
          .collection('orders')
          .aggregate([
            { $match: { sellerId, paymentStatus: 'paid' } },
            {
              $group: {
                _id: {
                  year: { $year: '$createdAt' },
                  month: { $month: '$createdAt' },
                },
                revenue: { $sum: '$amount' },
                orders: { $sum: 1 },
              },
            },
            { $sort: { '_id.year': 1, '_id.month': 1 } },
            {
              $project: {
                _id: 0,
                month: {
                  $concat: [
                    { $toString: '$_id.year' },
                    '-',
                    {
                      $cond: [
                        { $lt: ['$_id.month', 10] },
                        { $concat: ['0', { $toString: '$_id.month' }] },
                        { $toString: '$_id.month' },
                      ],
                    },
                  ],
                },
                revenue: 1,
                orders: 1,
              },
            },
          ])
          .toArray(),
        db.collection('orders').find({ sellerId }).sort({ createdAt: -1 }).limit(5).toArray(),
      ]);

      const statusCounts: Record<string, number> = {
        active: 0,
        approved: 0,
        pending: 0,
        sold: 0,
        rejected: 0,
      };
      for (const item of listingStats) {
        statusCounts[String(item._id)] = item.count;
      }

      const activeListings = (statusCounts.active || 0) + (statusCounts.approved || 0);
      const totalListings = Object.values(statusCounts).reduce((a, b) => a + b, 0);
      const ord = orderStats[0] || { totalOrders: 0, totalRevenue: 0, pendingShipments: 0 };

      return sendSuccess(
        res,
        {
          listings: {
            total: totalListings,
            active: activeListings,
            pending: statusCounts.pending || 0,
            sold: statusCounts.sold || 0,
          },
          totalOrders: ord.totalOrders,
          totalRevenue: ord.totalRevenue,
          pendingShipments: ord.pendingShipments,
          monthlyRevenue,
          recentOrders,
        },
        'Seller analytics fetched'
      );
    } catch (error) {
      console.error(error);
      return sendError(res, 'Failed to fetch seller analytics');
    }
  }
);

// ADMIN DASHBOARD ANALYTICS (MongoDB Aggregation Pipelines)
router.get('/admin', authenticate, requireRole('admin'), async (_req: Request, res: Response) => {
  try {
    const db = getDB();

    const [
      userCounts,
      listingStatusDist,
      orderTotals,
      popularCategories,
      monthlyTrends,
      sellerAppStats,
      topSellers,
    ] = await Promise.all([
      // 1. Users & Sellers count
      db
        .collection('users')
        .aggregate([
          {
            $group: {
              _id: { role: '$role', sellerStatus: '$sellerStatus' },
              count: { $sum: 1 },
            },
          },
        ])
        .toArray(),

      // 2. Listing status distribution
      db
        .collection('listings')
        .aggregate([
          {
            $group: {
              _id: '$status',
              count: { $sum: 1 },
            },
          },
          { $project: { _id: 0, status: '$_id', count: 1 } },
        ])
        .toArray(),

      // 3. Total Orders & Revenue
      db
        .collection('orders')
        .aggregate([
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              totalRevenue: {
                $sum: {
                  $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0],
                },
              },
            },
          },
          { $project: { _id: 0, totalOrders: 1, totalRevenue: 1 } },
        ])
        .toArray(),

      // 4. Most popular categories by listing count (with $lookup)
      db
        .collection('listings')
        .aggregate([
          {
            $group: {
              _id: '$categoryId',
              count: { $sum: 1 },
            },
          },
          { $sort: { count: -1 } },
          { $limit: 6 },
          {
            $addFields: {
              catObjId: {
                $convert: { input: '$_id', to: 'objectId', onError: null, onNull: null },
              },
            },
          },
          {
            $lookup: {
              from: 'categories',
              localField: 'catObjId',
              foreignField: '_id',
              as: 'categoryInfo',
            },
          },
          {
            $project: {
              _id: 0,
              categoryId: '$_id',
              name: { $ifNull: [{ $arrayElemAt: ['$categoryInfo.name', 0] }, 'General'] },
              count: 1,
            },
          },
        ])
        .toArray(),

      // 5. Monthly order & revenue trends
      db
        .collection('orders')
        .aggregate([
          {
            $group: {
              _id: {
                year: { $year: '$createdAt' },
                month: { $month: '$createdAt' },
              },
              orders: { $sum: 1 },
              revenue: {
                $sum: {
                  $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0],
                },
              },
            },
          },
          { $sort: { '_id.year': 1, '_id.month': 1 } },
          {
            $project: {
              _id: 0,
              month: {
                $concat: [
                  { $toString: '$_id.year' },
                  '-',
                  {
                    $cond: [
                      { $lt: ['$_id.month', 10] },
                      { $concat: ['0', { $toString: '$_id.month' }] },
                      { $toString: '$_id.month' },
                    ],
                  },
                ],
              },
              orders: 1,
              revenue: 1,
            },
          },
        ])
        .toArray(),

      // 6. Seller application counts
      db
        .collection('sellerApplications')
        .aggregate([
          {
            $group: {
              _id: '$status',
              count: { $sum: 1 },
            },
          },
          { $project: { _id: 0, status: '$_id', count: 1 } },
        ])
        .toArray(),

      // 7. Revenue per seller
      db
        .collection('orders')
        .aggregate([
          { $match: { paymentStatus: 'paid' } },
          {
            $group: {
              _id: '$sellerId',
              orders: { $sum: 1 },
              revenue: { $sum: '$amount' },
            },
          },
          { $sort: { revenue: -1 } },
          { $limit: 5 },
        ])
        .toArray(),
    ]);

    let totalUsers = 0;
    let totalSellers = 0;
    let pendingSellers = 0;
    let approvedSellers = 0;

    for (const u of userCounts) {
      if (u._id?.role === 'user') totalUsers += u.count;
      if (u._id?.role === 'seller') {
        totalSellers += u.count;
        if (u._id?.sellerStatus === 'pending') pendingSellers += u.count;
        if (u._id?.sellerStatus === 'approved') approvedSellers += u.count;
      }
    }

    const listingMap: Record<string, number> = {
      active: 0,
      pending: 0,
      sold: 0,
      rejected: 0,
    };
    for (const l of listingStatusDist) {
      if (l.status === 'approved' || l.status === 'active') listingMap.active += l.count;
      else if (l.status === 'pending') listingMap.pending += l.count;
      else if (l.status === 'sold') listingMap.sold += l.count;
      else if (l.status === 'rejected') listingMap.rejected += l.count;
    }

    const ord = orderTotals[0] || { totalOrders: 0, totalRevenue: 0 };

    return sendSuccess(
      res,
      {
        totalUsers,
        totalSellers,
        pendingSellers,
        approvedSellers,
        listings: {
          total: listingMap.active + listingMap.pending + listingMap.sold + listingMap.rejected,
          ...listingMap,
        },
        totalOrders: ord.totalOrders,
        totalRevenue: ord.totalRevenue,
        popularCategories,
        monthlyTrends,
        sellerApplications: sellerAppStats,
        topSellers,
      },
      'Admin analytics fetched'
    );
  } catch (error) {
    console.error(error);
    return sendError(res, 'Failed to fetch admin analytics');
  }
});

export const analyticsRouter = router;
