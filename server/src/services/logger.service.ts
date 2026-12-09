const SENSITIVE_KEY_PATTERN =
  /password|passwd|secret|token|authorization|cookie|verify_sign|apikey|api_key|credential/i;

export function redactSensitiveLogFields<T>(value: T, depth = 0): T {
  if (depth > 6 || value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveLogFields(item, depth + 1)) as unknown as T;
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = '[REDACTED]';
      } else {
        result[key] = redactSensitiveLogFields(entry, depth + 1);
      }
    }
    return result as T;
  }
  return value;
}

export function extractCanonicalRequestPath(rawUrl: string | undefined, fallbackPath = '/'): string {
  const candidate = (rawUrl || fallbackPath || '/').trim();
  const queryIndex = candidate.indexOf('?');
  return (queryIndex >= 0 ? candidate.slice(0, queryIndex) : candidate) || '/';
}

export function resolveHttpRequestLogLevel(params: {
  statusCode: number;
  mongodbConfigured: boolean;
  dbInitializing: boolean;
}): 'info' | 'warn' | 'error' {
  if (params.statusCode === 503 && (!params.mongodbConfigured || params.dbInitializing)) {
    return 'warn';
  }
  return params.statusCode >= 500 ? 'error' : 'info';
}

export function writeStructuredLog(
  level: 'info' | 'warn' | 'error',
  event: string,
  payload: Record<string, unknown> = {}
): void {
  const safePayload = redactSensitiveLogFields(payload);
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...safePayload,
  });
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
