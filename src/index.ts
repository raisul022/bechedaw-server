import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import { connectDB } from './config/db.js';
import { env } from './config/env.js';
import { getAuth } from './config/auth.js';
import { usersRouter } from './modules/users/users.routes.js';
import { sellerApplicationsRouter } from './modules/sellerApplications/sellerApplications.routes.js';
import { categoriesRouter } from './modules/categories/categories.routes.js';
import { listingsRouter } from './modules/listings/listings.routes.js';
import { ordersRouter } from './modules/orders/orders.routes.js';
import { paymentsRouter } from './modules/payments/payments.routes.js';
import { reviewsRouter } from './modules/reviews/reviews.routes.js';
import { analyticsRouter } from './modules/analytics/analytics.routes.js';
import { aiRouter } from './modules/ai/ai.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { sendError, sendSuccess } from './utils/apiResponse.js';

const app = express();

// CORS configured for frontend client + credentials
app.use(
  cors({
    origin: [env.clientUrl, 'http://localhost:3000'],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

// Ensure DB is connected for every request (serverless & standard friendly)
app.use(async (_req: Request, _res: Response, next: NextFunction) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    next(err);
  }
});

// Mount BetterAuth BEFORE express.json()
app.all('/api/auth/{*any}', (req: Request, res: Response) => {
  const auth = getAuth();
  return toNodeHandler(auth)(req, res);
});

app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  return sendSuccess(res, { status: 'ok', service: 'Bechedaw.com API' }, 'Server is healthy');
});

app.get('/', (_req: Request, res: Response) => {
  return sendSuccess(res, { name: 'Bechedaw.com API', version: '1.0.0' }, 'Welcome to Bechedaw API');
});

// Modular API routes
app.use('/api/users', usersRouter);
app.use('/api/seller-applications', sellerApplicationsRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/listings', listingsRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/reviews', reviewsRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/ai', aiRouter);
app.use('/api/notifications', notificationsRouter);

// 404 handler
app.use((_req: Request, res: Response) => {
  return sendError(res, 'API route not found', 404);
});

// Global error handler
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Unhandled server error:', err);
  return sendError(res, err.message || 'Internal Server Error', 500);
});

if (process.env.VERCEL !== '1') {
  connectDB()
    .then(() => {
      app.listen(env.port, () => {
        console.log(`Bechedaw.com server running on http://localhost:${env.port}`);
      });
    })
    .catch((err) => {
      console.error('Failed to connect to MongoDB:', err);
      process.exit(1);
    });
}

export default app;
