import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { config, getActiveLlmInfo } from './config.js';
import { createDatabase, type DbClient } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { OrderSimulator } from './services/simulator.js';
import { CommerceService } from './services/commerce.js';
import { GroupOrderService } from './services/groupOrder.js';
import { TwiggyError } from './services/guardrails.js';
import { mountMcpEndpoint } from './mcp/server.js';
import { createAuthRouter } from './routes/auth.js';
import { createProfileRouter } from './routes/profile.js';
import { createCatalogRouter } from './routes/catalog.js';
import { createCartRouter } from './routes/cart.js';
import { createOrdersRouter } from './routes/orders.js';
import { createGroupRouter } from './routes/group.js';
import { createChatRouter } from './routes/chat.js';

export interface TwiggyAppInstance {
  app: express.Express;
  db: DbClient;
  commerce: CommerceService;
  simulator: OrderSimulator;
  groupService: GroupOrderService;
  start(port?: number): Promise<{ server: http.Server; port: number; baseUrl: string; mcpUrl: string }>;
  close(): Promise<void>;
}

export async function createTwiggyApp(options?: {
  inMemory?: boolean;
  sqlitePath?: string;
  databaseUrl?: string;
  datasetDir?: string;
  orderStepMs?: number;
  confirmationTtlSeconds?: number;
}): Promise<TwiggyAppInstance> {
  const db = await createDatabase({
    databaseUrl: options?.databaseUrl ?? (options?.inMemory ? '' : config.databaseUrl),
    sqlitePath: options?.sqlitePath ?? config.sqlitePath,
    inMemory: options?.inMemory,
  });

  await seedDatabase(db, options?.datasetDir ?? config.datasetDir);

  const simulator = new OrderSimulator(db, options?.orderStepMs ?? config.orderStepMs);
  const commerce = new CommerceService(
    db,
    simulator,
    options?.confirmationTtlSeconds ?? config.confirmationTtlSeconds,
  );
  const groupService = new GroupOrderService(commerce);

  const app = express();
  app.use(
    cors({
      origin: config.corsOrigins === '*' ? true : config.corsOrigins.split(',').map((s) => s.trim()),
      credentials: true,
      exposedHeaders: ['Mcp-Session-Id'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  let boundMcpUrl = `http://127.0.0.1:${config.port}/mcp`;

  app.get('/health', async (_req, res) => {
    const restCount = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM restaurants');
    const dishCount = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM dishes');
    res.json({
      status: 'ok',
      db_dialect: db.dialect,
      restaurants: Number(restCount?.cnt ?? 0),
      dishes: Number(dishCount?.cnt ?? 0),
      llm: getActiveLlmInfo(),
      mcp_endpoint: '/mcp',
    });
  });

  // Mount Streamable HTTP MCP server at /mcp (per-user Bearer auth)
  mountMcpEndpoint(app, commerce);

  // Mount Commerce & Genie REST API under /api
  app.use('/api', createAuthRouter(commerce));
  app.use('/api', createProfileRouter(commerce));
  app.use('/api', createCatalogRouter(commerce));
  app.use('/api', createCartRouter(commerce));
  app.use('/api', createOrdersRouter(commerce));
  app.use('/api', createGroupRouter(commerce, groupService));
  app.use('/api', createChatRouter(commerce, () => boundMcpUrl));

  // Serve built React web app in production if dist/client exists
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidateClientDirs = [
    path.resolve(process.cwd(), 'dist/client'),
    path.resolve(currentDir, '../../client'),
  ];
  const clientDir = candidateClientDirs.find((d) => fs.existsSync(path.join(d, 'index.html')));
  if (clientDir) {
    app.use(express.static(clientDir));
    app.get(/^(?!\/api(?:\/|$)|\/mcp(?:\/|$)|\/health(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(clientDir, 'index.html'));
    });
  }

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof TwiggyError) {
      res.status(err.httpStatus).json(err.toJSON());
      return;
    }
    console.error('[server error]', err);
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : 'Unexpected server error',
    });
  });

  let httpServer: http.Server | null = null;

  return {
    app,
    db,
    commerce,
    simulator,
    groupService,
    async start(port = config.port) {
      return new Promise((resolve, reject) => {
        httpServer = app.listen(port, () => {
          const addr = httpServer!.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          const baseUrl = `http://127.0.0.1:${actualPort}`;
          boundMcpUrl = `${baseUrl}/mcp`;
          resolve({ server: httpServer!, port: actualPort, baseUrl, mcpUrl: boundMcpUrl });
        });
        httpServer.on('error', reject);
      });
    },
    async close() {
      simulator.stopAll();
      if (httpServer) {
        await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
      }
      await db.close();
    },
  };
}

// Only start automatically when invoked as the main entry script.
const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  createTwiggyApp()
    .then(async (instance) => {
      const { port } = await instance.start(config.port);
      const llm = getActiveLlmInfo();
      console.log(`
  ┌──────────────────────────────────────────────────────────┐
  │  Twiggy Genie server ready                               │
  │  • Web App / API : http://localhost:${port}                 │
  │  • MCP Endpoint  : http://localhost:${port}/mcp             │
  │  • Eval Token    : POST http://localhost:${port}/api/eval/token │
  │  • Database      : ${instance.db.dialect.padEnd(36)}│
  │  • Genie LLM     : ${`${llm.provider} (${llm.model})`.padEnd(36)}│
  └──────────────────────────────────────────────────────────┘
`);
    })
    .catch((err) => {
      console.error('Failed to start Twiggy Genie:', err);
      process.exit(1);
    });
}
