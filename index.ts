import { Plugin } from "@opencode/plugin"
import { Timeline, type TimelineRow, type TimelineStatus, type TimelineView } from "./rpc"

type SessionInfo = {
  id: string
  parentID?: string
  agent?: string
  title?: string
  model?: { providerID: string; id: string; variant?: string }
  outcome?: "succeeded" | "failed" | "interrupted"
  cost?: number
  tokens?: {
    input?: number
    output?: number
    reasoning?: number
    cache?: { read?: number; write?: number }
  }
  time?: { created?: unknown; updated?: unknown; busy?: unknown; idle?: unknown }
}

type Span = { start: number; end: number }

type Message = {
  type?: string
  time?: { created?: unknown; completed?: unknown }
}

// The session table only keeps the last execution. A subagent that is woken again later loses the
// original run, so the server records execution spans as they happen. The table remains the
// fallback for sessions that started before the plugin loaded or after a server restart.
type Trace = {
  spans: Span[]
  outcome?: "succeeded" | "failed" | "interrupted"
  updatedAt: number
  lastStartID?: string
  lastEndID?: string
  // Some bookkeeping events (a session move emits `location-switched` + `idle`) start and end a
  // zero-work execution, which overwrites `time.busy/idle` with a few milliseconds. `recoverAt`
  // records a transcript rebuild and keeps it from repeating on every poll.
  recovered?: boolean
  recoverAt?: number
}

type Price = { input?: number; output?: number; cache?: { read?: number; write?: number } }
type ModelInfo = { providerID: string; id: string; cost?: Price[] }

const MAX_DEPTH = 4
const MAX_ROWS = 400
const PAGE = 100
const MAX_TRACES = 4000
const TRACE_TTL = 7 * 24 * 3_600_000
const PRICE_TTL = 5 * 60_000
const RECOVER_TTL = 10 * 60_000
const RECOVER_BUDGET = 1_200
const RECOVER_LIMIT = 40
const RECOVER_TIMEOUT = 3_000

let priceCache: { at: number; map: Map<string, Price> } | undefined

const guard = globalThis as typeof globalThis & { __subagentTimelineTrace?: Map<string, Trace> }
const traces = (guard.__subagentTimelineTrace ??= new Map<string, Trace>())

function millis(value: unknown): number {
  if (typeof value === "number") return value
  if (value instanceof Date) return value.getTime()
  if (value && typeof value === "object") {
    const time = value as { epochMillis?: unknown; epochMilliseconds?: unknown }
    if (typeof time.epochMillis === "number") return time.epochMillis
    if (typeof time.epochMilliseconds === "number") return time.epochMilliseconds
  }
  return 0
}

function openSpan(trace: Trace): Span | undefined {
  for (let index = trace.spans.length - 1; index >= 0; index--) {
    if (trace.spans[index].end === 0) return trace.spans[index]
  }
  return undefined
}

function traceOf(sessionID: string): Trace {
  let trace = traces.get(sessionID)
  if (!trace) {
    trace = { spans: [], updatedAt: 0 }
    traces.set(sessionID, trace)
  }
  return trace
}

// Every turn starts with a user/synthetic message and is closed by the `idle` marker the server
// writes when the execution ends. Markers without such messages (a location or model switch) did
// no work and must not become a sub-second span.
function spansFromMessages(messages: readonly Message[]): Span[] {
  const spans: Span[] = []
  let start = 0
  let end = 0
  const flush = () => {
    if (start > 0 && end > start) spans.push({ start, end })
    start = 0
    end = 0
  }
  for (const message of messages) {
    const created = millis(message.time?.created)
    if (created <= 0) continue
    if (message.type === "idle") {
      flush()
      continue
    }
    const work =
      message.type === "assistant" || message.type === "user" || message.type === "synthetic" || message.type === "shell" || message.type === "compaction"
    if (!work) continue
    if (start === 0) start = created
    const completed = millis(message.time?.completed)
    end = Math.max(end, completed, created)
  }
  flush()
  return spans
}

