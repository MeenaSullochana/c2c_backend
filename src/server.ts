import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { env } from './config';
import { connectDb } from './db';
import { ApiException } from './http-error';
import { requireAuth, requirePermission } from './middleware';
import { TenantModel, UserModel } from './models';
import { accessRouter } from './routes-access';
import { appRouter } from './routes-app';
import { alertRouter } from './routes-alerts';
import { loanFormRouter } from './routes-loan-forms';
import { offerLetterRouter } from './routes-offer-letters';
import { dialerRouter } from './routes-dialer';
import { authRouter } from './routes-auth';
import { companyRouter } from './routes-company';
import { reviewRouter } from './routes-reviews';
import { runMigrations } from './migrations';
import { dashboardRouter } from './routes-dashboard';
import { hrmRouter } from './routes-hrm';
import { leadRouter } from './routes-leads';
import { branchRouter, locationRouter } from './routes-locations';
import { uploadsRouter } from './routes-uploads';
import { websiteRouter } from './routes-website';
import { publicTenant, publicUser } from './auth-utils';
import { PERMISSIONS } from './shared';
import { UPLOADS_ROOT } from './upload';

function allowedOrigins(): Set<string> {
  return new Set(
    [
      ...env.WEB_ORIGIN.split(','),
      'http://localhost:5173',
      'http://localhost:5174',
      'https://moneyy-zone.netlify.app',
      'https://churchtiming.com',
      'https://www.churchtiming.com',
      'http://churchtiming.com',
      'http://www.churchtiming.com',
    ]
      .map((origin) => origin.trim().replace(/\/$/, ''))
      .filter(Boolean),
  );
}

function isAllowedOrigin(origin: string | undefined, origins: Set<string>): boolean {
  if (!origin) {
    return true;
  }
  const normalized = origin.replace(/\/$/, '');
  if (origins.has(normalized)) {
    return true;
  }
  try {
    const host = new URL(normalized).hostname;
    return (
      host.endsWith('.netlify.app') ||
      host === 'churchtiming.com' ||
      host.endsWith('.churchtiming.com') ||
      host === 'localhost' ||
      host === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

async function bootstrap() {
  await connectDb();
  await runMigrations();

  const origins = allowedOrigins();
  const app = express();
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(
    cors({
      origin(origin, callback) {
        callback(null, isAllowedOrigin(origin, origins));
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '10mb' }));
  app.use('/uploads', express.static(UPLOADS_ROOT));
  app.use('/api/uploads', uploadsRouter);

  app.get('/api/health', (_req, res) => {
    const mongoUp = mongoose.connection.readyState === 1;
    res.status(mongoUp ? 200 : 503).json({
      status: mongoUp ? 'ok' : 'error',
      info: {
        mongodb: { status: mongoUp ? 'up' : 'down' },
      },
    });
  });

  app.get('/api/health/ready', (_req, res) => {
    const mongoUp = mongoose.connection.readyState === 1;
    res.status(mongoUp ? 200 : 503).json({
      status: mongoUp ? 'ok' : 'error',
    });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/locations', locationRouter);
  app.use('/api/branches', branchRouter);
  app.use('/api/hrm', hrmRouter);
  app.use('/api/leads', leadRouter);
  app.use('/api/website', websiteRouter);
  app.use('/api/company-categories', companyRouter);
  app.use('/api/reviews', reviewRouter);
  app.use('/api/access', accessRouter);
  app.use('/api/app', appRouter);
  app.use('/api/alerts', alertRouter);
  app.use('/api/loan-forms', loanFormRouter);
  app.use('/api/offer-letters', offerLetterRouter);
  app.use('/api/dialer', dialerRouter);

  app.get(
    '/api/users',
    requireAuth,
    requirePermission(PERMISSIONS.USER_VIEW),
    async (req, res) => {
      const users = await UserModel.find({ tenantId: req.authUser?.tenantId })
        .sort({ createdAt: -1 })
        .exec();
      const tenant = await TenantModel.findById(req.authUser?.tenantId).exec();
      if (!tenant) {
        return res.status(404).json({ message: 'tenant.not_found' });
      }
      return res.json(users.map((user) => publicUser(user, tenant)));
    },
  );

  app.get(
    '/api/tenants/current',
    requireAuth,
    requirePermission(PERMISSIONS.TENANT_VIEW),
    async (req, res) => {
      const tenant = await TenantModel.findById(req.authUser?.tenantId).exec();
      if (!tenant) {
        return res.status(404).json({ message: 'tenant.not_found' });
      }
      return res.json(publicTenant(tenant));
    },
  );

  app.patch(
    '/api/tenants/current',
    requireAuth,
    requirePermission(PERMISSIONS.TENANT_UPDATE),
    async (req, res) => {
      const tenant = await TenantModel.findById(req.authUser?.tenantId).exec();
      if (!tenant) {
        return res.status(404).json({ message: 'tenant.not_found' });
      }
      const body = req.body as Record<string, unknown>;
      if (
        typeof body.googleReviewUrl === 'string' &&
        body.googleReviewUrl.trim() &&
        !/^https:\/\//i.test(body.googleReviewUrl.trim())
      ) {
        return res.status(400).json({ message: 'validation.failed' });
      }
      const fields = ['name', 'brandName', 'tagline', 'logoUrl', 'supportEmail', 'supportPhone', 'address', 'website', 'googleReviewUrl', 'locale'] as const;
      for (const field of fields) {
        if (typeof body[field] === 'string') {
          (tenant as unknown as Record<string, string>)[field] = body[field] as string;
        }
      }
      await tenant.save();
      return res.json(publicTenant(tenant));
    },
  );

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof ApiException) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error(error instanceof Error ? error.message : error);
    return res.status(500).json({ message: 'Internal server error' });
  });

  app.listen(env.API_PORT, '0.0.0.0', () => {
    console.log(`Node API listening on port ${env.API_PORT}`);
  });
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
