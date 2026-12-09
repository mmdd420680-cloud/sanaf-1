import mongoose from 'mongoose';
import type { NextFunction, Request, Response } from 'express';
import { env, isPlaceholderMongoUri } from '../config/env.ts';

export interface DatabaseStatus {
  connected: boolean;
  configured: boolean;
  readyState: number;
  error: string | null;
  supportsTransactions: boolean;
}

export interface PublicDatabaseStatus {
  connected: boolean;
  configured: boolean;
  state: 'connected' | 'connecting' | 'disconnected' | 'unconfigured';
}

const DEFAULT_BASE_RETRY_DELAY_MS = 2000;
const DEFAULT_MAX_RETRY_DELAY_MS = 30000;

const state: {
  error: string | null;
  supportsTransactions: boolean;
  initializing: boolean;
  shuttingDown: boolean;
  hasConnectedOnce: boolean;
  reconnectAttempt: number;
  baseRetryDelayMs: number;
  maxRetryDelayMs: number;
  autoReconnect: boolean;
} = {
  error: null,
  supportsTransactions: false,
  initializing: false,
  shuttingDown: false,
  hasConnectedOnce: false,
  reconnectAttempt: 0,
  baseRetryDelayMs: DEFAULT_BASE_RETRY_DELAY_MS,
  maxRetryDelayMs: DEFAULT_MAX_RETRY_DELAY_MS,
  autoReconnect: true,
};

let activeInitPromise: Promise<boolean> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;
const readyCallbacks = new Set<() => Promise<void> | void>();

mongoose.set('bufferCommands', false);

function clearReconnectTimer(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

async function detectTransactionSupport(): Promise<void> {
  try {
    const adminDb = mongoose.connection.db?.admin();
    if (adminDb) {
      const hello = await adminDb.command({ hello: 1 });
      state.supportsTransactions = Boolean(hello.setName || hello.msg === 'isdbgrid');
    }
  } catch {
    state.supportsTransactions = false;
  }
}

function notifyReadyCallbacks(): void {
  if (state.shuttingDown || mongoose.connection.readyState !== 1) return;
  for (const cb of [...readyCallbacks]) {
    Promise.resolve()
      .then(() => cb())
      .catch((err) => {
        console.error(
          '[DB] Ready callback error:',
          err instanceof Error ? err.message : 'Unknown callback failure'
        );
      });
  }
}

function bindConnectionListeners(): void {
  if (listenersBound || typeof mongoose.connection?.on !== 'function') return;
  listenersBound = true;

  mongoose.connection.on('connected', () => {
    state.error = null;
    state.hasConnectedOnce = true;
    state.reconnectAttempt = 0;
    clearReconnectTimer();
    void detectTransactionSupport().finally(() => {
      notifyReadyCallbacks();
    });
  });

  mongoose.connection.on('reconnected', () => {
    state.error = null;
    state.reconnectAttempt = 0;
    clearReconnectTimer();
    console.log('[DB] MongoDB Atlas connection restored.');
    void detectTransactionSupport().finally(() => {
      notifyReadyCallbacks();
    });
  });

  mongoose.connection.on('disconnected', () => {
    state.error = 'Database connection lost.';
    if (!state.shuttingDown) {
      console.warn('[DB] MongoDB connection disconnected.');
    }
  });

  mongoose.connection.on('error', (err: unknown) => {
    state.error = err instanceof Error ? err.message : 'MongoDB connection error.';
    if (!state.shuttingDown) {
      console.error('[DB] Connection error:', state.error);
    }
  });
}

function scheduleInitialReconnect(): void {
  if (
    !state.autoReconnect ||
    state.shuttingDown ||
    state.hasConnectedOnce ||
    !env.mongodbUri ||
    isPlaceholderMongoUri(env.mongodbUri) ||
    mongoose.connection.readyState === 1 ||
    reconnectTimer
  ) {
    return;
  }

  const expFactor = Math.pow(2, Math.min(state.reconnectAttempt, 6));
  const rawDelay = Math.min(state.maxRetryDelayMs, state.baseRetryDelayMs * expFactor);
  const jitter = Math.floor(Math.random() * Math.max(1, Math.round(rawDelay * 0.1)));
  const delayMs = rawDelay + jitter;
  state.reconnectAttempt += 1;

  console.warn(
    `[DB] Scheduling initial MongoDB reconnect attempt #${state.reconnectAttempt} in ${delayMs}ms.`
  );

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!state.shuttingDown && !state.hasConnectedOnce && mongoose.connection.readyState !== 1) {
      void connectDatabase();
    }
  }, delayMs);
  reconnectTimer.unref?.();
}

export function registerDatabaseReadyCallback(cb: () => Promise<void> | void): () => void {
  readyCallbacks.add(cb);
  if (mongoose.connection.readyState === 1 && !state.shuttingDown) {
    queueMicrotask(() => {
      Promise.resolve()
        .then(() => cb())
        .catch((err) => {
          console.error(
            '[DB] Ready callback error:',
            err instanceof Error ? err.message : 'Unknown callback failure'
          );
        });
    });
  }
  return () => {
    readyCallbacks.delete(cb);
  };
}