async function recover(ctx: Plugin.Context, info: SessionInfo, trace: Trace) {
  trace.recoverAt = Date.now()
  let cancel: (() => void) | undefined
  const context = ctx.session.context({ sessionID: info.id }).catch(() => undefined)
  // A stuck context read must not hold the whole poll; give up and let a later poll retry.
  const timeout = new Promise<undefined>((resolve) => {
    const handle = setTimeout(resolve, RECOVER_TIMEOUT)
    cancel = () => clearTimeout(handle)
  })
  const messages = (await Promise.race([context, timeout])) as readonly Message[] | undefined
  if (cancel) cancel()
  // A live execution may have been recorded while the transcript was in flight.
  if (!Array.isArray(messages) || messages.length === 0 || trace.spans.length > 0) return
  const spans = spansFromMessages(messages)
  if (spans.length === 0) return
  trace.spans = spans
  trace.recovered = true
  trace.updatedAt = spans[spans.length - 1].end
  if (!trace.outcome && info.outcome) trace.outcome = info.outcome
}

// Sessions that finished before the plugin loaded have no live spans. Rebuild their turns from the
// transcript; the session table only keeps the last execution and some events overwrite even that,
// so it is the fallback when the transcript is missing.
async function hydrate(ctx: Plugin.Context, info: SessionInfo, now: number): Promise<boolean> {
  const trace = traces.get(info.id)
  if (trace && trace.spans.length > 0) return false
  const busy = millis(info.time?.busy)
  const idle = millis(info.time?.idle)
  // A running execution records its own span; rebuilding it from the transcript would double count.
  if (busy > 0 && busy > idle) return false
  const target = trace ?? traceOf(info.id)
  if (target.recoverAt && now - target.recoverAt < RECOVER_TTL) return false
  await recover(ctx, info, target)
  return true
}

function recordStart(sessionID: string, at: number, eventID: string) {
  const trace = traceOf(sessionID)
  if (trace.lastStartID === eventID) return
  trace.lastStartID = eventID
  trace.updatedAt = at
  if (openSpan(trace)) return
  trace.spans.push({ start: at, end: 0 })
}

async function recordEnd(
  ctx: Plugin.Context,
  sessionID: string,
  type: "session.execution.succeeded" | "session.execution.failed" | "session.execution.interrupted",
  at: number,
  eventID: string,
) {
  const trace = traceOf(sessionID)
  if (trace.lastEndID === eventID) return
  trace.lastEndID = eventID
  trace.updatedAt = at
  trace.outcome = type === "session.execution.succeeded" ? "succeeded" : type === "session.execution.failed" ? "failed" : "interrupted"

  const open = openSpan(trace)
  if (open) {
    open.end = at
    return
  }

  // The plugin loaded after this execution started, so there is no start event. The session's
  // busy time is the start of its most recent execution, which is the one that just ended.
  const info = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
  const start = millis(info?.time?.busy) || millis(info?.time?.created)
  if (start > 0 && start <= at) trace.spans.push({ start, end: at })
}

async function watch(ctx: Plugin.Context, signal: AbortSignal) {
  try {
    for await (const event of ctx.event.subscribe({
      types: [
        "session.execution.started",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
        "session.deleted",
      ],
      signal,
    })) {
      if (event.type === "session.deleted") {
        traces.delete(String(event.data.sessionID))
        continue
      }
      const sessionID = String(event.data.sessionID)
      const eventID = String(event.id)
      if (event.type === "session.execution.started") {
        recordStart(sessionID, event.created, eventID)
        continue
      }
      await recordEnd(ctx, sessionID, event.type, event.created, eventID)
    }
  } catch {
    // The RPC fallback still reads the session table while the event stream is unavailable.
  }
}

function prune(now: number) {
  if (traces.size <= MAX_TRACES) return
  for (const [id, trace] of traces) {
    if (trace.spans.every((span) => span.end > 0) && trace.updatedAt < now - TRACE_TTL) traces.delete(id)
    if (traces.size <= MAX_TRACES / 2) break
  }
}

