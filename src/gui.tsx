import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { Command, MenuItem, Panel, Plugin, type MountedSession, type PanelTab } from "@opencode/plugin/gui"
import { Timeline, type TimelineRow, type TimelineView } from "../rpc"
import { STATUS_ICON, amount, amountLabel, cacheRate, clock, duration, errorText, inputTokens, money, percent, shortModel, tokens } from "../view"

const PANEL = "timeline"

const COLORS: Record<string, string> = {
  running: "#3b82f6",
  succeeded: "#22c55e",
  failed: "#ef4444",
  interrupted: "#f59e0b",
  pending: "#94a3b8",
  idle: "#94a3b8",
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Subagent timeline",
      "panel.title": "Subagents",
      description: "Start order, runtime, tokens and cost of every subagent",
      group: "Subagents",
      root: "Main session",
      unit: "subagents",
      running: "running",
      empty: "No subagents yet.",
      loading: "Reading…",
      footer: "Click a row to open that subagent session.",
      truncated: "Showing the most recent 200 subagents.",
      run: "run",
      wall: "span",
      estimated: "estimated",
      segments: "segments",
      dispatched: "dispatched",
      started: "started",
      cost: "cost",
      paid: "paid",
      amountNote: "Amounts are estimated from model unit prices.",
      tokens: "tokens",
      "view.compact": "Summary",
      "view.detail": "Details",
      total: "Total",
      input: "in",
      output: "out",
      cache: "cache",
      model: "model",
      duration: "duration",
      subagent: "subagent",
      "status.pending": "pending",
      "status.running": "running",
      "status.succeeded": "succeeded",
      "status.failed": "failed",
      "status.interrupted": "interrupted",
      "status.idle": "done",
    },
    zh: {
      title: "子代理时间线",
      "panel.title": "子代理",
      description: "每个子代理的启动顺序、运行时长、Token 与金额",
      group: "子代理",
      root: "主会话",
      unit: "个",
      running: "运行中",
      empty: "这一轮还没有子代理。",
      loading: "读取中…",
      footer: "点一行打开对应的子代理会话。",
      truncated: "仅显示最近的 200 个子代理。",
      run: "运行",
      wall: "跨度",
      estimated: "估算",
      segments: "段",
      dispatched: "派发",
      started: "启动",
      cost: "金额",
      paid: "实付",
      amountNote: "金额按模型单价估算",
      tokens: "tokens",
      "view.compact": "简介",
      "view.detail": "明细",
      total: "合计",
      input: "输入",
      output: "输出",
      cache: "缓存",
      model: "模型",
      duration: "时长",
      subagent: "子代理",
      "status.pending": "等待",
      "status.running": "运行中",
      "status.succeeded": "成功",
      "status.failed": "失败",
      "status.interrupted": "中断",
      "status.idle": "结束",
    },
  },
  setup(ctx) {
    const key = `${ctx.id}:${PANEL}`

    const open = () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.toggle(key, session)
    }

    const tab: PanelTab = {
      id: PANEL,
      get title() {
        return ctx.t("panel.title")
      },
      closable: "compact",
    }

    const TimelineBody = (props: { session: MountedSession }) => {
      const [view, setView] = createSignal<TimelineView>()
      const [error, setError] = createSignal<string>()
      const [now, setNow] = createSignal(Date.now())
      const [fetchedAt, setFetchedAt] = createSignal(0)
      let alive = true
      let busy = false
      let last = 0
      let generation = 0

      const load = async (sessionID: string) => {
        if (!sessionID || busy || !alive) return
        const request = generation
        busy = true
        try {
          const response = (await props.session.server.client
            .rpc(Timeline)
            .timeline({ sessionID, maxDepth: 1, limit: 200 })) as TimelineView
          if (!alive || request !== generation) return
          setView(response)
          setFetchedAt(Date.now())
          setError(undefined)
          last = Date.now() + (response.sessions.some((row) => row.status === "running") ? 2_000 : 10_000)
        } catch (cause) {
          if (alive) setError(errorText(cause))
          // A failing RPC must not turn the 1s duration tick into a 1s retry loop.
          last = Date.now() + 10_000
        } finally {
          busy = false
        }
      }

      // The side panel can be open in the strip while its pane is hidden or another tab is
      // selected. In those states there is nothing to update, so no timer and no RPC.
      const visible = () => ctx.layout.state(key, props.session) === "visible"
      let timer: ReturnType<typeof setInterval> | undefined

      const tick = () => {
        if ((view()?.sessions ?? []).some((row) => row.status === "running")) setNow(Date.now())
        if (!visible()) return
        const sessionID = props.session.id
        if (!sessionID || Date.now() < last) return
        void load(sessionID)
      }

      const start = () => {
        if (!timer) timer = setInterval(tick, 1_000)
      }
      const stop = () => {
        if (!timer) return
        clearInterval(timer)
        timer = undefined
      }

      createEffect(() => {
        const sessionID = props.session.id
        const shown = visible()
        generation++
        if (!sessionID || !shown) {
          stop()
          return
        }
        start()
        setView(undefined)
        setError(undefined)
        last = 0
        void load(sessionID)
      })

      onCleanup(() => {
        alive = false
        stop()
      })

      const rows = () => view()?.sessions ?? []
      const [mode, setMode] = createSignal<"compact" | "detail">("compact")
      const totals = () => {
        const list = rows()
        const input = list.reduce((sum, row) => sum + inputTokens(row), 0)
        const output = list.reduce((sum, row) => sum + row.output, 0)
        const cacheRead = list.reduce((sum, row) => sum + row.cacheRead, 0)
        const amounts = list.map(amount).filter((value): value is number => value !== undefined)
        const cost = amounts.reduce((sum, value) => sum + value, 0)
        return { input, output, cache: input > 0 ? cacheRead / input : 0, cost: amounts.length > 0 ? cost : undefined }
      }
      const origin = () => {
        const list = rows()
        return list.length > 0 ? Math.min(...list.map((row) => row.startedAt)) : 0
      }
      const serverNow = () => {
        const value = view()
        if (!value) return Date.now()
        return value.generatedAt + Math.max(0, now() - fetchedAt())
      }
      const endOf = (row: TimelineRow) => (row.status === "running" ? serverNow() : row.endedAt || row.startedAt)
      const span = () => {
        const list = rows()
        if (list.length === 0) return 1
        return Math.max(1, Math.max(...list.map(endOf)) - origin())
      }
      const durationOf = (row: TimelineRow) => {
        const base = row.runMs > 0 ? row.runMs : Math.max(0, endOf(row) - row.startedAt)
        if (row.status !== "running") return base
        const generated = view()?.generatedAt ?? Date.now()
        return base + Math.max(0, serverNow() - generated)
      }
      const running = () => rows().filter((row) => row.status === "running").length
      const position = (row: TimelineRow) => Math.max(0, Math.min(100, ((row.startedAt - origin()) / span()) * 100))
      const width = (row: TimelineRow) =>
        Math.max(0.4, Math.min(100 - position(row), ((endOf(row) - row.startedAt) / span()) * 100))

      const tip = (row: TimelineRow) => {
        const parts = [
          row.title || row.id,
          `${row.agent || "agent"} · ${row.model || "—"}`,
          `${clock(row.startedAt)} → ${row.status === "running" ? ctx.t("status.running") : row.endedAt ? clock(row.endedAt) : "—"}`,
          `${ctx.t("run")} ${duration(durationOf(row))}`,
        ]
        const wall = endOf(row) - row.startedAt
        if (wall - durationOf(row) > 1_000) parts.push(`${ctx.t("wall")} ${duration(wall)}`)
        if (row.spawnedAt < row.startedAt - 1_000) parts.push(`${ctx.t("dispatched")} ${clock(row.spawnedAt)}`)
        parts.push(`${row.estimated ? ctx.t("estimated") : `${row.runs} ${ctx.t("segments")}`}`)
        parts.push(
          `${ctx.t("input")} ${tokens(inputTokens(row))} · ${ctx.t("output")} ${tokens(row.output)} · ${ctx.t("cache")} ${percent(cacheRate(row))}`,
        )
        parts.push(`${ctx.t("cost")} ${amountLabel(row)} · ${ctx.t("paid")} ${money(row.cost)}`)
        parts.push(`${ctx.t("tokens")} ${tokens(row.tokens)}`)
        parts.push(row.id)
        return parts.join("\n")
      }

      const openSession = (row: TimelineRow) => {
        const session = props.session
        if (session) ctx.tabs.open({ server: session.server.id, id: row.id }, { focus: true })
      }

      return (
        <div style="display:flex;flex-direction:column;height:100%;min-height:0;font-size:12px">
          <div style="padding:10px 12px 6px;display:flex;flex-direction:column;gap:4px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <div style="display:flex;align-items:center;gap:8px;min-width:0">
                <strong style="font-size:13px;font-weight:600">{ctx.t("panel.title")}</strong>
                <div style="display:flex;align-items:center;gap:2px;background:rgba(128,128,128,.08);border-radius:6px;padding:2px">
                  <button
                    onClick={() => setMode("compact")}
                    style={`border:0;border-radius:4px;padding:2px 8px;font-size:10px;cursor:pointer;color:inherit;background:${mode() === "compact" ? "rgba(128,128,128,.22)" : "transparent"};opacity:${mode() === "compact" ? 1 : 0.5}`}
                  >
                    {ctx.t("view.compact")}
                  </button>
                  <button
                    onClick={() => setMode("detail")}
                    style={`border:0;border-radius:4px;padding:2px 8px;font-size:10px;cursor:pointer;color:inherit;background:${mode() === "detail" ? "rgba(128,128,128,.22)" : "transparent"};opacity:${mode() === "detail" ? 1 : 0.5}`}
                  >
                    {ctx.t("view.detail")}
                  </button>
                </div>
              </div>
              <span style="font-size:10px;opacity:.5;white-space:nowrap;font-variant-numeric:tabular-nums">
                {rows().length > 0
                  ? `${rows().length} ${ctx.t("unit")} · ${running()} ${ctx.t("running")} · ${ctx.t("wall")} ${duration(span())}`
                  : ""}
              </span>
            </div>
            <Show when={view()}>
              {(value) => (
                <div style="font-size:11px;opacity:.55;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                  {`${ctx.t("root")} · ${value().root.title || value().root.agent || value().root.id}`}
                </div>
              )}
            </Show>
            <Show when={mode() === "detail" && rows().length > 0}>
              <div style="font-size:10px;opacity:.6;font-variant-numeric:tabular-nums">
                {`${ctx.t("total")} · ${ctx.t("input")} ${tokens(totals().input)} · ${ctx.t("output")} ${tokens(totals().output)} · ${ctx.t("cache")} ${percent(totals().cache)} · ${ctx.t("cost")} ${totals().cost === undefined ? "—" : money(totals().cost ?? 0)}`}
              </div>
            </Show>
          </div>

          <Show when={error()}>
            <div style="margin:0 12px 6px;padding:6px 8px;border-radius:4px;background:rgba(239,68,68,.12);color:#ef4444;font-size:11px">
              {`刷新失败：${error()}`}
            </div>
          </Show>

          <Show when={view()} fallback={<div style="padding:24px;text-align:center;opacity:.5;font-size:11px">{ctx.t("loading")}</div>}>
            <Show
              when={rows().length > 0}
              fallback={<div style="padding:24px;text-align:center;opacity:.5;font-size:11px">{ctx.t("empty")}</div>}
            >
              <Show
                when={mode() === "compact"}
                fallback={
                  <div style="display:flex;flex-direction:column;flex:1;min-height:0">
                    <div style="display:grid;grid-template-columns:52px minmax(96px,1fr) 110px 52px 42px 42px 38px 50px;gap:6px;padding:0 12px 4px;font-size:10px;opacity:.4">
                      <span>{ctx.t("started")}</span>
                      <span>{ctx.t("subagent")}</span>
                      <span>{ctx.t("model")}</span>
                      <span style="text-align:right">{ctx.t("duration")}</span>
                      <span style="text-align:right">{ctx.t("input")}</span>
                      <span style="text-align:right">{ctx.t("output")}</span>
                      <span style="text-align:right">{ctx.t("cache")}</span>
                      <span style="text-align:right">{ctx.t("cost")}</span>
                    </div>
                    <div style="flex:1;min-height:0;overflow:auto;padding:0 12px 8px">
                      <For each={rows()}>
                        {(row) => (
                          <div
                            title={tip(row)}
                            onClick={() => openSession(row)}
                            style="display:grid;grid-template-columns:52px minmax(96px,1fr) 110px 52px 42px 42px 38px 50px;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid rgba(128,128,128,.08);cursor:pointer;font-size:10px"
                          >
                            <span style="opacity:.55;font-variant-numeric:tabular-nums">{clock(row.startedAt).slice(0, 5)}</span>
                            <span
                              style={`overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:${(row.depth - 1) * 10}px`}
                            >
                              <span style="opacity:.55">{row.agent || "agent"}</span>
                              {" · "}
                              {row.title || "（无标题）"}
                            </span>
                            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.7">
                              {shortModel(row.model) || "—"}
                            </span>
                            <span
                              style={`text-align:right;white-space:nowrap;color:${COLORS[row.status] ?? "#94a3b8"};font-variant-numeric:tabular-nums`}
                            >
                              {`${row.estimated ? "~" : ""}${duration(durationOf(row))} ${STATUS_ICON[row.status]}`}
                            </span>
                            <span style="text-align:right;font-variant-numeric:tabular-nums">{tokens(inputTokens(row))}</span>
                            <span style="text-align:right;font-variant-numeric:tabular-nums">{tokens(row.output)}</span>
                            <span style="text-align:right;font-variant-numeric:tabular-nums">{percent(cacheRate(row))}</span>
                            <span style="text-align:right;font-variant-numeric:tabular-nums">{amountLabel(row)}</span>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                }
              >
                <div style="display:grid;grid-template-columns:76px minmax(120px,220px) 1fr 78px;gap:8px;padding:0 12px 4px;font-size:10px;opacity:.4">
                  <span />
                  <span />
                  <div style="display:flex;justify-content:space-between">
                    <span>0:00</span>
                    <span>{duration(span() / 2)}</span>
                    <span>{duration(span())}</span>
                  </div>
                  <span />
                </div>

                <div style="flex:1;min-height:0;overflow:auto;padding:0 12px 8px">
                  <For each={rows()}>
                    {(row) => (
                      <div
                        title={tip(row)}
                        onClick={() => openSession(row)}
                        style="display:grid;grid-template-columns:76px minmax(120px,220px) 1fr 78px;gap:8px;align-items:center;padding:4px 0;border-bottom:1px solid rgba(128,128,128,.08);cursor:pointer"
                      >
                        <span style="font-size:10px;opacity:.55;font-variant-numeric:tabular-nums">{clock(row.startedAt)}</span>
                        <span
                          style={`font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:${(row.depth - 1) * 10}px`}
                        >
                          <span style="opacity:.55">{row.agent || "agent"}</span>
                          {" · "}
                          {row.title || "（无标题）"}
                        </span>
                        <div style="position:relative;height:14px;background:rgba(128,128,128,.08);border-radius:3px;overflow:hidden">
                          <div
                            style={`position:absolute;left:${position(row)}%;top:50%;width:${width(row)}%;height:10px;transform:translateY(-50%);border-radius:3px;background:${COLORS[row.status] ?? "#94a3b8"};opacity:${row.status === "pending" ? 0.45 : 0.9}`}
                          />
                        </div>
                        <span
                          style={`font-size:10px;text-align:right;white-space:nowrap;color:${COLORS[row.status] ?? "#94a3b8"};font-variant-numeric:tabular-nums`}
                        >
                          {`${row.estimated ? "~" : ""}${duration(durationOf(row))} ${STATUS_ICON[row.status]}`}
                        </span>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
          </Show>

          <div style="padding:6px 12px 10px;font-size:10px;opacity:.45;border-top:1px solid rgba(128,128,128,.12)">
            {view()?.truncated ? ctx.t("truncated") : ctx.t("footer")}
            {" · "}
            {ctx.t("amountNote")}
          </div>
        </div>
      )
    }

    ctx.add(Panel, {
      id: PANEL,
      region: "side",
      width: 560,
      mobile: {
        get title() {
          return ctx.t("panel.title")
        },
        order: 45,
        kind: "menu",
        icon: "status",
      },
      list: (input) => (input.open.includes(PANEL) ? [tab] : []),
      render: (props) => <TimelineBody session={props.session} />,
    })

    ctx.add(Command, (): Command => ({
      id: "open",
      title: ctx.t("title"),
      description: ctx.t("description"),
      group: ctx.t("group"),
      section: "session",
      slash: { name: "subagent-timeline" },
      run: open,
    }))

    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "open",
        title: ctx.t("panel.title"),
        icon: "status",
        opened: !!session && ctx.layout.state(key, session) !== "closed",
        run: () => {
          if (session) ctx.layout.open(key, session)
        },
      }
    })
  },
})
