import { resolve } from 'node:path';
import express from 'express';
import { configuredApp } from './app.mjs';

const app = configuredApp();
app.use(express.static(resolve('dist'), { setHeaders(res) {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
} }));
const port = Number(process.env.PORT) || 8080;
app.listen(port, '127.0.0.1', () => console.log('Cloud File Manager at http://127.0.0.1:' + port));
