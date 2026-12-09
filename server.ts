import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { createServer as createViteServer } from 'vite';
import { assertProductionStartupConfig, env, isPlaceholderMongoUri } from './server/src/config/env.ts';
import {
  expireAbandonedOnlineOrders,
  reconcileOrphanedOrdersAndInventory,
  reconcilePendingGatewayRefunds,
} from './server/src/modules/orders/orderExpiration.service.ts';
import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseStatus,
  getPublicDatabaseStatus,
  isDatabaseInitializing,
  registerDatabaseReadyCallback,
} from './server/src/database/connection.ts';
import { seedDatabaseIfNeeded } from './server/src/database/seed.ts';
import { errorHandler } from './server/src/middleware/error.middleware.ts';
import adminAuthRoutes from './server/src/modules/auth/adminAuth.routes.ts';
import authRoutes from './server/src/modules/auth/auth.routes.ts';
import cartRoutes from './server/src/modules/cart/cart.routes.ts';
import catalogRoutes from './server/src/modules/catalog/catalog.routes.ts';
import { CategoryModel, ProductModel } from './server/src/modules/catalog/catalog.model.ts';
import {
  BlogPostModel,
  StaticPageModel,
  StoreSettingsModel,
} from './server/src/modules/cms/cms.model.ts';
import cmsRoutes from './server/src/modules/cms/cms.routes.ts';
import {
  adminSlideshowRouter,
  publicSlideshowRouter,
} from './server/src/modules/cms/slideshow.routes.ts';
import footerRoutes from './server/src/modules/footer/footer.routes.ts';
import inventoryRoutes from './server/src/modules/inventory/inventory.routes.ts';
import marketingRoutes from './server/src/modules/marketing/marketing.routes.ts';
import navigationRoutes from './server/src/modules/navigation/navigation.routes.ts';
import ordersRoutes from './server/src/modules/orders/orders.routes.ts';
import paymentsRoutes from './server/src/modules/payments/payments.routes.ts';
import qaRoutes from './server/src/modules/reviews/qa.routes.ts';
import reviewsRoutes from './server/src/modules/reviews/reviews.routes.ts';
import searchRoutes from './server/src/modules/search/search.routes.ts';
import supportRoutes from './server/src/modules/support/support.routes.ts';
import usersRoutes from './server/src/modules/users/users.routes.ts';
import {
  extractCanonicalRequestPath,
  resolveHttpRequestLogLevel,
  writeStructuredLog,
} from './server/src/services/logger.service.ts';
import {
  buildRobotsTxt,
  buildSitemapXml,
  injectRouteSeoIntoHtml,
  resolveAbsoluteAssetUrl,
  resolveRouteSeoMetadata,
  type SitemapUrlEntry,
} from './server/src/services/seo.service.ts';

