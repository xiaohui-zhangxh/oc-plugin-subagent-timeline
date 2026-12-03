import type { TimelineRow, TimelineStatus } from "./rpc"

export const STATUS_ICON: Record<TimelineStatus, string> = {
  pending: "·",
  running: "▶",
  succeeded: "✓",
  failed: "✗",
  interrupted: "!",
  idle: "·",
}

export const STATUS_LABEL: Record<TimelineStatus, string> = {
  pending: "等待",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  interrupted: "中断",
  idle: "结束",
}

const pad = (value: number) => String(value).padStart(2, "0")

export function clock(ms: number): string {
  const date = new Date(ms)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

// Human-readable duration with at most two adjacent units. Seconds disappear once the duration
// reaches an hour, and zero trailing units are dropped: 51h45m15s -> "51h 45m", 6m56s -> "6m 56s".
export function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000))
  if (total === 0) return ms > 0 ? "<1s" : "0s"
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const seconds = total % 60
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
  return `${seconds}s`
}

function charWidth(char: string): number {
  return /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(char)
    ? 2
    : 1
}

export function textWidth(text: string): number {
  let width = 0
  for (const char of text) width += charWidth(char)
  return width
}

export function truncate(text: string, max: number): string {
  if (max <= 1) return ""
  let out = ""
  let width = 0
  for (const char of text) {
    const next = charWidth(char)
    if (width + next > max - 1) return `${out}…`
    out += char
    width += next
  }
  return out
}

export function money(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0"
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`
}

export function tokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

// Prompt tokens: non-cached input, cache reads and cache writes. The table's "input" column
// shows this total; the cache rate below shows how much of it was served from cache.
export function inputTokens(row: TimelineRow): number {
  return row.input + row.cacheRead + row.cacheWrite
}

export function cacheRate(row: TimelineRow): number {
  const total = inputTokens(row)
  return total > 0 ? row.cacheRead / total : 0
}

export function percent(value: number): string {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`
}

export function shortModel(model: string): string {
  return model.includes("/") ? model.slice(model.indexOf("/") + 1) : model
}

// Estimated API cost from the model's unit prices, falling back to the billed amount when the
// model has no price entry. Undefined means neither source has a number worth showing.
export function amount(row: TimelineRow): number | undefined {
  if (row.priced) return row.calcCost
  if (row.cost > 0) return row.cost
  return undefined
}

export function amountLabel(row: TimelineRow): string {
  const value = amount(row)
  return value === undefined ? "—" : money(value)
}

// RPC rejections are sometimes plain objects rather than Error instances; String(object) would
// render "[object Object]" in the panel header.
export function errorText(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  if (typeof cause === "string") return cause
  if (cause && typeof cause === "object") {
    const value = cause as { message?: unknown; type?: unknown; _tag?: unknown }
    if (typeof value.message === "string" && value.message) return value.message
    if (typeof value.type === "string") return value.type
    try {
      return JSON.stringify(cause)
    } catch {
      return "请求失败"
    }
  }
  return String(cause ?? "请求失败")
}
