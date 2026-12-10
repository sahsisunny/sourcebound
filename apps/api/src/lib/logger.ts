export type LogMeta = Record<string, string | number | boolean>;

/**
 * Writes a structured JSON info log line to stdout.
 * Never pass document text, chunk text, questions, answers, or secrets.
 */
export function logInfo(event: string, meta?: LogMeta): void {
  const payload = {
    level: 'info',
    ts: new Date().toISOString(),
    event,
    ...(meta ?? {}),
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

/**
 * Writes a structured JSON error log line to stderr.
 * Never pass document text, chunk text, questions, answers, or secrets.
 */
export function logError(event: string, meta?: LogMeta): void {
  const payload = {
    level: 'error',
    ts: new Date().toISOString(),
    event,
    ...(meta ?? {}),
  };
  process.stderr.write(`${JSON.stringify(payload)}\n`);
}