// The model list carries the per-million-token price behind every model. `session.cost` is the
// billed amount, which is always 0 on subscription plans such as OpenCode Go, so the detail view
// also estimates the equivalent API cost from the same token counts and these prices.
async function modelPrices(ctx: Plugin.Context) {
  if (priceCache && Date.now() - priceCache.at < PRICE_TTL) return priceCache.map
  try {
    const response = await ctx.model.list()
    const models = (response?.data ?? []) as unknown as ModelInfo[]
    const map = new Map<string, Price>()
    const byID = new Map<string, Price>()
    for (const model of models) {
      const price = model.cost?.[0]
      if (!price) continue
      map.set(`${model.providerID}/${model.id}`, price)
      if (!byID.has(model.id)) byID.set(model.id, price)
    }
    // Routers such as teamorouter sometimes list a model with no price of their own. Use the
    // first priced model with the same id so their rows still get an estimate instead of "—".
    for (const model of models) {
      const key = `${model.providerID}/${model.id}`
      if (map.has(key)) continue
      const fallback = byID.get(model.id)
      if (fallback) map.set(key, fallback)
    }
    priceCache = { at: Date.now(), map }
    return map
  } catch {
    return new Map<string, Price>()
  }
}

// A missed end event leaves a span open; a missed start event leaves a live session without one.
// The session table's busy/idle pair is enough to close or open the gap.
function reconcile(trace: Trace, busy: number, idle: number, live: boolean, now: number) {
  let open = openSpan(trace)
  if (open && !live) {
    open.end = idle > open.start ? idle : trace.updatedAt > open.start ? trace.updatedAt : now
    open = undefined
  }
  if (!open && live && busy > 0) {
    const last = trace.spans[trace.spans.length - 1]
    if (!last || busy > last.end) {
      trace.spans.push({ start: busy, end: 0 })
    }
  }
  open = openSpan(trace)
  if (open && live && busy > open.start + 1_000) {
    open.end = idle > open.start ? idle : trace.updatedAt > open.start ? trace.updatedAt : open.start
    trace.spans.push({ start: busy, end: 0 })
  }
}

function toRow(info: SessionInfo, depth: number, now: number, prices: Map<string, Price>): TimelineRow {
  const created = millis(info.time?.created)
  const busy = millis(info.time?.busy)
  const idle = millis(info.time?.idle)
  const live = busy > 0 && busy > idle
  let trace = traces.get(info.id)
  // A session already running when the plugin loaded has no start event. Seed an open span from
  // its busy time so the next end event closes a real span instead of the table fallback.
  if (!trace && live && busy > 0) {
    trace = traceOf(info.id)
    trace.spans.push({ start: busy, end: 0 })
    trace.updatedAt = now
  }
  if (trace) reconcile(trace, busy, idle, live, now)

  const open = trace ? openSpan(trace) : undefined
  const spans = trace?.spans ?? []
  const status: TimelineStatus = open
    ? "running"
    : (trace?.outcome ?? info.outcome ?? (spans.length > 0 ? "idle" : busy > 0 ? "idle" : "pending"))
  const startedAt = spans.length > 0 ? spans[0].start : busy > 0 ? busy : created
  const last = spans.length > 0 ? spans[spans.length - 1] : undefined
  const endedAt = open ? 0 : last && last.end > 0 ? last.end : live ? 0 : idle
  const runMs =
    spans.length > 0
      ? spans.reduce((sum, span) => sum + Math.max(0, (span.end || now) - span.start), 0)
      : Math.max(0, (endedAt || now) - startedAt)
  const tokens = info.tokens
    ? (info.tokens.input ?? 0) +
      (info.tokens.output ?? 0) +
      (info.tokens.reasoning ?? 0) +
      (info.tokens.cache?.read ?? 0) +
      (info.tokens.cache?.write ?? 0)
    : 0
  const input = info.tokens?.input ?? 0
  const output = info.tokens?.output ?? 0
  const reasoning = info.tokens?.reasoning ?? 0
  const cacheRead = info.tokens?.cache?.read ?? 0
  const cacheWrite = info.tokens?.cache?.write ?? 0
  const model = info.model ? `${info.model.providerID}/${info.model.id}` : ""
  const price = model ? prices.get(model) : undefined
  const calcCost = price
    ? (input * (price.input ?? 0) +
        (output + reasoning) * (price.output ?? 0) +
        cacheRead * (price.cache?.read ?? 0) +
        cacheWrite * (price.cache?.write ?? 0)) /
      1_000_000
    : 0

  return {
    id: info.id,
    parentID: info.parentID ?? "",
    depth,
    agent: info.agent ?? "",
    title: info.title ?? "",
    model,
    status,
    spawnedAt: created,
    startedAt,
    endedAt,
    runMs,
    runs: spans.length > 0 ? spans.length : startedAt > 0 ? 1 : 0,
    estimated: spans.length === 0 || Boolean(trace?.recovered),
    cost: typeof info.cost === "number" ? info.cost : 0,
    calcCost,
    priced: Boolean(price),
    input,
    output,
    cacheRead,
    cacheWrite,
    tokens,
  }
}

