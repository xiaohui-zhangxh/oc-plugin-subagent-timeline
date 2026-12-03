import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"
import type { PanelInput } from "@opencode/plugin/tui/context"
import { Timeline, type TimelineRow, type TimelineView } from "./rpc"
import { STATUS_ICON, STATUS_LABEL, amount, amountLabel, cacheRate, clock, duration, errorText, inputTokens, money, percent, shortModel, tokens, truncate } from "./view"

const PANEL = "subagent-timeline.panel"
const WINDOW = 12
const POLL_FAST = 2_000
const POLL_SLOW = 10_000

export default Plugin.define({
  id: "subagent-timeline.tui",
  setup(ctx) {
    ctx.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "subagent-timeline.tui.open",
          title: "子代理时间线",
          group: "子代理",
          bind: "alt+t",
          palette: true,
          slash: { name: "subagent-timeline" },
          run: () => {
            if (ctx.ui.panel.current()?.name === PANEL) {
              ctx.ui.panel.close()
              return
            }
            if (!ctx.ui.panel.open(PANEL)) {
              ctx.ui.toast.show({ message: "先在会话中打开子代理时间线", variant: "info" })
            }
          },
        },
      ],
      bindings: ["subagent-timeline.tui.open"],
    }))

    const TimelinePanel = (props: { panel: PanelInput }) => {
      const rpc = ctx.client.rpc(Timeline)
      const [view, setView] = createSignal<TimelineView>()
      const [error, setError] = createSignal<string>()
      const [cursor, setCursor] = createSignal(0)
      const [now, setNow] = createSignal(Date.now())
      const [fetchedAt, setFetchedAt] = createSignal(0)
      const [mode, setMode] = createSignal<"compact" | "detail">("compact")
      let alive = true
      let busy = false
      let last = 0
      let generation = 0
      let debounce: ReturnType<typeof setTimeout> | undefined

      const load = async (sessionID: string) => {
        if (!sessionID || busy || !alive) return
        const request = generation
        busy = true
        try {
          const response = (await rpc.timeline({ sessionID, maxDepth: 1, limit: 200 })) as TimelineView
          if (!alive || request !== generation) return
          setView(response)
          setFetchedAt(Date.now())
          setError(undefined)
          last = Date.now() + (response.sessions.some((row) => row.status === "running") ? POLL_FAST : POLL_SLOW)
        } catch (cause) {
          if (alive) setError(errorText(cause))
          // A failing RPC must not turn the 1s duration tick into a 1s retry loop.
          last = Date.now() + POLL_SLOW
        } finally {
          busy = false
        }
      }

      const rows = () => view()?.sessions ?? []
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
      const windowSize = () => (mode() === "compact" ? WINDOW : 6)
      const totals = () => {
        const list = rows()
        const input = list.reduce((sum, row) => sum + inputTokens(row), 0)
        const output = list.reduce((sum, row) => sum + row.output, 0)
        const cacheRead = list.reduce((sum, row) => sum + row.cacheRead, 0)
        const amounts = list.map(amount).filter((value): value is number => value !== undefined)
        const cost = amounts.reduce((sum, value) => sum + value, 0)
        return { input, output, cache: input > 0 ? cacheRead / input : 0, cost: amounts.length > 0 ? cost : undefined }
      }
      const tone = (row: TimelineRow) => {
        if (row.status === "running") return ctx.theme.text.action.primary.base
        if (row.status === "succeeded") return ctx.theme.text.feedback.success.base
        if (row.status === "failed") return ctx.theme.text.feedback.error.base
        if (row.status === "interrupted") return ctx.theme.text.feedback.warning.base
        return ctx.theme.text.muted
      }
      const content = () => Math.max(24, props.panel.width - 8)
      const barWidth = () => Math.max(0, Math.min(16, content() - 48))
      const titleWidth = () => Math.max(8, Math.min(40, content() - 32 - barWidth()))
      const label = (row: TimelineRow) => (row.depth > 1 ? "└ " : "") + (row.title || row.model || "（无标题）")
      const bar = (row: TimelineRow) => {
        const width = barWidth()
        if (width <= 0) return ""
        const total = span()
        const left = Math.max(0, Math.min(width - 1, Math.round(((row.startedAt - origin()) / total) * width)))
        if (row.status === "pending") return " ".repeat(left) + "·"
        const length = Math.max(1, Math.min(width - left, Math.round(((endOf(row) - row.startedAt) / total) * width)))
        return " ".repeat(left) + "█".repeat(length)
      }
      const visible = createMemo(() => {
        const list = rows()
        if (list.length === 0) return []
        const size = windowSize()
        const index = Math.max(0, Math.min(cursor(), list.length - 1))
        const start = Math.max(0, Math.min(index - Math.floor(size / 2), Math.max(0, list.length - size)))
        return list.slice(start, start + size).map((row, offset) => ({ row, index: start + offset }))
      })
      const header = () => {
        const value = view()
        if (!value) return ""
        const parts = [`${rows().length} 个`, `${running()} 运行中`, `跨度 ${duration(span())}`]
        if (value.truncated) parts.push("已截断")
        return truncate(parts.join(" · "), content())
      }
      const detail = () => {
        const row = rows()[cursor()]
        if (!row) return ""
        const wall = Math.max(0, endOf(row) - row.startedAt)
        const parts = [
          row.agent || "agent",
          row.model || "—",
          `金额 ${amountLabel(row)} · 实付 ${money(row.cost)}`,
          `输入 ${tokens(inputTokens(row))} · 输出 ${tokens(row.output)} · 缓存 ${percent(cacheRate(row))}`,
          `运行 ${duration(durationOf(row))}`,
        ]
        if (wall - durationOf(row) > 1_000) parts.push(`跨 ${duration(wall)}`)
        parts.push(row.estimated ? "估算" : `${row.runs} 段`)
        parts.push(row.id)
        return truncate(parts.join(" · "), content())
      }
      const totalsLine = () => {
        const value = totals()
        return truncate(
          `合计 · 输入 ${tokens(value.input)} · 输出 ${tokens(value.output)} · 缓存 ${percent(value.cache)} · 金额 ${value.cost === undefined ? "—" : money(value.cost)}`,
          content(),
        )
      }
      const move = (delta: number) => {
        const length = rows().length
        if (length === 0) return
        setCursor((index) => Math.max(0, Math.min(length - 1, index + delta)))
      }
      const openRow = (row: TimelineRow) => {
        if (ctx.ui.tabs.enabled()) {
          ctx.ui.tabs.focus(row.id)
          return
        }
        ctx.ui.router.navigate({ type: "session", sessionID: row.id })
      }
      const openSelected = () => {
        const row = rows()[cursor()]
        if (row) openRow(row)
      }
      const schedule = () => {
        if (debounce) clearTimeout(debounce)
        debounce = setTimeout(() => {
          debounce = undefined
          last = 0
          void load(props.panel.sessionID)
        }, 250)
      }

      createEffect(() => {
        const sessionID = props.panel.sessionID
        generation++
        setView(undefined)
        setError(undefined)
        setCursor(0)
        last = 0
        void load(sessionID)
      })

      createEffect(() => {
        const length = rows().length
        if (length === 0) {
          if (cursor() !== 0) setCursor(0)
          return
        }
        if (cursor() >= length) setCursor(length - 1)
      })

      const timer = setInterval(() => {
        // Re-render once a second only while a duration can actually change.
        if (rows().some((row) => row.status === "running")) setNow(Date.now())
        if (!props.panel.sessionID) return
        if (Date.now() < last) return
        void load(props.panel.sessionID)
      }, 1_000)

      const stops = [
        ctx.data.on("session.created", schedule),
        ctx.data.on("session.execution.started", schedule),
        ctx.data.on("session.execution.succeeded", schedule),
        ctx.data.on("session.execution.failed", schedule),
        ctx.data.on("session.execution.interrupted", schedule),
        ctx.data.on("session.status", schedule),
        ctx.data.on("session.deleted", schedule),
        ctx.data.on("session.renamed", schedule),
      ]

      onCleanup(() => {
        alive = false
        clearInterval(timer)
        if (debounce) clearTimeout(debounce)
        for (const stop of stops) stop()
      })

      ctx.keymap.layer(() => ({
        commands: [
          { id: "subagent-timeline.tui.up", bind: "up", run: () => move(-1) },
          { id: "subagent-timeline.tui.down", bind: "down", run: () => move(1) },
          { id: "subagent-timeline.tui.enter", bind: "return", run: openSelected },
          {
            id: "subagent-timeline.tui.view",
            bind: "v",
            run: () => setMode((value) => (value === "compact" ? "detail" : "compact")),
          },
          { id: "subagent-timeline.tui.fullscreen", bind: "f", run: props.panel.toggleFullscreen },
          {
            id: "subagent-timeline.tui.refresh",
            bind: "r",
            run: () => {
              last = 0
              void load(props.panel.sessionID)
            },
          },
          { id: "subagent-timeline.tui.close", bind: "escape", run: props.panel.close },
          { id: "subagent-timeline.tui.close-q", bind: "q", run: props.panel.close },
        ],
      }))

      return (
        <box flexDirection="column" padding={1} gap={1}>
          <text fg={ctx.theme.text.base}>{`子代理时间线 · ${mode() === "compact" ? "简介" : "明细"}`}</text>

          <Show when={view()}>
            {(value) => (
              <text fg={ctx.theme.text.muted}>
                {truncate(`主会话 ${value().root.title || value().root.agent || value().root.id}`, content())}
              </text>
            )}
          </Show>
          <Show when={header()}>
            <text fg={ctx.theme.text.base}>{header()}</text>
          </Show>
          <Show when={mode() === "detail" && rows().length > 0}>
            <text fg={ctx.theme.text.muted}>{totalsLine()}</text>
          </Show>
          <Show when={error()}>
            <text fg={ctx.theme.text.feedback.error.base}>{`刷新失败：${error()}`}</text>
          </Show>

          <Show
            when={view()}
            fallback={<text fg={ctx.theme.text.muted}>{error() ? "" : "读取中…"}</text>}
          >
            <Show when={rows().length > 0} fallback={<text fg={ctx.theme.text.muted}>这一轮还没有子代理。</text>}>
              <Show
                when={mode() === "compact"}
                fallback={
                  <For each={visible()}>
                    {(item) => {
                      const selected = () => item.index === cursor()
                      const row = item.row
                      const width = Math.max(10, content() - 20)
                      const title = truncate(`${row.agent || "agent"} · ${row.title || "（无标题）"}`, width)
                      const stats = truncate(
                        `${shortModel(row.model) || "—"} · 输入 ${tokens(inputTokens(row))} · 输出 ${tokens(row.output)} · 缓存 ${percent(cacheRate(row))} · 金额 ${amountLabel(row)}`,
                        Math.max(10, content() - 2),
                      )
                      return (
                        <box flexDirection="column" onMouseUp={() => openRow(row)}>
                          <box flexDirection="row">
                            <box width={8}>
                              <text fg={selected() ? ctx.theme.text.action.primary.base : ctx.theme.text.muted}>
                                {(selected() ? "› " : "  ") + clock(row.startedAt).slice(0, 5)}
                              </text>
                            </box>
                            <box width={width}>
                              <text fg={selected() ? ctx.theme.text.action.primary.base : ctx.theme.text.base}>{title}</text>
                            </box>
                            <text fg={tone(row)}>
                              {` ${row.estimated ? "~" : ""}${duration(durationOf(row))} ${STATUS_ICON[row.status]}`}
                            </text>
                          </box>
                          <text fg={selected() ? ctx.theme.text.action.primary.base : ctx.theme.text.muted}>
                            {"  " + stats}
                          </text>
                        </box>
                      )
                    }}
                  </For>
                }
              >
                <For each={visible()}>
                  {(item) => {
                    const selected = () => item.index === cursor()
                    const row = item.row
                    return (
                      <box flexDirection="row" onMouseUp={() => openRow(row)}>
                        <box width={10}>
                          <text fg={selected() ? ctx.theme.text.action.primary.base : ctx.theme.text.muted}>
                            {(selected() ? "› " : "  ") + clock(row.startedAt)}
                          </text>
                        </box>
                        <box width={10}>
                          <text fg={tone(row)}>{truncate(row.agent || "agent", 9)}</text>
                        </box>
                        <box width={titleWidth()}>
                          <text fg={selected() ? ctx.theme.text.action.primary.base : ctx.theme.text.base}>
                            {truncate(label(row), titleWidth())}
                          </text>
                        </box>
                        <Show when={barWidth() > 0}>
                          <box width={barWidth()}>
                            <text fg={tone(row)}>{bar(row)}</text>
                          </box>
                        </Show>
                        <text fg={tone(row)}>
                          {` ${row.estimated ? "~" : ""}${duration(durationOf(row))} ${STATUS_ICON[row.status]}`}
                        </text>
                      </box>
                    )
                  }}
                </For>
              </Show>
            </Show>

            <text fg={ctx.theme.text.muted}>{truncate("↑↓ 选择 · Enter 打开 · v 视图 · f 全屏 · r 刷新 · Esc 关闭", content())}</text>
            <text fg={ctx.theme.text.muted}>金额按模型单价估算</text>
            <Show when={detail()}>
              <text fg={ctx.theme.text.muted}>{detail()}</text>
            </Show>
            <Show when={rows()[cursor()]}>
              {(row) => (
                <text fg={tone(row())}>
                  {STATUS_LABEL[row().status]} · {clock(row().startedAt)}
                  {row().endedAt ? ` → ${clock(row().endedAt)}` : " → 运行中"}
                </text>
              )}
            </Show>
          </Show>
        </box>
      )
    }

    ctx.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL}>
          <TimelinePanel panel={panel} />
        </Show>
      ),
    })
  },
})
