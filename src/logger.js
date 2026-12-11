const config = require('./config.js');

const MAX_QUEUE_SIZE = 1000;
const MAX_BATCH_SIZE = 100;
const FLUSH_DELAY_MS = 1000;
const sensitiveKey = /(authorization|password|token|jwt|api.?key|secret|cookie|email)/i;

let logQueue = [];
let flushTimer;
let flushInProgress = false;
let warnedAboutConfig = false;

function sanitize(value, key = '') {
  if (sensitiveKey.test(key)) {
    return '[REDACTED]';
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [entryKey, sanitize(entryValue, entryKey)])
    );
  }

  if (typeof value === 'string') {
    return value
      .replace(/(Bearer\s+)\S+/gi, '$1[REDACTED]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]');
  }

  return value;
}

function hasLoggingConfig() {
  const logging = config.logging;
  return !!(logging?.endpointUrl && logging.accountId && logging.apiKey && logging.source);
}

function log(event) {
  if (!hasLoggingConfig()) {
    if (!warnedAboutConfig) {
      console.warn('Grafana logging is disabled because logging configuration is incomplete');
      warnedAboutConfig = true;
    }
    return;
  }

  logQueue.push({
    timestamp: (BigInt(Date.now()) * 1000000n).toString(),
    event: sanitize(event),
  });
  if (logQueue.length > MAX_QUEUE_SIZE) {
    logQueue.shift();
  }

  scheduleFlush();
}

function scheduleFlush() {
  if (flushTimer || flushInProgress) {
    return;
  }

  flushTimer = setTimeout(() => {
    flushTimer = undefined;
    flushLogs().catch((error) => console.error('Error sending logs to Grafana', error));
  }, FLUSH_DELAY_MS);
  flushTimer.unref();
}

async function flushLogs() {
  if (flushInProgress || logQueue.length === 0 || !hasLoggingConfig()) {
    return;
  }

  flushInProgress = true;
  const batch = logQueue.splice(0, MAX_BATCH_SIZE);
  const logging = config.logging;
  const authorization = Buffer.from(`${logging.accountId}:${logging.apiKey}`).toString('base64');
  const payload = {
    streams: [{
      stream: {
        job: 'jwt-pizza-service',
        source: logging.source,
      },
      values: batch.map(({ timestamp, event }) => [timestamp, JSON.stringify(event)]),
    }],
  };

  try {
    const response = await fetch(logging.endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authorization}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const responseBody = await response.text();
      throw new Error(`Grafana returned HTTP ${response.status}: ${responseBody.slice(0, 500)}`);
    }
  } catch (error) {
    logQueue = [...batch, ...logQueue].slice(-MAX_QUEUE_SIZE);
    throw error;
  } finally {
    flushInProgress = false;
    if (logQueue.length > 0) {
      scheduleFlush();
    }
  }
}

module.exports = {
  log,
  flushLogs,
  sanitize,
};