async function climb(ctx: Plugin.Context, sessionID: string) {
  let current = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
  const seen = new Set<string>()
  for (let depth = 0; depth < 10 && current?.parentID; depth++) {
    if (seen.has(current.id)) break
    seen.add(current.id)
    current = (await ctx.session.get({ sessionID: current.parentID }).catch(() => undefined)) as SessionInfo | undefined
  }
  return current
}

async function children(ctx: Plugin.Context, parentID: string, limit: number) {
  const rows: SessionInfo[] = []
  let cursor: string | undefined
  let more = false
  for (let page = 0; page < 10 && rows.length < limit; page++) {
    const response = await ctx.session.list({
      parentID,
      order: "desc",
      limit: Math.min(PAGE, Math.max(1, limit - rows.length)),
      ...(cursor ? { cursor } : {}),
    })
    const data = (response?.data ?? []) as unknown as SessionInfo[]
    rows.push(...data)
    cursor = response?.cursor?.next ?? undefined
    more = Boolean(cursor)
    if (!cursor) break
  }
  return { rows: rows.slice(0, limit), more }
}

async function build(ctx: Plugin.Context, sessionID: string, maxDepth: number, limit: number): Promise<TimelineView> {
  const now = Date.now()
  prune(now)
  const rootInfo = await climb(ctx, sessionID)
  if (!rootInfo) throw new Error(`找不到会话 ${sessionID}`)
  const prices = await modelPrices(ctx)

  const found: { info: SessionInfo; depth: number }[] = []
  const seen = new Set<string>()
  let truncated = false

  const first = await children(ctx, rootInfo.id, limit)
  truncated = first.more
  for (const info of first.rows) {
    if (seen.has(info.id)) continue
    seen.add(info.id)
    found.push({ info, depth: 1 })
  }

  let level = first.rows
  for (let depth = 2; depth <= maxDepth; depth++) {
    if (found.length >= limit) {
      truncated = true
      break
    }
    const next: SessionInfo[] = []
    for (const parent of level) {
      if (found.length >= limit) {
        truncated = true
        break
      }
      const result = await children(ctx, parent.id, limit - found.length)
      truncated = truncated || result.more
      for (const child of result.rows) {
        if (seen.has(child.id)) continue
        seen.add(child.id)
        found.push({ info: child, depth })
        next.push(child)
        if (found.length >= limit) {
          truncated = true
          break
        }
      }
    }
    if (next.length === 0) break
    level = next
  }

  // Rebuilding a transcript is much more expensive than listing sessions, so cap how many happen
  // per request; the next poll continues with the sessions that were skipped.
  const deadline = Date.now() + RECOVER_BUDGET
  let recovered = 0
  for (const { info } of found) {
    if (recovered >= RECOVER_LIMIT || Date.now() > deadline) break
    if (await hydrate(ctx, info, now)) recovered++
  }

  const builtAt = Date.now()
  const rows = found.map(({ info, depth }) => toRow(info, depth, builtAt, prices))
  rows.sort((left, right) => left.startedAt - right.startedAt || left.spawnedAt - right.spawnedAt || left.id.localeCompare(right.id))

  return {
    root: { id: rootInfo.id, title: rootInfo.title ?? "", agent: rootInfo.agent ?? "" },
    generatedAt: builtAt,
    truncated,
    sessions: rows,
  }
}

export default Plugin.define({
  id: "subagent-timeline",
  async setup(ctx) {
    await ctx.rpc.register(Timeline, {
      timeline: async (input) => {
        const { sessionID, maxDepth, limit } = input as {
          sessionID?: string
          maxDepth?: number
          limit?: number
        }
        if (!sessionID) throw new Error("缺少 sessionID")
        const depth = Math.min(MAX_DEPTH, Math.max(1, Math.round(maxDepth ?? 1)))
        const size = Math.min(MAX_ROWS, Math.max(1, Math.round(limit ?? 200)))
        return build(ctx, sessionID, depth, size)
      },
    })

    const abort = new AbortController()
    void watch(ctx, abort.signal)
    return () => abort.abort()
  },
})
