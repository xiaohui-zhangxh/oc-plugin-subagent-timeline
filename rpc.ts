import { Rpc } from "@opencode/plugin/rpc"

export type TimelineStatus = "pending" | "running" | "succeeded" | "failed" | "interrupted" | "idle"

export type TimelineRow = {
  id: string
  parentID: string
  depth: number
  agent: string
  title: string
  model: string
  status: TimelineStatus
  spawnedAt: number
  startedAt: number
  endedAt: number
  runMs: number
  runs: number
  estimated: boolean
  cost: number
  calcCost: number
  priced: boolean
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  tokens: number
}

export type TimelineView = {
  root: { id: string; title: string; agent: string }
  generatedAt: number
  truncated: boolean
  sessions: TimelineRow[]
}

export type TimelineInput = {
  sessionID: string
  maxDepth?: number
  limit?: number
}

const row = {
  type: "object",
  properties: {
    id: { type: "string" },
    parentID: { type: "string" },
    depth: { type: "number" },
    agent: { type: "string" },
    title: { type: "string" },
    model: { type: "string" },
    status: { type: "string" },
    spawnedAt: { type: "number" },
    startedAt: { type: "number" },
    endedAt: { type: "number" },
    runMs: { type: "number" },
    runs: { type: "number" },
    estimated: { type: "boolean" },
    cost: { type: "number" },
    calcCost: { type: "number" },
    priced: { type: "boolean" },
    input: { type: "number" },
    output: { type: "number" },
    cacheRead: { type: "number" },
    cacheWrite: { type: "number" },
    tokens: { type: "number" },
  },
  required: [
    "id",
    "parentID",
    "depth",
    "agent",
    "title",
    "model",
    "status",
    "spawnedAt",
    "startedAt",
    "endedAt",
    "runMs",
    "runs",
    "estimated",
    "cost",
    "calcCost",
    "priced",
    "input",
    "output",
    "cacheRead",
    "cacheWrite",
    "tokens",
  ],
  additionalProperties: false,
}

export const Timeline = Rpc.define({
  id: "subagent-timeline",
  methods: {
    timeline: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          maxDepth: { type: "number" },
          limit: { type: "number" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          root: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              agent: { type: "string" },
            },
            required: ["id", "title", "agent"],
            additionalProperties: false,
          },
          generatedAt: { type: "number" },
          truncated: { type: "boolean" },
          sessions: { type: "array", items: row },
        },
        required: ["root", "generatedAt", "truncated", "sessions"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
