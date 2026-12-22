import { Request, Response, NextFunction } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { getAuth } from '../config/auth.js';
import { getDB } from '../config/db.js';
import { sendError } from '../utils/apiResponse.js';
import { buildIdFilter } from '../utils/objectId.js';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'user' | 'seller';
  sellerStatus?: 'pending' | 'approved' | 'rejected' | null;
  isBanned?: boolean;
  profileImage?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

async function verifyBetterAuthJwt(token: string): Promise<Record<string, unknown> | null> {
  try {
    const db = getDB();
    const jwksDocs = await db.collection('jwks').find({}).toArray();
    if (!jwksDocs.length) return null;

    const keys = jwksDocs.map((doc) => {
      const publicKey = typeof doc.publicKey === 'string' ? JSON.parse(doc.publicKey) : doc.publicKey;
      return {
        ...publicKey,
        kid: publicKey.kid || doc.id || String(doc._id),
      };
    });

    const localJWKS = createLocalJWKSet({ keys });
    const { payload } = await jwtVerify(token, localJWKS);
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    const db = getDB();
    let userId: string | null = null;

    // 1. Check Bearer JWT token first (Challenge 3: BetterAuth JWT verification)
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const payload = await verifyBetterAuthJwt(token);
      if (payload && typeof payload.sub === 'string') {
        userId = payload.sub;
      }
    }

    // 2. Fallback to BetterAuth session cookie
    if (!userId) {
      const auth = getAuth();
      const session = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
      });
      if (session?.user?.id) {
        userId = session.user.id;
      }
    }

    if (!userId) {
      return sendError(res, 'Unauthorized: Authentication required', 401);
    }

    const dbUser = await db.collection('users').findOne(buildIdFilter(userId));
    if (!dbUser) {
      return sendError(res, 'Unauthorized: User account not found', 401);
    }

    if (dbUser.isBanned) {
      return sendError(res, 'Forbidden: Your account has been suspended', 403);
    }

    req.user = {
      id: String(dbUser._id),
      email: dbUser.email,
      name: dbUser.name,
      role: (dbUser.role || 'user') as 'admin' | 'user' | 'seller',
      sellerStatus: dbUser.sellerStatus || null,
      isBanned: Boolean(dbUser.isBanned),
      profileImage: dbUser.profileImage || dbUser.image || '',
    };

    return next();
  } catch (error) {
    console.error('Authentication error:', error);
    return sendError(res, 'Unauthorized: Invalid or expired token', 401);
  }
}

export function requireRole(...roles: Array<'admin' | 'user' | 'seller'>) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return sendError(res, 'Unauthorized: Authentication required', 401);
    }
    if (!roles.includes(req.user.role)) {
      return sendError(res, 'Forbidden: You do not have permission to perform this action', 403);
    }
    return next();
  };
}

export function requireApprovedSeller(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return sendError(res, 'Unauthorized: Authentication required', 401);
  }
  if (req.user.role !== 'seller' && req.user.role !== 'admin') {
    return sendError(res, 'Forbidden: Seller account required', 403);
  }
  if (req.user.role === 'seller' && req.user.sellerStatus !== 'approved') {
    return sendError(
      res,
      'Forbidden: Your seller account is pending admin approval and cannot access seller features yet',
      403
    );
  }
  return next();
}
