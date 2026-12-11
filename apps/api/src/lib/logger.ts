export type LogMeta = Record<string, string | number | boolean>;

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
  bgBlue: '\x1b[44m',
  bgMagenta: '\x1b[45m',
  bgYellow: '\x1b[43m',
  bgGreen: '\x1b[42m',
  bgCyan: '\x1b[46m',
  bgRed: '\x1b[41m',
  black: '\x1b[30m',
  white: '\x1b[37m',
} as const;

function useColor(): boolean {
  return process.env.NO_COLOR === undefined && process.env.LOG_FORMAT !== 'json';
}

function formatTimestamp(date: Date): string {
  return date.toISOString().slice(11, 23);
}

function getCategoryBadge(event: string, level: 'info' | 'error'): string {
  if (level === 'error') {
    return `${ANSI.bgRed}${ANSI.white}${ANSI.bold} ERR  ${ANSI.reset}`;
  }
  if (event.startsWith('llm.')) {
    return `${ANSI.bgMagenta}${ANSI.white}${ANSI.bold} LLM  ${ANSI.reset}`;
  }
  if (event.startsWith('embedding.')) {
    return `${ANSI.bgYellow}${ANSI.black}${ANSI.bold} EMBED${ANSI.reset}`;
  }
  if (event.startsWith('chat.')) {
    return `${ANSI.bgGreen}${ANSI.black}${ANSI.bold} CHAT ${ANSI.reset}`;
  }
  if (event.startsWith('ingestion.') || event.startsWith('document.')) {
    return `${ANSI.bgCyan}${ANSI.black}${ANSI.bold} DOC  ${ANSI.reset}`;
  }
  if (event.startsWith('auth.')) {
    return `${ANSI.bgBlue}${ANSI.white}${ANSI.bold} AUTH ${ANSI.reset}`;
  }
  if (event.startsWith('http.')) {
    return `${ANSI.gray}[HTTP]${ANSI.reset}`;
  }
  return `${ANSI.bold}[APP ]${ANSI.reset}`;
}

function colorizeEvent(event: string, level: 'info' | 'error'): string {
  if (level === 'error' || event.includes('failed') || event.includes('error')) {
    return `${ANSI.red}${ANSI.bold}${event}${ANSI.reset}`;
  }
  if (event.startsWith('llm.')) {
    return `${ANSI.magenta}${ANSI.bold}${event}${ANSI.reset}`;
  }
  if (event.startsWith('embedding.')) {
    return `${ANSI.yellow}${ANSI.bold}${event}${ANSI.reset}`;
  }
  if (event.includes('completed') || event.includes('signup') || event.includes('login')) {
    return `${ANSI.green}${ANSI.bold}${event}${ANSI.reset}`;
  }
  if (event.startsWith('http.')) {
    return `${ANSI.blue}${event}${ANSI.reset}`;
  }
  return `${ANSI.cyan}${event}${ANSI.reset}`;
}

function colorizeValue(key: string, value: string | number | boolean): string {
  if (key === 'statusCode' || key === 'status') {
    const num = Number(value);
    if (num >= 500) return `${ANSI.red}${ANSI.bold}${value}${ANSI.reset}`;
    if (num >= 400) return `${ANSI.yellow}${ANSI.bold}${value}${ANSI.reset}`;
    if (num === 304) return `${ANSI.gray}${value}${ANSI.reset}`;
    return `${ANSI.green}${ANSI.bold}${value}${ANSI.reset}`;
  }
  if (
    key === 'durationMs' ||
    key === 'pageCount' ||
    key === 'chunkCount' ||
    key === 'embeddingCount' ||
    key === 'vectorCount' ||
    key === 'outputChars' ||
    key === 'systemChars' ||
    key === 'userChars' ||
    key === 'inputChars' ||
    key === 'batchSize' ||
    key === 'retrievedCount' ||
    key === 'citationCount'
  ) {
    return `${ANSI.yellow}${value}${ANSI.reset}`;
  }
  if (key === 'provider' || key === 'model' || key === 'endpoint') {
    return `${ANSI.cyan}${value}${ANSI.reset}`;
  }
  if (key === 'errorCode' || key === 'code') {
    return `${ANSI.red}${value}${ANSI.reset}`;
  }
  if (key === 'reqKeys' || key === 'resType') {
    return `${ANSI.magenta}${value}${ANSI.reset}`;
  }
  return String(value);
}

function formatLogLine(
  level: 'info' | 'error',
  event: string,
  meta?: LogMeta,
): string {
  const now = new Date();
  if (process.env.LOG_FORMAT === 'json') {
    return `${JSON.stringify({
      level,
      ts: now.toISOString(),
      event,
      ...(meta ?? {}),
    })}\n`;
  }

  const colored = useColor();
  const ts = formatTimestamp(now);
  const metaEntries = Object.entries(meta ?? {});

  if (!colored) {
    const pairs = metaEntries.map(([k, v]) => `${k}=${v}`).join(' ');
    return `[${ts}] ${level.toUpperCase().padEnd(5)} ${event}${pairs ? `  ${pairs}` : ''}\n`;
  }

  const badge = getCategoryBadge(event, level);
  const isQuiet304 = event === 'http.request' && meta?.statusCode === 304;
  if (isQuiet304) {
    const method = String(meta?.method ?? 'GET');
    const path = String(meta?.path ?? '/');
    const ms = String(meta?.durationMs ?? 0);
    return `${ANSI.gray}[${ts}] [HTTP] ${method} ${path} -> 304 (${ms}ms)${ANSI.reset}\n`;
  }

  const eventText = colorizeEvent(event, level);
  const pairs = metaEntries
    .map(([k, v]) => `${ANSI.gray}${k}=${ANSI.reset}${colorizeValue(k, v)}`)
    .join(' ');

  return `${ANSI.gray}[${ts}]${ANSI.reset} ${badge} ${eventText}${pairs ? `  ${pairs}` : ''}\n`;
}

/**
 * Writes a structured, human-readable info log line to stdout.
 * Never pass document text, chunk text, questions, answers, or secrets.
 */
export function logInfo(event: string, meta?: LogMeta): void {
  process.stdout.write(formatLogLine('info', event, meta));
}

/**
 * Writes a structured, human-readable error log line to stderr.
 * Never pass document text, chunk text, questions, answers, or secrets.
 */
export function logError(event: string, meta?: LogMeta): void {
  process.stderr.write(formatLogLine('error', event, meta));
}
