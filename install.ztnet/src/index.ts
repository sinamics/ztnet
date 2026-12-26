import dotenv from 'dotenv';
dotenv.config({ quiet: true });
import http from 'http';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { getBashInstaller } from './routes/getBashInstaller';
import { getBetaInstaller } from './routes/getBetaInstaller';
import path from 'path';
import { getHealth } from './routes/health';

const getRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 60 minutes
  limit: 1500, // Limit each IP to 100 requests per `window` (here, per 15 minutes)
  message: "echo 'Too many installation requests, please try again after an hour\n'",
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
});

const getHealthLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 60 minutes
  limit: 200, // Limit each IP to 100 requests per `window` (here, per 15 minutes)
  message: "echo 'Too many health requests, please try again after an hour\n'",
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
});

const app = express();
app.enable('trust proxy');
app.set('trust proxy', 'loopback');

http.createServer(app);

app.get('/health', getHealthLimiter, getHealth);
app.get('/beta', getRateLimiter, getBetaInstaller);
app.get('/', getRateLimiter, getBashInstaller);
app.get('*path', getRateLimiter, (_, res) => res.download(path.join(__dirname, '..', 'bash/error.sh'), 'error.sh'));

app.listen(9090, () => {
  console.log('running:: ', process.env.NODE_ENV);
  console.log('Backend server listen at: ' + 9090);
});
