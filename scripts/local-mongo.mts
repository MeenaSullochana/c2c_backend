/**
 * Development-only local MongoDB on 127.0.0.1:27017 with data kept in backend/.local-mongo.
 * Run `npm run db:local`, keep it open, then start the API with MONGODB_URI=mongodb://127.0.0.1:27017/c2c.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { MongoMemoryServer } from 'mongodb-memory-server';

const dbPath = resolve(process.cwd(), '.local-mongo');
mkdirSync(dbPath, { recursive: true });

const server = await MongoMemoryServer.create({
  instance: { port: 27017, dbPath, storageEngine: 'wiredTiger' },
});
console.log(`Local MongoDB ready: ${server.getUri()}c2c  (data: ${dbPath})`);

const stop = async () => {
  await server.stop({ doCleanup: false });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => undefined, 1 << 30);
