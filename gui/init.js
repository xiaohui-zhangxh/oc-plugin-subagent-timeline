// Desktop Psychoscript GUI for subagent-timeline: the Subagents side panel with a Gantt-style
// summary and a details table. The server part (index.ts) owns the timeline RPC, execution
// spans and prices; this half only polls, renders and opens the chosen child session.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const v = require("./view");

const PANEL = "timeline";
const POLL_FAST_MS = 2000;
const POLL_SLOW_MS = 10000;
const POLL_TICK_MS = 1000;

const FONT = Object.freeze({ size: 10, lineHeight: 14 });
const MUTED = Object.freeze({ ...FONT, color: "text-weaker", noWrap: true, tabular: true });
const TITLE = Object.freeze({ size: 13, weight: "semibold", lineHeight: 18, color: "text-base", noWrap: true });

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n");
  const Sessions = ctx.GetService("Sessions");
  const Servers = ctx.GetService("Servers");
  const Server = ctx.GetService("Server");
  const Tabs = ctx.GetService("Tabs");
  const Layout = ctx.GetService("Layout");
  const System = ctx.GetService("System");

  const changed = ctx.CreateSignal();
  const fire = () => changed.Fire();

  const states = new Map();
  let alive = true;
  let tickTimer = null;

  ctx.Disposing.Connect(() => {
    alive = false;
    if (tickTimer !== null) {
      try {
        task.cancel(tickTimer);
      } catch {
        // already settled
      }
      tickTimer = null;
    }
  });

  function determineServer(sessionId) {
    let session = Sessions.Get(sessionId);
    if (!session) {
      const found = Sessions.List({ server: "*" }).find((item) => item.id === sessionId);
      if (found) session = found;
    }
    return (session && session.serverId) || Servers.Current() || "local";
  }

  async function rpc(serverId, method, input) {
    const res = await Server.RpcAsync(
      "subagent-timeline",
      method,
      input || {},
      serverId ? { server: serverId } : undefined
    );
    if (!res || !res.ok) {
      const reason = res && res.error ? res.error : "请求失败";
      throw new Error(v.errorText(reason));
    }
    const body = res.json;
    if (body && typeof body === "object" && "output" in body) return body.output;
    return body;
  }

  function stateFor(sessionId) {
    let st = states.get(sessionId);
    if (!st) {
      st = {
        view: undefined,
        error: "",
        mode: "compact",
        now: System.Now(),
        fetchedAt: 0,
        nextAt: 0,
        busy: false,
        started: false,
        serverId: "local",
        placement: "side",
        active: true,
        generation: 0,
      };
      states.set(sessionId, st);
    }
    return st;
  }

  async function load(st, sessionId, serverId) {
    if (!alive || st.busy) return;
    st.busy = true;
    const generation = st.generation;
    try {
      const response = await rpc(serverId, "timeline", { sessionID: sessionId, maxDepth: 1, limit: 200 });
      if (!alive || generation !== st.generation) return;
      st.view = response;
      st.fetchedAt = System.Now();
      st.now = st.fetchedAt;
      st.error = "";
      const running = Boolean(
        response &&
          Array.isArray(response.sessions) &&
          response.sessions.some((row) => row.status === "running")
      );
      st.nextAt = st.fetchedAt + (running ? POLL_FAST_MS : POLL_SLOW_MS);
    } catch (cause) {
      if (alive && generation === st.generation) {
        st.error = v.errorText(cause);
        st.nextAt = System.Now() + POLL_SLOW_MS;
      }
    } finally {
      st.busy = false;
      if (alive && generation === st.generation) fire();
    }
  }

  function rowsOf(st) {
    return st.view && Array.isArray(st.view.sessions) ? st.view.sessions : [];
  }

  function hasRunning(st) {
    return rowsOf(st).some((row) => row.status === "running");
  }

  function origin(st) {
    const list = rowsOf(st);
    if (list.length === 0) return 0;
    let min = list[0].startedAt;
    for (const row of list) if (row.startedAt < min) min = row.startedAt;
    return min;
  }

  function serverNow(st) {
    if (!st.view) return System.Now();
    return st.view.generatedAt + Math.max(0, st.now - st.fetchedAt);
  }

  function endOf(st, row) {
    return row.status === "running" ? serverNow(st) : row.endedAt || row.startedAt;
  }

  function spanOf(st) {
    const list = rowsOf(st);
    if (list.length === 0) return 1;
    let max = 0;
    for (const row of list) {
      const end = endOf(st, row);
      if (end > max) max = end;
    }
    return Math.max(1, max - origin(st));
  }

  function durationOf(st, row) {
    const base = row.runMs > 0 ? row.runMs : Math.max(0, endOf(st, row) - row.startedAt);
    if (row.status !== "running") return base;
    const generated = st.view && st.view.generatedAt ? st.view.generatedAt : System.Now();
    return base + Math.max(0, serverNow(st) - generated);
  }

  function isVisible(st, sessionId) {
    if (st.placement === "mobile") return st.active === true;
    try {
      return Layout.PanelState(PANEL, sessionId) === "visible";
    } catch {
      return false;
    }
  }

  function tick() {
    tickTimer = null;
    if (!alive) return;
    let keep = false;
    let dirty = false;
    for (const [sessionId, st] of states) {
      if (!isVisible(st, sessionId)) continue;
      keep = true;
      const now = System.Now();
      if (hasRunning(st) && now !== st.now) {
        st.now = now;
        dirty = true;
      }
      if (!st.busy && now >= st.nextAt) {
        st.nextAt = now + POLL_TICK_MS;
        task.spawn(async () => {
          await load(st, sessionId, st.serverId);
        });
      }
    }
    if (dirty) fire();
    if (keep) scheduleTick();
  }

  function scheduleTick() {
    if (!alive || tickTimer !== null) return;
    tickTimer = task.delay(POLL_TICK_MS / 1000, () => {
      tickTimer = null;
      tick();
    });
  }

  function setMode(st, mode) {
    if (st.mode === mode) return;
    st.mode = mode;
    fire();
  }

  function openRow(serverId, row) {
    Tabs.Open({ server: serverId, sessionId: row.id, focus: true });
  }

  function totalOf(st) {
    const list = rowsOf(st);
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cost = 0;
    let priced = 0;
    for (const row of list) {
      input += v.inputTokens(row);
      output += row.output;
      cacheRead += row.cacheRead;
      const value = v.amount(row);
      if (value !== undefined) {
        cost += value;
        priced += 1;
      }
    }
    return { input, output, cache: input > 0 ? cacheRead / input : 0, cost: priced > 0 ? cost : undefined };
  }

  function tip(st, row) {
    const parts = [
      row.title || row.id,
      `${row.agent || "agent"} · ${row.model || "—"}`,
      `${v.clock(row.startedAt)} → ${row.status === "running" ? I18n.T("status.running") : row.endedAt ? v.clock(row.endedAt) : "—"}`,
      `${I18n.T("run")} ${v.duration(durationOf(st, row))}`,
    ];
    const wall = endOf(st, row) - row.startedAt;
    if (wall - durationOf(st, row) > 1000) parts.push(`${I18n.T("wall")} ${v.duration(wall)}`);
    if (row.spawnedAt < row.startedAt - 1000) parts.push(`${I18n.T("dispatched")} ${v.clock(row.spawnedAt)}`);
    parts.push(row.estimated ? I18n.T("estimated") : `${row.runs} ${I18n.T("segments")}`);
    parts.push(
      `${I18n.T("input")} ${v.tokens(v.inputTokens(row))} · ${I18n.T("output")} ${v.tokens(row.output)} · ${I18n.T("cache")} ${v.percent(v.cacheRate(row))}`
    );
    parts.push(`${I18n.T("cost")} ${v.amountLabel(row)} · ${I18n.T("paid")} ${v.money(row.cost)}`);
    parts.push(`${I18n.T("tokens")} ${v.tokens(row.tokens)}`);
    parts.push(row.id);
    return parts.join("\n");
  }

  function rowLine(key) {
    return ui.box({ key, w: "full", h: 0.5, shrink: false, fill: "border-weak" });
  }

  function ganttHeader(st) {
    const total = spanOf(st);
    return ui.row(
      { key: "gantt-head", w: "full", px: 12, pb: 4, gap: 8, align: "center" },
      [
        ui.box({ key: "c1", w: 76, shrink: false, h: 1 }),
        ui.box({ key: "c2", w: 200, minW: 120, shrink: true, h: 1 }),
        ui.row(
          { key: "axis", grow: 1, minW: 0, justify: "between", align: "center" },
          [
            ui.text("0:00", { key: "a0", ...MUTED }),
            ui.text(v.duration(total / 2), { key: "a1", ...MUTED }),
            ui.text(v.duration(total), { key: "a2", ...MUTED }),
          ]
        ),
        ui.box({ key: "c3", w: 78, shrink: false, h: 1 }),
      ]
    );
  }

  function ganttRows(st, serverId) {
    const list = rowsOf(st);
    const total = spanOf(st);
    const base = origin(st);
    const nodes = [];
    list.forEach((row, index) => {
      const color = v.STATUS_COLOR[row.status] || "text-weaker";
      const position = Math.max(0, Math.min(100, ((row.startedAt - base) / total) * 100));
      const rawWidth = Math.max(0.4, Math.min(100 - position, ((endOf(st, row) - row.startedAt) / total) * 100));
      const width = Math.max(0.8, Math.min(100 - position, rawWidth));
      const left = Math.max(0, Math.min(100 - width, position));
      const pending = row.status === "pending";
      const indent = Math.max(0, (row.depth - 1) * 10);
      nodes.push(
        ui.row(
          {
            key: `row-${row.id}`,
            w: "full",
            gap: 8,
            align: "center",
            py: 4,
            cursor: "pointer",
            hover: "surface-hover",
            hoverTransition: "instant",
            help: tip(st, row),
            onPress: () => openRow(serverId, row),
          },
          [
            ui.text(v.clock(row.startedAt), {
              key: "time",
              ...MUTED,
              w: 76,
              shrink: false,
            }),
            ui.row(
              {
                key: "name",
                w: 200,
                minW: 120,
                shrink: true,
                pl: indent,
                gap: 0,
                align: "center",
                clip: true,
              },
              [
                ui.text(row.agent || "agent", {
                  key: "agent",
                  size: 11,
                  lineHeight: 16,
                  color: "text-weaker",
                  noWrap: true,
                  shrink: false,
                }),
                ui.text(` · ${row.title || "（无标题）"}`, {
                  key: "title",
                  size: 11,
                  lineHeight: 16,
                  color: "text-base",
                  grow: 1,
                  minW: 0,
                  noWrap: true,
                  truncate: true,
                }),
              ]
            ),
            ui.row(
              {
                key: "bar",
                grow: 1,
                minW: 0,
                h: 14,
                radius: 3,
                fill: "surface-2",
                clip: true,
                align: "center",
                gap: 0,
              },
              [
                ui.box({ key: "left", w: `${left}%`, h: 1, shrink: false }),
                ui.box({
                  key: "fill",
                  w: `${width}%`,
                  h: pending ? 4 : 10,
                  radius: pending ? 2 : 3,
                  fill: color,
                  opacity: pending ? 0.45 : 0.9,
                  shrink: false,
                }),
              ]
            ),
            ui.box({ key: "time-end", w: 78, shrink: false, align: "end" }, [
              ui.text(`${row.estimated ? "~" : ""}${v.duration(durationOf(st, row))} ${v.STATUS_ICON[row.status] || ""}`, {
                key: "dur",
                ...MUTED,
                color,
                textAlign: "end",
                w: "full",
              }),
            ]),
          ]
        )
      );
      if (index < list.length - 1) nodes.push(rowLine(`line-${row.id}`));
    });
    return nodes;
  }

  function detailHeader() {
    return ui.row(
      { key: "detail-head", w: "full", px: 12, pb: 4, gap: 6, align: "center" },
      [
        ui.text(I18n.T("started"), { key: "started", ...MUTED, color: "text-faint", w: 52, shrink: false }),
        ui.text(I18n.T("subagent"), {
          key: "subagent",
          ...MUTED,
          color: "text-faint",
          grow: 1,
          minW: 96,
          shrink: true,
        }),
        ui.text(I18n.T("model"), { key: "model", ...MUTED, color: "text-faint", w: 110, shrink: false, truncate: true }),
        ui.text(I18n.T("duration"), {
          key: "duration",
          ...MUTED,
          color: "text-faint",
          w: 52,
          shrink: false,
          textAlign: "end",
        }),
        ui.text(I18n.T("input"), {
          key: "input",
          ...MUTED,
          color: "text-faint",
          w: 42,
          shrink: false,
          textAlign: "end",
        }),
        ui.text(I18n.T("output"), {
          key: "output",
          ...MUTED,
          color: "text-faint",
          w: 42,
          shrink: false,
          textAlign: "end",
        }),
        ui.text(I18n.T("cache"), {
          key: "cache",
          ...MUTED,
          color: "text-faint",
          w: 38,
          shrink: false,
          textAlign: "end",
        }),
        ui.text(I18n.T("cost"), {
          key: "cost",
          ...MUTED,
          color: "text-faint",
          w: 50,
          shrink: false,
          textAlign: "end",
        }),
      ]
    );
  }

  function numCell(key, text, width, color) {
    return ui.text(text, {
      key,
      size: 10,
      lineHeight: 14,
      color: color || "text-base",
      tabular: true,
      noWrap: true,
      w: width,
      shrink: false,
      textAlign: "end",
    });
  }

  function detailRows(st, serverId) {
    const list = rowsOf(st);
    const nodes = [];
    list.forEach((row, index) => {
      const color = v.STATUS_COLOR[row.status] || "text-weaker";
      const indent = Math.max(0, (row.depth - 1) * 10);
      nodes.push(
        ui.row(
          {
            key: `row-${row.id}`,
            w: "full",
            gap: 6,
            align: "center",
            py: 4,
            cursor: "pointer",
            hover: "surface-hover",
            hoverTransition: "instant",
            help: tip(st, row),
            onPress: () => openRow(serverId, row),
          },
          [
            ui.text(v.clock(row.startedAt).slice(0, 5), {
              key: "time",
              ...MUTED,
              color: "text-weak",
              w: 52,
              shrink: false,
            }),
            ui.row(
              {
                key: "name",
                grow: 1,
                minW: 96,
                shrink: true,
                pl: indent,
                gap: 0,
                align: "center",
                clip: true,
              },
              [
                ui.text(row.agent || "agent", {
                  key: "agent",
                  ...MUTED,
                  color: "text-weaker",
                  shrink: false,
                }),
                ui.text(` · ${row.title || "（无标题）"}`, {
                  key: "title",
                  size: 10,
                  lineHeight: 14,
                  color: "text-base",
                  grow: 1,
                  minW: 0,
                  noWrap: true,
                  truncate: true,
                }),
              ]
            ),
            ui.text(v.shortModel(row.model) || "—", {
              key: "model",
              ...MUTED,
              color: "text-weak",
              w: 110,
              shrink: false,
              truncate: true,
            }),
            numCell("dur", `${row.estimated ? "~" : ""}${v.duration(durationOf(st, row))} ${v.STATUS_ICON[row.status] || ""}`, 52, color),
            numCell("in", v.tokens(v.inputTokens(row)), 42),
            numCell("out", v.tokens(row.output), 42),
            numCell("cache", v.percent(v.cacheRate(row)), 38),
            numCell("cost", v.amountLabel(row), 50),
          ]
        )
      );
      if (index < list.length - 1) nodes.push(rowLine(`line-${row.id}`));
    });
    return nodes;
  }

  function buildPanel(st, props, serverId) {
    const rows = rowsOf(st);
    const children = [];

    const left = [
      ui.text(I18n.T("panel.title"), { key: "title", ...TITLE }),
      ui.row({ key: "mode", gap: 2, align: "center", p: 2, radius: 6, fill: "surface-1", shrink: false }, [
        ui.button({
          key: "compact",
          text: I18n.T("view.compact"),
          size: "small",
          variant: st.mode === "compact" ? "neutral" : "ghost",
          onPress: () => setMode(st, "compact"),
        }),
        ui.button({
          key: "detail",
          text: I18n.T("view.detail"),
          size: "small",
          variant: st.mode === "detail" ? "neutral" : "ghost",
          onPress: () => setMode(st, "detail"),
        }),
      ]),
    ];

    const headerRight =
      rows.length > 0
        ? `${rows.length} ${I18n.T("unit")} · ${rows.filter((row) => row.status === "running").length} ${I18n.T("running")} · ${I18n.T("wall")} ${v.duration(spanOf(st))}`
        : "";

    children.push(
      ui.col({ key: "header", w: "full", px: 12, pt: 10, pb: 6, gap: 4 }, [
        ui.row({ key: "title-row", w: "full", gap: 8, align: "center", justify: "between" }, [
          ui.row({ key: "head-left", gap: 8, align: "center", shrink: true, minW: 0 }, left),
          ui.text(headerRight, {
            key: "stats",
            size: 10,
            lineHeight: 14,
            color: "text-weaker",
            tabular: true,
            noWrap: true,
            truncate: true,
            shrink: true,
            minW: 0,
          }),
        ]),
      ])
    );

    if (st.view) {
      const root = st.view.root || {};
      children.push(
        ui.text(`${I18n.T("root")} · ${root.title || root.agent || root.id || ""}`, {
          key: "root",
          w: "full",
          px: 12,
          pb: 4,
          size: 11,
          lineHeight: 16,
          color: "text-weaker",
          noWrap: true,
          truncate: true,
        })
      );
      if (st.mode === "detail" && rows.length > 0) {
        const totals = totalOf(st);
        children.push(
          ui.text(
            `${I18n.T("total")} · ${I18n.T("input")} ${v.tokens(totals.input)} · ${I18n.T("output")} ${v.tokens(totals.output)} · ${I18n.T("cache")} ${v.percent(totals.cache)} · ${I18n.T("cost")} ${totals.cost === undefined ? "—" : v.money(totals.cost)}`,
            {
              key: "totals",
              w: "full",
              px: 12,
              pb: 4,
              size: 10,
              lineHeight: 14,
              color: "text-weak",
              tabular: true,
              noWrap: true,
              truncate: true,
            }
          )
        );
      }
    }

    if (st.error) {
      children.push(
        ui.box({ key: "error-wrap", w: "full", px: 12, pb: 6 }, [
          ui.row({ key: "error", w: "full", px: 8, py: 6, radius: 4, fill: "status-danger-bg" }, [
            ui.text(`刷新失败：${st.error}`, {
              key: "text",
              size: 11,
              lineHeight: 16,
              color: "status-danger",
              wrap: true,
              grow: 1,
              minW: 0,
            }),
          ]),
        ])
      );
    }

    if (!st.view) {
      children.push(
        ui.box({ key: "loading", w: "full", grow: 1, minH: 0, center: true }, [
          ui.text(st.error ? "" : I18n.T("loading"), { size: 11, lineHeight: 16, color: "text-weaker" }),
        ])
      );
    } else if (rows.length === 0) {
      children.push(
        ui.box({ key: "empty", w: "full", grow: 1, minH: 0, center: true }, [
          ui.text(I18n.T("empty"), { size: 11, lineHeight: 16, color: "text-weaker" }),
        ])
      );
    } else if (st.mode === "compact") {
      children.push(ganttHeader(st));
      children.push(
        ui.col(
          { key: "rows", w: "full", grow: 1, minH: 0, scrollY: true, px: 12, pb: 8, gap: 0 },
          ganttRows(st, serverId)
        )
      );
    } else {
      children.push(detailHeader());
      children.push(
        ui.col(
          { key: "rows", w: "full", grow: 1, minH: 0, scrollY: true, px: 12, pb: 8, gap: 0 },
          detailRows(st, serverId)
        )
      );
    }

    children.push(rowLine("footer-line"));
    children.push(
      ui.text(
        `${st.view && st.view.truncated ? I18n.T("truncated") : I18n.T("footer")} · ${I18n.T("amountNote")}`,
        {
          key: "footer",
          w: "full",
          px: 12,
          pt: 6,
          pb: 10,
          size: 10,
          lineHeight: 14,
          color: "text-weaker",
          wrap: true,
        }
      )
    );

    return ui.col({ key: "subagent-timeline-panel", w: "full", h: "full", gap: 0, minH: 0 }, children);
  }

  ctx.AddPanel({
    id: PANEL,
    title: I18n.T("panel.title"),
    description: I18n.T("description"),
    icon: "sessions-stack",
    order: 45,
    width: 560,
    mobile: {
      title: I18n.T("panel.title"),
      order: 45,
      kind: "menu",
      icon: "sessions-stack",
    },
    render(view, props) {
      const sessionId = props.sessionId;
      const serverId = determineServer(sessionId);
      const st = stateFor(sessionId);
      st.serverId = serverId;
      st.placement = props.placement;
      st.active = props.active !== false;
      const visible = isVisible(st, sessionId);
      if (visible) {
        if (!st.started) {
          st.started = true;
          st.nextAt = 0;
          task.spawn(async () => {
            await load(st, sessionId, serverId);
          });
        }
        scheduleTick();
      }

      const version = [
        changed.Version(),
        I18n.Locale().id,
        String(props.width),
        String(props.height),
        String(props.active),
        st.mode,
        st.error,
        st.view ? String(st.view.generatedAt) : "",
        String(st.now),
        String(st.fetchedAt),
        String(rowsOf(st).length),
      ].join("|");

      return view.Memo(`subagent-timeline-${sessionId}`, version, () => buildPanel(st, props, serverId));
    },
  });

  ctx.AddCommand({
    id: "open",
    title: I18n.T("title"),
    description: I18n.T("description"),
    group: I18n.T("group"),
    section: "session",
    requiresSession: true,
    slash: { name: "subagent-timeline" },
    run: () => {
      const session = Sessions.Routed();
      if (session) Layout.TogglePanel(PANEL, { sessionId: session.id });
    },
  });
});
