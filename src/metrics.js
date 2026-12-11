// Metrics are aggregated in memory until the Grafana exporter drains a snapshot.
// Keep attributes low-cardinality: do not add user IDs, emails, or raw URLs.
const os = require('os');
const config = require('./config.js');

const pendingMetrics = new Map();
const cumulativeMetrics = new Map();
const activeUserIds = new Set();
const latencyBucketBounds = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
let previousCpuTimes;
let systemMetricsTimer;
let metricsExportTimer;
let metricsExportInProgress = false;
let pendingExport;
let lastExportTimeNs = BigInt(Date.now()) * 1000000n;
const metricsStartTimeNs = lastExportTimeNs;

function metricKey(name, attributes) {
  const orderedAttributes = Object.fromEntries(
    Object.entries(attributes).sort(([left], [right]) => left.localeCompare(right))
  );
  return `${name}:${JSON.stringify(orderedAttributes)}`;
}

function recordCounter(name, value = 1, attributes = {}) {
  if (!Number.isFinite(value) || value < 0) {
    return;
  }

  const key = metricKey(name, attributes);
  const metric = pendingMetrics.get(key) || { name, type: 'counter', attributes, value: 0 };
  metric.value += value;
  pendingMetrics.set(key, metric);
}

function recordDuration(name, valueMs, attributes = {}) {
  if (!Number.isFinite(valueMs) || valueMs < 0) {
    return;
  }

  const key = metricKey(name, attributes);
  const metric = pendingMetrics.get(key) || {
    name,
    type: 'histogram',
    attributes,
    count: 0,
    sum: 0,
    min: valueMs,
    max: valueMs,
    bucketCounts: Array(latencyBucketBounds.length + 1).fill(0),
  };
  metric.count += 1;
  metric.sum += valueMs;
  metric.min = Math.min(metric.min, valueMs);
  metric.max = Math.max(metric.max, valueMs);
  const bucketIndex = latencyBucketBounds.findIndex((bound) => valueMs <= bound);
  metric.bucketCounts[bucketIndex === -1 ? latencyBucketBounds.length : bucketIndex] += 1;
  pendingMetrics.set(key, metric);
}

function recordGauge(name, value, attributes = {}) {
  if (!Number.isFinite(value)) {
    return;
  }

  const key = metricKey(name, attributes);
  pendingMetrics.set(key, { name, type: 'gauge', attributes, value });
}

function readCpuTimes() {
  const cpus = os.cpus();
  if (!cpus.length) {
    return null;
  }

  return cpus.reduce((totals, cpu) => {
    const times = cpu.times;
    totals.total += times.user + times.nice + times.sys + times.irq + times.idle;
    totals.idle += times.idle;
    return totals;
  }, { total: 0, idle: 0 });
}

function collectSystemMetrics() {
  const currentCpuTimes = readCpuTimes();
  if (previousCpuTimes && currentCpuTimes) {
    const totalDelta = currentCpuTimes.total - previousCpuTimes.total;
    const idleDelta = currentCpuTimes.idle - previousCpuTimes.idle;
    if (totalDelta > 0) {
      const cpuUsagePercent = ((totalDelta - idleDelta) / totalDelta) * 100;
      recordGauge('system_cpu_usage_percent', cpuUsagePercent);
    }
  }
  previousCpuTimes = currentCpuTimes;

  const totalMemory = os.totalmem();
  if (totalMemory > 0) {
    const usedMemory = totalMemory - os.freemem();
    recordGauge('system_memory_usage_percent', (usedMemory / totalMemory) * 100);
  }
}

function startSystemMetrics(periodMs = 15000) {
  if (systemMetricsTimer) {
    return systemMetricsTimer;
  }

  collectSystemMetrics();
  systemMetricsTimer = setInterval(() => {
    try {
      collectSystemMetrics();
    } catch (error) {
      console.error('Error collecting system metrics', error);
    }
  }, periodMs);
  systemMetricsTimer.unref();
  return systemMetricsTimer;
}

function getRouteLabel(req) {
  const routePath = req.route?.path;
  if (!routePath) {
    return 'unmatched';
  }

  const path = Array.isArray(routePath) ? routePath[0] : routePath;
  return `${req.baseUrl}${path}` || '/';
}

function requestTracker(req, res, next) {
  const startedAt = process.hrtime.bigint();

  res.once('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const attributes = {
      method: req.method,
      route: getRouteLabel(req),
      status_code: String(res.statusCode),
    };

    recordCounter('http_requests_total', 1, attributes);
    recordDuration('http_request_duration_ms', durationMs, attributes);

    if (req.user?.id != null) {
      recordActiveUser(req.user.id);
    }
  });

  next();
}

function recordAuthAttempt(success) {
  recordCounter('auth_attempts_total', 1, { outcome: success ? 'success' : 'failure' });
}

function recordActiveUser(userId) {
  if (userId != null) {
    activeUserIds.add(userId);
  }
}

function pizzaPurchase(success, latencyMs, price = 0, pizzas = 1) {
  recordDuration('pizza_creation_duration_ms', latencyMs);

  if (!success) {
    recordCounter('pizza_creation_failures_total');
    return;
  }

  recordCounter('pizzas_sold_total', pizzas);
  recordCounter('pizza_revenue_total', price);
}