async function bootstrapServer() {
  assertProductionStartupConfig(env);
  const app = express();
  app.set('trust proxy', 1);
  let isShuttingDown = false;

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          objectSrc: ["'none'"],
          scriptSrc: env.isProd
            ? ["'self'"]
            : ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          connectSrc: env.isProd ? ["'self'", 'https:'] : ["'self'", 'https:', 'ws:', 'wss:'],
          frameSrc: [
            "'self'",
            'https://www.youtube.com',
            'https://www.youtube-nocookie.com',
            'https://player.vimeo.com',
            'https://sandbox.sslcommerz.com',
            'https://securepay.sslcommerz.com',
          ],
          mediaSrc: ["'self'", 'https:', 'blob:', 'data:'],
          frameAncestors: env.isProd
            ? ["'self'"]
            : ["'self'", 'https://aistudio.google.com', 'https://*.googleusercontent.com', 'https://*.run.app'],
        },
      },
      frameguard: env.isProd ? { action: 'sameorigin' } : false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    })
  );

  app.use((req, res, next) => {
    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && /^[a-zA-Z0-9._-]{8,64}$/.test(incomingId)
        ? incomingId
        : crypto.randomUUID();
    (req as express.Request & { requestId?: string }).requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const requestPath = extractCanonicalRequestPath(req.originalUrl, req.path);
    const startedAt = Date.now();
    res.on('finish', () => {
      if (requestPath.startsWith('/api') || res.statusCode >= 500) {
        const level = resolveHttpRequestLogLevel({
          statusCode: res.statusCode,
          mongodbConfigured: Boolean(env.mongodbUri && !isPlaceholderMongoUri(env.mongodbUri)),
          dbInitializing: isDatabaseInitializing(),
        });
        writeStructuredLog(level, 'http_request', {
          requestId,
          method: req.method,
          path: requestPath,
          statusCode: res.statusCode,
          durationMs: Date.now() - startedAt,
        });
      }
    });
    next();
  });

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalizedOrigin = origin.replace(/\/$/, '');
        const isLocalhost =
          !env.isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalizedOrigin);
        const isAiStudioPreview =
          !env.isProd &&
          /^https:\/\/ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(normalizedOrigin);
        const allowed =
          normalizedOrigin === env.appUrl ||
          env.allowedCorsOrigins.includes(normalizedOrigin) ||
          isLocalhost ||
          isAiStudioPreview;
        callback(null, allowed);
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser());

  let isSweepRunning = false;
  let hasRunInitialSeed = false;
  let startupTasksInFlight = false;

  const runMaintenanceSweeps = async () => {
    if (isShuttingDown || isSweepRunning || !getDatabaseStatus().connected) return;
    isSweepRunning = true;
    try {
      await expireAbandonedOnlineOrders();
      await reconcileOrphanedOrdersAndInventory();
      await reconcilePendingGatewayRefunds();
    } catch (err) {
      console.error(
        '[Order & Refund Reconciliation Sweep Error]',
        err instanceof Error ? err.message : err
      );
    } finally {
      isSweepRunning = false;
    }
  };

  registerDatabaseReadyCallback(async () => {
    if (isShuttingDown || startupTasksInFlight || !getDatabaseStatus().connected) return;
    startupTasksInFlight = true;
    try {
      if (!hasRunInitialSeed) {
        try {
          await seedDatabaseIfNeeded({ forceCatalog: false });
          hasRunInitialSeed = true;
        } catch (err) {
          console.error('[Startup Seed Warning]', err instanceof Error ? err.message : err);
        }
      }
      await runMaintenanceSweeps();
    } finally {
      startupTasksInFlight = false;
    }
  });

  // Start MongoDB Atlas connection & exponential backoff recovery concurrently without blocking Express port binding
  void connectDatabase();

  const expirySweepTimer = setInterval(() => {
    if (isShuttingDown) return;
    void runMaintenanceSweeps();
  }, 60 * 1000);
  expirySweepTimer.unref?.();

  const vite = !env.isProd
    ? await createViteServer({
        server: { middlewareMode: true },
        appType: 'custom',
      })
    : null;

  // Health & Readiness Endpoint (strictly sanitized public readiness surface)
  app.get('/api/health', (_req, res) => {
    const db = getPublicDatabaseStatus();
    const initializing = isDatabaseInitializing();
    if (isShuttingDown) {
      res.status(503).json({
        status: 'shutting_down',
        initializing: false,
        service: 'novara-commerce',
        database: db,
      });
      return;
    }
    res.status(db.connected ? 200 : 503).json({
      status: db.connected ? 'ok' : initializing ? 'starting' : 'degraded',
      initializing,
      service: 'novara-commerce',
      database: db,
    });
  });

  // Dynamic SEO Robots.txt & Sitemap.xml
  app.get('/robots.txt', async (_req, res) => {
    res.type('text/plain');
    const db = getDatabaseStatus();
    let customRobots = '';
    let sitemapEnabled = true;
    if (db.connected) {
      const settings = await StoreSettingsModel.findOne({ key: 'primary' })
        .select('seoDefaults')
        .lean();
      customRobots = settings?.seoDefaults?.robotsTxt?.trim() || '';
      sitemapEnabled = settings?.seoDefaults?.sitemapEnabled !== false;
    }
    res.send(
      buildRobotsTxt({
        customRobots,
        sitemapEnabled,
        appUrl: env.appUrl,
      })
    );
  });

  app.get('/sitemap.xml', async (req, res) => {
    const base = env.appUrl;
    const db = getDatabaseStatus();
    if (db.connected) {
      const settings = await StoreSettingsModel.findOne({ key: 'primary' })
        .select('seoDefaults')
        .lean();
      if (settings?.seoDefaults?.sitemapEnabled === false) {
        res.status(404).type('text/plain').send('Sitemap disabled');
        return;
      }
    }

    const rawPage = req.query.page ? Number(req.query.page) : undefined;
    const pageParam =
      rawPage !== undefined && Number.isInteger(rawPage) && rawPage > 0 ? rawPage : undefined;
    const SITEMAP_URL_LIMIT = 45000;
    const currentPage = pageParam || 1;
    const skipProducts = (currentPage - 1) * SITEMAP_URL_LIMIT;

    const entries: SitemapUrlEntry[] =
      currentPage === 1
        ? [
            { loc: `${base}/`, changefreq: 'daily', priority: '1.0' },
            { loc: `${base}/shop`, changefreq: 'daily', priority: '0.9' },
            { loc: `${base}/deals`, changefreq: 'daily', priority: '0.9' },
            { loc: `${base}/blog`, changefreq: 'weekly', priority: '0.7' },
            { loc: `${base}/faq`, changefreq: 'monthly', priority: '0.6' },
            { loc: `${base}/contact`, changefreq: 'monthly', priority: '0.5' },
            { loc: `${base}/track-order`, changefreq: 'monthly', priority: '0.5' },
          ]
        : [];
    if (db.connected) {
      const now = new Date();
      const [categories, products, pages, blogPosts] = await Promise.all([
        currentPage === 1
          ? CategoryModel.find({ isActive: true }).select('slug name image updatedAt').limit(2000).lean()
          : Promise.resolve([]),
        ProductModel.find({ status: 'published' })
          .select('slug name images updatedAt')
          .sort({ _id: 1 })
          .skip(skipProducts)
          .limit(SITEMAP_URL_LIMIT)
          .maxTimeMS(4500)
          .lean(),
        currentPage === 1
          ? StaticPageModel.find({ isPublished: true }).select('slug updatedAt').limit(1000).lean()
          : Promise.resolve([]),
        currentPage === 1
          ? BlogPostModel.find({
              $or: [{ status: 'published' }, { status: 'scheduled', publishedAt: { $lte: now } }],
            })
              .select('slug title featuredImageUrl updatedAt publishedAt')
              .limit(5000)
              .lean()
          : Promise.resolve([]),
      ]);
      for (const c of categories) {
        const imgUrl = resolveAbsoluteAssetUrl((c.image as { url?: string } | undefined)?.url, base);
        entries.push({
          loc: `${base}/category/${encodeURIComponent(c.slug)}`,
          lastmod: c.updatedAt ? new Date(c.updatedAt).toISOString().split('T')[0] : undefined,
          changefreq: 'weekly',
          priority: '0.8',
          images: imgUrl ? [{ url: imgUrl, title: c.name }] : undefined,
        });
      }
      for (const p of products) {
        const productImages = Array.isArray(p.images)
          ? p.images
              .map((img: { url?: string }) => resolveAbsoluteAssetUrl(img?.url, base))
              .filter((u: string | undefined): u is string => Boolean(u))
              .map((url: string) => ({ url, title: p.name }))
          : [];
        entries.push({
          loc: `${base}/product/${encodeURIComponent(p.slug)}`,
          lastmod: p.updatedAt ? new Date(p.updatedAt).toISOString().split('T')[0] : undefined,
          changefreq: 'daily',
          priority: '0.85',
          images: productImages.length > 0 ? productImages : undefined,
        });
      }
      for (const pg of pages) {
        entries.push({
          loc: `${base}/page/${encodeURIComponent(pg.slug)}`,
          lastmod: pg.updatedAt ? new Date(pg.updatedAt).toISOString().split('T')[0] : undefined,
          changefreq: 'monthly',
          priority: '0.5',
        });
      }
      for (const bp of blogPosts) {
        const coverUrl = resolveAbsoluteAssetUrl(bp.featuredImageUrl, base);
        const dt = bp.updatedAt || bp.publishedAt;
        entries.push({
          loc: `${base}/blog/${encodeURIComponent(bp.slug)}`,
          lastmod: dt ? new Date(dt).toISOString().split('T')[0] : undefined,
          changefreq: 'monthly',
          priority: '0.7',
          images: coverUrl ? [{ url: coverUrl, title: bp.title }] : undefined,
        });
      }
    }

    const { xml } = buildSitemapXml({
      baseUrl: base,
      entries,
      page: pageParam,
    });
    res.type('application/xml').send(xml);
  });

  // Modular REST API Routes
  app.use('/api/admin/auth', adminAuthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api/catalog', catalogRoutes);
  app.use('/api/inventory', inventoryRoutes);
  app.use('/api/cart', cartRoutes);
  app.use('/api/orders', ordersRoutes);
  app.use('/api/payments', paymentsRoutes);
  app.use('/api/marketing', marketingRoutes);
  app.use('/api/reviews', reviewsRoutes);
  app.use('/api/qa', qaRoutes);
  app.use('/api/cms', cmsRoutes);
  app.use('/api/footer', footerRoutes);
  app.use('/api/navigation', navigationRoutes);
  app.use('/api/admin/slideshows', adminSlideshowRouter);
  app.use('/api/public/slideshows', publicSlideshowRouter);
  app.use('/api/search', searchRoutes);
  app.use('/api/support', supportRoutes);

  // Unknown API routes (including /api root) must return JSON 404 rather than SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'API endpoint not found',
      code: 'API_NOT_FOUND',
      message: 'The requested API endpoint does not exist.',
    });
  });

  // Guarantee API errors always serialize as JSON before Vite/SPA fallback runs
  app.use('/api', errorHandler);

  const seoLoaders = {
    findProductBySlug: async (slug: string) =>
      (await ProductModel.findOne({ slug, status: 'published' })
        .select(
          'name slug sku shortDescription description basePrice salePrice flashSalePrice flashSaleStart flashSaleEnd stockOnHand reservedStock allowBackorders variants images ogImage ratingAverage ratingCount brandId seoTitle seoDescription canonicalUrl'
        )
        .populate('brandId', 'name')
        .lean()) as Record<string, unknown> | null,
    findCategoryBySlug: async (slug: string) =>
      (await CategoryModel.findOne({ slug, isActive: true })
        .select('name slug description image seoTitle seoDescription')
        .lean()) as Record<string, unknown> | null,
    findBlogBySlug: async (slug: string) =>
      (await BlogPostModel.findOne({
        slug,
        $or: [{ status: 'published' }, { status: 'scheduled', publishedAt: { $lte: new Date() } }],
      })
        .select('title slug excerpt featuredImageUrl authorName publishedAt updatedAt seoTitle seoDescription')
        .lean()) as Record<string, unknown> | null,
    findPageBySlug: async (slug: string) =>
      (await StaticPageModel.findOne({ slug, isPublished: true })
        .select('title slug seoTitle seoDescription')
        .lean()) as Record<string, unknown> | null,
  };

  // Frontend Vite Dev Middleware or Production Static Bundle
  if (vite) {
    app.use(vite.middlewares);
    app.get('*', async (req, res, next) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      if (path.extname(req.path)) {
        next();
        return;
      }
      try {
        const indexPath = path.resolve(process.cwd(), 'index.html');
        const rawTemplate = await fs.promises.readFile(indexPath, 'utf-8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawTemplate);
        const seoMeta = await resolveRouteSeoMetadata(
          req.path,
          env.appUrl,
          getDatabaseStatus().connected ? seoLoaders : undefined
        );
        const html = injectRouteSeoIntoHtml(transformed, seoMeta);
        if (seoMeta.noindex) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        res.status(seoMeta.statusCode).type('text/html').send(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath, { index: false }));
    app.get('*', async (req, res, next) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        res.status(404).json({
          error: 'API endpoint not found',
          code: 'API_NOT_FOUND',
          message: 'The requested API endpoint does not exist.',
        });
        return;
      }
      if (path.extname(req.path)) {
        res.status(404).type('text/plain').send('Asset not found');
        return;
      }
      const indexFile = path.join(distPath, 'index.html');
      if (!fs.existsSync(indexFile)) {
        res.status(500).type('text/plain').send('Client production bundle not found. Run npm run build.');
        return;
      }
      try {
        const rawHtml = await fs.promises.readFile(indexFile, 'utf-8');
        const seoMeta = await resolveRouteSeoMetadata(
          req.path,
          env.appUrl,
          getDatabaseStatus().connected ? seoLoaders : undefined
        );
        const html = injectRouteSeoIntoHtml(rawHtml, seoMeta);
        if (seoMeta.noindex) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        res.status(seoMeta.statusCode).type('text/html').send(html);
      } catch (err) {
        next(err);
      }
    });
  }

  app.use(errorHandler);

  const httpServer = app.listen(env.port, '0.0.0.0', () => {
    writeStructuredLog('info', 'server_started', {
      port: env.port,
      nodeEnv: env.nodeEnv,
    });
  });

  const handleGracefulShutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    writeStructuredLog('info', 'shutdown_initiated', { signal });
    clearInterval(expirySweepTimer);

    const forceTimer = setTimeout(() => {
      writeStructuredLog('warn', 'shutdown_forced_exit', { signal });
      process.exit(1);
    }, 10_000);
    forceTimer.unref?.();

    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    if (vite) {
      await vite.close();
    }
    await disconnectDatabase();
    writeStructuredLog('info', 'shutdown_complete', { signal });
    process.exit(0);
  };

  process.once('SIGTERM', () => {
    void handleGracefulShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void handleGracefulShutdown('SIGINT');
  });
}

bootstrapServer().catch((err) => {
  console.error('[Fatal Startup Error]', err);
  process.exit(1);
});
