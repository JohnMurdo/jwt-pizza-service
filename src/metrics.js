// Metrics are aggregated in memory until the Grafana exporter drains a snapshot.
// Keep attributes low-cardinality: do not add user IDs, emails, or raw URLs.
const pendingMetrics = new Map();
const activeUserIds = new Set();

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
  };
  metric.count += 1;
  metric.sum += valueMs;
  metric.min = Math.min(metric.min, valueMs);
  metric.max = Math.max(metric.max, valueMs);
  pendingMetrics.set(key, metric);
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
  const snapshot = [...pendingMetrics.values()];
  pendingMetrics.clear();
  snapshot.push({
    name: 'active_users',
    type: 'gauge',
    attributes: {},
    value: activeUserIds.size,
  });
  activeUserIds.clear();
  return snapshot;
}

module.exports = {
  requestTracker,
  recordAuthAttempt,
  recordActiveUser,
  pizzaPurchase,
  takeSnapshot,
};
