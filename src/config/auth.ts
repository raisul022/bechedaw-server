import { betterAuth } from 'better-auth';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { jwt } from 'better-auth/plugins';
import { env } from './env.js';
import { getDB } from './db.js';

function createAuth() {
  const db = getDB();

  return betterAuth({
    database: mongodbAdapter(db),
    secret: env.betterAuthSecret,
    baseURL: env.betterAuthUrl,
    trustedOrigins: [env.clientUrl, 'http://localhost:3000'],
    advanced: {
      defaultCookieAttributes: {
        sameSite: env.nodeEnv === 'production' ? 'none' : 'lax',
        secure: env.nodeEnv === 'production',
      },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
    },
    ...(env.googleClientId && env.googleClientSecret
      ? {
          socialProviders: {
            google: {
              clientId: env.googleClientId,
              clientSecret: env.googleClientSecret,
            },
          },
        }
      : {}),
    user: {
      modelName: 'users',
      additionalFields: {
        role: {
          type: 'string',
          defaultValue: 'user',
          input: true,
        },
        sellerStatus: {
          type: 'string',
          required: false,
          input: false,
        },
        profileImage: {
          type: 'string',
          required: false,
          defaultValue: '',
          input: true,
        },
        phone: {
          type: 'string',
          required: false,
          defaultValue: '',
          input: true,
        },
        address: {
          type: 'string',
          required: false,
          defaultValue: '',
          input: true,
        },
        businessName: {
          type: 'string',
          required: false,
          defaultValue: '',
          input: true,
        },
        businessDescription: {
          type: 'string',
          required: false,
          defaultValue: '',
          input: true,
        },
        isBanned: {
          type: 'boolean',
          defaultValue: false,
          input: false,
        },
        wishlist: {
          type: 'string[]',
          defaultValue: [],
          input: false,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            // Never allow self-registration as admin
            const requestedRole = user.role === 'seller' ? 'seller' : 'user';
            const sellerStatus = requestedRole === 'seller' ? 'pending' : undefined;

            return {
              data: {
                ...user,
                role: requestedRole,
                sellerStatus,
                profileImage: user.profileImage || (user as Record<string, unknown>).image || '',
                phone: user.phone || '',
                address: user.address || '',
                businessName: user.businessName || '',
                businessDescription: user.businessDescription || '',
                isBanned: false,
                wishlist: [],
              },
            };
          },
        },
      },
    },
    plugins: [
      jwt({
        jwt: {
          expirationTime: '7d',
        },
      }),
    ],
  });
}

let authInstance: ReturnType<typeof createAuth> | null = null;

export function getAuth(): ReturnType<typeof createAuth> {
  if (!authInstance) {
    authInstance = createAuth();
  }
  return authInstance;
}
