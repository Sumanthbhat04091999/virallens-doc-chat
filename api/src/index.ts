// Vercel entrypoint: Vercel detects this Express app and serves it as one function.
import express from 'express';
import { createApp } from './create-app.js';
import { createDefaultDeps } from './bootstrap.js';

const app: express.Express = createApp(createDefaultDeps());

export default app;
