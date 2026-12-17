# oc-plugin-subagent-timeline

An OpenCode v2 plugin that shows every subagent of a session as a timeline: start order, runtime, current status, model, input/output tokens, input cache hit rate and estimated cost. It works in the Desktop side panel (Psychoscript GUI) and in the terminal UI.

当前版本 `v0.2.0`，桌面端面板已迁移到 Psychoscript（`plugin.toml` + `gui/init.js`）；旧的 `src/gui.tsx` 与 `gui-experimental.cjs` 仅保留作参考，不再加载。

一个 OpenCode v2 插件：把一次会话里的子代理按启动顺序列成时间线，显示运行时长、状态、模型、输入/输出 Token、输入缓存率和估算金额。桌面端侧栏和 TUI 都能用。

## Features / 功能

- **Summary / 简介** — a Gantt-style timeline of all subagents, sorted by start time. Running rows grow every second. Click a row to open the child session. The header shows the wall span (first start → last end) as `51h 45m`, so it is not confused with a minute count.
- **Details / 明细** — per-subagent model, input/output tokens, input cache rate and estimated amount, with totals. The Desktop view is a table; the TUI view is a two-line list.
- **Read-only** — it only reads sessions and execution events; it never changes a session or steals focus.
- **No command collision** — OpenCode already ships `session.timeline` and a `Subagents` view, so the slash command is the full plugin name, `/subagent-timeline`.

## Install / 安装

Requires OpenCode v2 (OpenCode Desktop 2.6.0+ for the Psychoscript GUI). The Psychoscript GUI loads directly from `plugin.toml` + `gui/init.js`, so no build step is needed for the Desktop panel.

```sh
git clone https://github.com/xiaohui-zhangxh/oc-plugin-subagent-timeline \
  ~/.config/opencode/plugins/subagent-timeline
cd ~/.config/opencode/plugins/subagent-timeline
npm install
```

Add it to `~/.config/opencode/opencode.json`:

```jsonc
{
  "plugins": ["./plugins/subagent-timeline"]
}
```

Reload the Desktop window (`Cmd+R`) after the first install. The first load asks for plugin trust ("启用"): the GUI declares `server-write` because its panel calls the plugin RPC through `Server.RpcAsync`.

For development, keep the repository in `~/Codes` and symlink it into the plugins directory:

```sh
git clone https://github.com/xiaohui-zhangxh/oc-plugin-subagent-timeline \
  ~/Codes/oc-plugin-subagent-timeline
ln -s ~/Codes/oc-plugin-subagent-timeline ~/.config/opencode/plugins/subagent-timeline
cd ~/Codes/oc-plugin-subagent-timeline && npm install
```

Edit `gui/init.js` or `plugin.toml`; the Desktop plugin host reloads the local GUI. `npm run build` is only for the legacy Electron bundle.

## Usage / 使用

- **Desktop**: type `/subagent-timeline` in the composer, pick “子代理时间线” in the command palette, or use the side panel’s `+` → 子代理。面板标题旁的“简介 / 明细”可切换甘特时间线与明细表；点击一行打开对应子代理会话。
- **TUI**: `/subagent-timeline` or `alt+t`.
- **In the panel**: `↑↓` select, `Enter` open the selected child session, `v` switch Summary/Details in the TUI (the Desktop uses the buttons next to the title), `f` fullscreen, `r` refresh, `Esc` close.

## How it updates / 更新方式

The UI uses RPC polling, not server push: every 2 seconds while any subagent is running, every 10 seconds otherwise. Running durations tick locally once a second. The TUI also listens to session events to refresh immediately.

## Performance / 性能

- The panel polls only while its pane is `visible`. Selecting another tab, hiding the side region, or closing the tab stops the timer and the RPC calls. The TUI panel unmounts and clears its timer and session listeners when it closes.
- While visible: one RPC every 2 seconds if a subagent is running, every 10 seconds otherwise. The one-second duration tick only runs while a running row exists; an idle panel does not re-render every second.
- The server records execution start/end spans (a few map writes per execution, no polling) so past runs stay accurate. Model prices are cached for 5 minutes.
- A failed RPC backs off 10 seconds instead of retrying on the one-second duration tick.

## Data / 数据口径

- Each Task call creates a child session with `parentID`; one row per child session.
- The server records `session.execution.started/succeeded/failed/interrupted` spans, so a subagent that is resumed later keeps its total run time. The header's `跨度` is first start → last end across the tree, not the sum of the rows; rows run in parallel and a subagent can be woken again later, so a row's total is not bounded by the start-to-start gap to the next row.
- Durations are human-readable with at most two adjacent units and no zero trailing unit: `51h 45m`, `1h 15m`, `6m 56s`, `51s`, `<1s` under a second. Seconds are omitted once the duration reaches an hour.
- Sessions that ended before the plugin loaded have no live spans. The server rebuilds their turns from the transcript (`session.context`): each turn runs from its first user/assistant message to the `idle` marker that closes it. These rows show `~` before the duration.
- A session move emits `location-switched` + `idle`, a zero-work execution that overwrites `time.busy/idle` with a few milliseconds. The transcript rebuild drops those markers, so moved sessions still show their real turns. The session table's last-execution window is used only when the transcript is unavailable.
- Input tokens = non-cached input + cache read + cache write (the whole prompt). Output tokens = `tokens.output`.
- Cache rate = `cache.read / (input + cache.read + cache.write)`. The totals row is weighted by tokens.
- Amount = model unit price × tokens: `input × input price + (output + reasoning) × output price + cache.read × cache read price + cache.write × cache write price`, per million tokens. Prices come from the model list; when a router model has no price, the same model ID from another provider is used as a fallback. The actual billed amount is `session.cost`, shown in the tooltip/detail. OpenCode Go subscriptions bill 0, so the table shows the equivalent API amount; models with a price (for example teamorouter) agree, and models with no price show `—`.

## Limits / 限制

- Direct subagents only by default (`maxDepth` 1; the current `experimental.subagent_depth: 1`). Deeper trees need `maxDepth` 2.
- The most recent 200 subagents are shown; older ones are marked truncated.
- Execution spans live in the server process. After a server restart the timeline rebuilds untraced sessions from the transcript, then falls back to the session table.
- Read-only; it never modifies sessions.
- TUI copy is Chinese; the Desktop panel has English and Chinese labels.

## Development / 开发

```sh
npm install
npm run build   # legacy bundle only (gui-experimental.cjs)
```

Source layout:

```
plugin.toml           Psychoscript GUI manifest (entry: gui/init.js)
gui/init.js           Desktop panel (summary Gantt + details table)
gui/view.js           Desktop GUI formatting helpers (port of view.ts)
locales/{en,zh}.json  Desktop GUI strings
index.ts              server: RPC, execution spans, model prices
rpc.ts                typed RPC contract
tui.tsx               terminal panel
view.ts               shared formatting, cache and amount helpers
src/gui.tsx           legacy Desktop panel source (not loaded)
vite.config.ts        legacy GUI bundle build
gui-experimental.cjs  legacy built GUI bundle (not loaded)
```

## License

MIT
