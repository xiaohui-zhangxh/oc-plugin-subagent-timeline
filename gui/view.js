// Formatting helpers shared by the Psychoscript GUI; kept in step with view.ts.

const STATUS_ICON = Object.freeze({
  pending: "·",
  running: "▶",
  succeeded: "✓",
  failed: "✗",
  interrupted: "!",
  idle: "·",
});

const STATUS_COLOR = Object.freeze({
  pending: "text-weaker",
  running: "accent",
  succeeded: "status-success",
  failed: "status-danger",
  interrupted: "status-warning",
  idle: "text-weaker",
});

const pad = (value) => String(value).padStart(2, "0");

function clock(ms) {
  const date = new Date(ms);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function duration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total === 0) return ms > 0 ? "<1s" : "0s";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

function money(value) {
  if (!Number.isFinite(value) || value <= 0) return "$0";
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

function tokens(value) {
  if (value >= 1000000) return `${(value / 1000000).toFixed(1)}m`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

function inputTokens(row) {
  return row.input + row.cacheRead + row.cacheWrite;
}

function cacheRate(row) {
  const total = inputTokens(row);
  return total > 0 ? row.cacheRead / total : 0;
}

function percent(value) {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}

function shortModel(model) {
  return model.includes("/") ? model.slice(model.indexOf("/") + 1) : model;
}

function amount(row) {
  if (row.priced) return row.calcCost;
  if (row.cost > 0) return row.cost;
  return undefined;
}

function amountLabel(row) {
  const value = amount(row);
  return value === undefined ? "—" : money(value);
}

function errorText(cause) {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (cause && typeof cause === "object") {
    if (typeof cause.message === "string" && cause.message) return cause.message;
    if (typeof cause.type === "string") return cause.type;
    try {
      return JSON.stringify(cause);
    } catch {
      return "请求失败";
    }
  }
  return String(cause === undefined || cause === null ? "请求失败" : cause);
}

module.exports = {
  STATUS_ICON,
  STATUS_COLOR,
  clock,
  duration,
  money,
  tokens,
  inputTokens,
  cacheRate,
  percent,
  shortModel,
  amount,
  amountLabel,
  errorText,
};
