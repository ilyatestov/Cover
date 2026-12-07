import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isOriginAllowed, serverConfig } from './server/config.ts';
import { createApiRouter } from './server/routes/api.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// Trust single proxy hop (Cloud Run / reverse proxy) for accurate express-rate-limit IP tracking
app.set('trust proxy', 1);

// Security headers via helmet (configured to keep embedded preview iframe & canvas assets working)
app.use(
  helmet({
    frameguard: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: serverConfig.isProd
      ? {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
            imgSrc: ["'self'", 'data:', 'blob:', 'https://image.pollinations.ai'],
            connectSrc: ["'self'", 'https://image.pollinations.ai'],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            frameAncestors: ["'self'", 'https://aistudio.google.com', 'https://*.google.com', 'https://*.run.app'],
          },
        }
      : false,
  })
);

// Restricted CORS for API routes using env allowlist + same-host verification
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const reqHost =
    (typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host']
      : undefined) ?? req.headers.host;

  cors({
    origin: (origin, callback) => {
      if (isOriginAllowed(origin, reqHost)) {
        callback(null, true);
      } else {
        callback(new Error('CORS_ORIGIN_BLOCKED'));
      }
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept'],
    credentials: false,
    maxAge: 600,
  })(req, res, (err) => {
    if (err && err.message === 'CORS_ORIGIN_BLOCKED') {
      res.status(403).json({ error: 'Запрос с данного источника (Origin) запрещён политикой CORS.' });
      return;
    }
    next(err);
  });
});

// JSON body parser capped tightly (client downscales images to <=1024px JPEG before upload)
app.use(express.json({ limit: '16mb' }));

// Structured JSON error on malformed body or oversized payload
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (!err || !req.path.startsWith('/api')) {
    next(err);
    return;
  }
  const e = err as { status?: number; type?: string; message?: string };
  if (e.type === 'entity.too.large' || e.status === 413) {
    res.status(413).json({
      error: 'Слишком большой размер запроса (>16 МБ). Уменьшите изображения или число кандидатов.',
    });
    return;
  }
  if (e.type === 'entity.parse.failed' || e.status === 400) {
    res.status(400).json({ error: 'Некорректный JSON в теле запроса.' });
    return;
  }
  res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
});

app.use('/api', createApiRouter());

async function startServer() {
  const distDir = path.resolve(__dirname, 'dist');
  const httpServer = http.createServer(app);

  if (!serverConfig.isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Disable Vite's WebSocket transport (port 24678 is unreachable behind
        // Cloud Run's HTTPS proxy and HMR is disabled in this environment).
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (!transformed?.code) {
          next();
          return;
        }
        const safeCode = transformed.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR WebSocket disabled */'
        );
        res.type('application/javascript').send(safeCode);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(serverConfig.port, '0.0.0.0', () => {
    console.log(
      `SLEEVE server listening on http://localhost:${serverConfig.port} ` +
        `(models: ${serverConfig.gemini.primaryModel} -> ${serverConfig.gemini.fallbackModel})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start SLEEVE server:', err);
  process.exit(1);
});
