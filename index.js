import { createApp } from './src/server.js';

if (process.env.VERCEL && !process.env.DATABASE_URL) {
  throw new Error('Set DATABASE_URL to a persistent PostgreSQL database on Vercel.');
}
export default (await createApp()).app;
