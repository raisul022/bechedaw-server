import { MongoClient, Db } from 'mongodb';
import { env } from './env.js';

const client = new MongoClient(env.mongodbUri);

let dbInstance: Db | null = null;
let connectedPromise: Promise<Db> | null = null;

export async function connectDB(): Promise<Db> {
  if (dbInstance) return dbInstance;
  if (connectedPromise) return connectedPromise;

  connectedPromise = client.connect().then(async (connectedClient) => {
    const db = connectedClient.db(env.mongodbDbName);
    dbInstance = db;

    // Ensure critical unique indexes exist
    await Promise.all([
      db.collection('users').createIndex({ email: 1 }, { unique: true }).catch(() => {}),
      db.collection('payments').createIndex({ transactionId: 1 }, { unique: true }).catch(() => {}),
      db.collection('reviews').createIndex({ orderId: 1 }, { unique: true }).catch(() => {}),
      db.collection('listings').createIndex({ status: 1, categoryId: 1, createdAt: -1 }).catch(() => {}),
    ]);

    return db;
  });

  return connectedPromise;
}

export function getDB(): Db {
  if (!dbInstance) {
    throw new Error('Database not initialized. Call connectDB() first.');
  }
  return dbInstance;
}

export function getMongoClient(): MongoClient {
  return client;
}