export function connectDatabase(): Promise<boolean> {
  if (state.shuttingDown) {
    return Promise.resolve(false);
  }

  if (!env.mongodbUri || isPlaceholderMongoUri(env.mongodbUri)) {
    state.error = env.mongodbUriNotice || 'MONGODB_URI environment variable is not configured.';
    state.initializing = false;
    console.warn(
      env.mongodbUriNotice
        ? `[DB] ${env.mongodbUriNotice}`
        : '[DB] MONGODB_URI is not set. Persistent API routes will return 503 until MongoDB Atlas is configured.'
    );
    return Promise.resolve(false);
  }

  if (mongoose.connection.readyState === 1) {
    state.error = null;
    state.hasConnectedOnce = true;
    clearReconnectTimer();
    return Promise.resolve(true);
  }

  if (activeInitPromise) {
    return activeInitPromise;
  }

  bindConnectionListeners();
  clearReconnectTimer();
  state.initializing = true;

  activeInitPromise = (async () => {
    try {
      mongoose.set('strictQuery', true);
      await mongoose.connect(env.mongodbUri, {
        serverSelectionTimeoutMS: 8000,
        maxPoolSize: 20,
      });
      state.error = null;
      state.hasConnectedOnce = true;
      state.reconnectAttempt = 0;

      await detectTransactionSupport();

      console.log(
        `[DB] Connected to MongoDB Atlas (transactions: ${state.supportsTransactions ? 'enabled' : 'atomic-fallback'})`
      );
      notifyReadyCallbacks();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to connect to MongoDB Atlas';
      state.error = message;
      console.error('[DB] MongoDB Atlas connection failed:', message);
      scheduleInitialReconnect();
      return false;
    } finally {
      state.initializing = false;
      activeInitPromise = null;
    }
  })();

  return activeInitPromise;
}

export async function disconnectDatabase(): Promise<void> {
  state.shuttingDown = true;
  clearReconnectTimer();
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export function configureDatabaseConnectionForTest(options?: {
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  autoReconnect?: boolean;
  resetState?: boolean;
}): void {
  if (options?.resetState) {
    clearReconnectTimer();
    state.shuttingDown = false;
    state.initializing = false;
    state.hasConnectedOnce = false;
    state.reconnectAttempt = 0;
    state.error = null;
    state.supportsTransactions = false;
    activeInitPromise = null;
    readyCallbacks.clear();
  }
  if (options?.baseRetryDelayMs !== undefined) {
    state.baseRetryDelayMs = options.baseRetryDelayMs;
  }
  if (options?.maxRetryDelayMs !== undefined) {
    state.maxRetryDelayMs = options.maxRetryDelayMs;
  }
  if (options?.autoReconnect !== undefined) {
    state.autoReconnect = options.autoReconnect;
  }
}

export function isDatabaseInitializing(): boolean {
  return state.initializing;
}

export async function waitForInitialDatabaseAttempt(maxWaitMs = 2500): Promise<void> {
  if (!activeInitPromise || maxWaitMs <= 0) return;
  await Promise.race([
    activeInitPromise.then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, maxWaitMs)),
  ]);
}

export function getDatabaseStatus(): DatabaseStatus {
  const readyState = mongoose.connection.readyState;
  const configured = Boolean(env.mongodbUri && !isPlaceholderMongoUri(env.mongodbUri));
  return {
    connected: readyState === 1,
    configured,
    readyState,
    error: readyState === 1 ? null : state.error || 'MongoDB Atlas is disconnected.',
    supportsTransactions: state.supportsTransactions,
  };
}

export function getPublicDatabaseStatus(): PublicDatabaseStatus {
  const readyState = mongoose.connection.readyState;
  const configured = Boolean(env.mongodbUri && !isPlaceholderMongoUri(env.mongodbUri));
  const connected = readyState === 1;
  return {
    connected,
    configured,
    state: connected
      ? 'connected'
      : !configured
      ? 'unconfigured'
      : state.initializing
      ? 'connecting'
      : 'disconnected',
  };
}

export async function requireDatabase(_req: Request, res: Response, next: NextFunction): Promise<void> {
  if (mongoose.connection.readyState !== 1 && activeInitPromise) {
    await waitForInitialDatabaseAttempt(2500);
  }
  const status = getDatabaseStatus();
  if (!status.connected) {
    res.status(503).json({
      error: isDatabaseInitializing() ? 'Database connecting' : 'Database unavailable',
      code: isDatabaseInitializing() ? 'DB_CONNECTING' : 'DB_UNAVAILABLE',
      message: isDatabaseInitializing()
        ? 'Database connection is still initializing. Please try again shortly.'
        : status.configured
        ? 'Database service is temporarily unavailable. Please try again shortly.'
        : 'Database connection is not configured for this environment.',
    });
    return;
  }
  next();
}
