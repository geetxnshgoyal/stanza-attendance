// The API at Vercel. vercel.json sends everything under /api here.
import { openApp } from '../app.js';

let app;
export default {
  async fetch(req) {
    if (!process.env.DATABASE_URL) return Response.json({ error: 'DATABASE_URL is missing. Connect the Neon database to this project.' }, { status: 500 });
    app ??= openApp({ url: process.env.DATABASE_URL, env: process.env }).catch((e) => { app = null; throw e; });
    return (await app).fetch(req);
  },
};