function takeSnapshot() {
  const snapshot = [];
  for (const [key, metric] of pendingMetrics.entries()) {
    if (metric.type === 'counter') {
      const cumulative = cumulativeMetrics.get(key) || { ...metric, value: 0 };
      cumulative.value += metric.value;
      cumulativeMetrics.set(key, cumulative);
    } else if (metric.type === 'histogram') {
      const cumulative = cumulativeMetrics.get(key) || {
        ...metric,
        count: 0,
        sum: 0,
        min: metric.min,
        max: metric.max,
        bucketCounts: Array(latencyBucketBounds.length + 1).fill(0),
      };
      cumulative.count += metric.count;
      cumulative.sum += metric.sum;
      cumulative.min = Math.min(cumulative.min, metric.min);
      cumulative.max = Math.max(cumulative.max, metric.max);
      cumulative.bucketCounts = cumulative.bucketCounts.map((count, index) => count + metric.bucketCounts[index]);
      cumulativeMetrics.set(key, cumulative);
    } else {
      snapshot.push(metric);
    }
  }
  pendingMetrics.clear();
  for (const metric of cumulativeMetrics.values()) {
    snapshot.push({
      ...metric,
      ...(metric.type === 'histogram' ? { bucketCounts: [...metric.bucketCounts] } : {}),
    });
  }
  snapshot.push({
    name: 'active_users',
    type: 'gauge',
    attributes: {},
    value: activeUserIds.size,
  });
  activeUserIds.clear();
  return snapshot;
}

function toOtlpAttributes(attributes) {
  return Object.entries(attributes).map(([key, value]) => ({
    key,
    value: { stringValue: String(value) },
  }));
}

function toOtlpMetric(metric, startTimeUnixNano, timeUnixNano) {
  const point = {
    attributes: toOtlpAttributes(metric.attributes),
    timeUnixNano: String(timeUnixNano),
  };

  if (metric.type === 'counter') {
    return {
      name: metric.name.endsWith('_total') ? metric.name.slice(0, -6) : metric.name,
      sum: {
        dataPoints: [{
          ...point,
          startTimeUnixNano: String(startTimeUnixNano),
          ...(Number.isSafeInteger(metric.value) ? { asInt: String(metric.value) } : { asDouble: metric.value }),
        }],
        aggregationTemporality: 2,
        isMonotonic: true,
      },
    };
  }

  if (metric.type === 'histogram') {
    return {
      name: metric.name,
      histogram: {
        dataPoints: [{
          ...point,
          startTimeUnixNano: String(startTimeUnixNano),
          count: String(metric.count),
          sum: metric.sum,
          min: metric.min,
          max: metric.max,
          bucketCounts: metric.bucketCounts.map(String),
          explicitBounds: latencyBucketBounds,
        }],
        aggregationTemporality: 2,
      },
    };
  }

  return {
    name: metric.name,
    gauge: { dataPoints: [{ ...point, asDouble: metric.value }] },
  };
}

function createOtlpPayload(snapshot, startTimeUnixNano, timeUnixNano) {
  return {
    resourceMetrics: [{
      resource: {
        attributes: [{ key: 'service.name', value: { stringValue: config.metrics.source } }],
      },
      scopeMetrics: [{
        scope: { name: 'jwt-pizza-service.metrics' },
        metrics: snapshot.map((metric) => toOtlpMetric(metric, startTimeUnixNano, timeUnixNano)),
      }],
    }],
  };
}

async function sendMetrics() {
  const metricsConfig = config.metrics;
  if (!metricsConfig?.endpointUrl || !metricsConfig.accountId || !metricsConfig.apiKey || !metricsConfig.source) {
    throw new Error('Grafana metrics configuration is incomplete');
  }

  if (!pendingExport) {
    const snapshot = takeSnapshot();
    let timeUnixNano = BigInt(Date.now()) * 1000000n;
    if (timeUnixNano <= lastExportTimeNs) {
      timeUnixNano = lastExportTimeNs + 1n;
    }
    pendingExport = {
      payload: createOtlpPayload(snapshot, metricsStartTimeNs, timeUnixNano),
      timeUnixNano,
    };
  }

  const authorization = Buffer.from(`${metricsConfig.accountId}:${metricsConfig.apiKey}`).toString('base64');
  const response = await fetch(metricsConfig.endpointUrl, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${authorization}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(pendingExport.payload),
    signal: AbortSignal.timeout(10000),
  });

  const responseBody = await response.text();
  if (!response.ok) {
    throw new Error(`Grafana metrics export failed with HTTP ${response.status}: ${responseBody.slice(0, 500)}`);
  }

  if (responseBody) {
    try {
      const responseData = JSON.parse(responseBody);
      const rejectedDataPoints = responseData.partialSuccess?.rejectedDataPoints ?? 0;
      if (rejectedDataPoints > 0) {
        console.error('Grafana rejected metric data points', responseData.partialSuccess);
      }
    } catch {
      // Some OTLP endpoints return an empty or non-JSON success body.
    }
  }

  lastExportTimeNs = pendingExport.timeUnixNano;
  pendingExport = undefined;
}

function startMetricsExporter(periodMs = 60000) {
  if (metricsExportTimer) {
    return metricsExportTimer;
  }

  metricsExportTimer = setInterval(() => {
    if (metricsExportInProgress) {
      return;
    }

    metricsExportInProgress = true;
    sendMetrics()
      .catch((error) => console.error('Error sending metrics to Grafana', error))
      .finally(() => {
        metricsExportInProgress = false;
      });
  }, periodMs);
  metricsExportTimer.unref();
  return metricsExportTimer;
}

module.exports = {
  requestTracker,
  recordAuthAttempt,
  recordActiveUser,
  pizzaPurchase,
  collectSystemMetrics,
  startSystemMetrics,
  sendMetrics,
  startMetricsExporter,
  takeSnapshot,
};
