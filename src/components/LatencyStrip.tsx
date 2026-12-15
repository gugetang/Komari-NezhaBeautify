import { useEffect, useState } from "react"

// 延迟/丢包条（与 NezhaLatency 一致）：每地区一行，名称在「延迟」同行前面，
// 延迟/丢包左右等分，标签 10px 灰、数值加粗右对齐，线条 3px 渐变。
// 数据：Komari 公开 API public:getPublicPingTasks / public:getPingMetricStats /
// public:queryMetrics ping.latency_ms（24h 分桶）。

interface PingStat {
  task_id: number | string
  name: string
  latest?: number | null
  loss?: number | null
}

interface NodeLatency {
  stats: PingStat[]
  series: Record<string, (number | null)[]>
}

const cache = new Map<string, { ts: number; data: NodeLatency }>()
const inflight = new Map<string, Promise<NodeLatency>>()
let refreshMs = 30000

async function rpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  const r = await fetch("/api/rpc2", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || {} }),
  })
  const d = await r.json()
  return d.result as T
}

async function loadTasks() {
  try {
    const tasks = await rpc<{ interval?: number }[]>("public:getPublicPingTasks")
    const iv = (tasks || []).map((t) => t.interval).filter((v): v is number => !!v)
    if (iv.length) refreshMs = Math.max(5000, Math.min(...iv) * 1000)
  } catch {
    /* keep default */
  }
}
let tasksLoaded = false

function loadNode(uuid: string): Promise<NodeLatency> {
  const hit = cache.get(uuid)
  if (hit && Date.now() - hit.ts < refreshMs) return Promise.resolve(hit.data)
  const pending = inflight.get(uuid)
  if (pending) return pending
  if (!tasksLoaded) {
    tasksLoaded = true
    void loadTasks()
  }
  const p = Promise.all([
    rpc<{ stats?: PingStat[] }>("public:getPingMetricStats", { entity_id: uuid, hours: 24, max_points: 240 }).catch(() => ({ stats: [] })),
    rpc<{ series?: { tags?: Record<string, string>; points?: { value: number | null }[] }[] }>("public:queryMetrics", {
      metric_keys: ["ping.latency_ms"],
      entity_id: uuid,
      hours: 24,
      max_points: 60,
      aggregation: "avg",
      fill_empty: true,
    }).catch(() => ({ series: [] })),
  ]).then(([statsRes, seriesRes]) => {
    const series: Record<string, (number | null)[]> = {}
    for (const s of seriesRes.series || []) {
      series[String(s.tags?.task_id ?? "")] = (s.points || []).map((pt) => pt.value)
    }
    const data: NodeLatency = { stats: statsRes.stats || [], series }
    cache.set(uuid, { ts: Date.now(), data })
    inflight.delete(uuid)
    return data
  })
  inflight.set(uuid, p)
  return p
}

function latencyColor(ms: number | null): string {
  if (ms == null || ms < 0) return "#d4d4d4"
  if (ms < 100) return "#22c55e"
  if (ms < 200) return "#84cc16"
  if (ms < 300) return "#eab308"
  if (ms < 500) return "#f59e0b"
  return "#ef4444"
}

function lossColor(p: number | null): string {
  if (p == null) return "#d4d4d4"
  if (p <= 0) return "#22c55e"
  if (p < 5) return "#84cc16"
  if (p < 20) return "#eab308"
  return "#ef4444"
}

function gradient(points: (number | null)[], colorFn: (v: number | null) => string): string {
  if (!points.length) return "#d4d4d4"
  const parts = points.map((v, i) => {
    const c = colorFn(v)
    return `${c} ${((i / points.length) * 100).toFixed(1)}%, ${c} ${(((i + 1) / points.length) * 100).toFixed(1)}%`
  })
  return `linear-gradient(90deg,${parts.join(",")})`
}

function Bars({ points, colorFn }: { points: (number | null)[]; colorFn: (v: number | null) => string }) {
  const n = typeof window !== "undefined" && window.innerWidth < 768 ? 12 : 24
  const segs: (number | null)[] = []
  for (let i = 0; i < n; i++) {
    const slice = points.slice(Math.floor((i * points.length) / n), Math.floor(((i + 1) * points.length) / n))
    const vals = slice.filter((v): v is number => v != null)
    segs.push(vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null)
  }
  return (
    <div className="flex h-[12px] items-end gap-[2px]">
      {segs.map((v, i) => (
        <div key={i} className="min-w-0 flex-1 rounded-[1px]" style={{ height: v == null ? "3px" : `${Math.max(25, Math.min(100, v))}%`, background: colorFn(v) }} />
      ))}
    </div>
  )
}

export default function LatencyStrip({ uuid, online }: { uuid?: string; online: boolean }) {
  const [data, setData] = useState<NodeLatency | null>(null)

  useEffect(() => {
    if (!uuid) return
    let alive = true
    const load = () =>
      loadNode(uuid)
        .then((d) => alive && setData(d))
        .catch(() => {})
    load()
    const timer = setInterval(load, refreshMs)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [uuid])

  if (!uuid || !data?.stats.length) return null
  const stats = [...data.stats].sort((a, b) => String(a.name).localeCompare(String(b.name)))

  return (
    <div className="w-full">
      {stats.map((s) => {
        const pts = data.series[String(s.task_id)] || []
        const lat = online ? s.latest : null
        return (
          <div key={String(s.task_id)} className="flex w-full flex-wrap items-center gap-x-[10px] gap-y-[3px] py-1">
            <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
              <div className="flex h-[14px] justify-between gap-[6px] whitespace-nowrap text-[10px] leading-[14px] text-muted-foreground">
                <span>
                  <span className="mr-[6px] font-semibold text-foreground">{s.name}</span>延迟
                </span>
                <b className="text-foreground [font-variant-numeric:tabular-nums]">{lat == null ? "--" : `${Math.round(lat)} ms`}</b>
              </div>
              {(window as unknown as Record<string, unknown>).LatencyBarStyle === "bars" ? (
                <Bars points={pts} colorFn={latencyColor} />
              ) : (
                <div className="h-[3px] rounded-full" style={{ background: gradient(pts, latencyColor) }} />
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
              <div className="flex h-[14px] justify-between gap-[6px] whitespace-nowrap text-[10px] leading-[14px] text-muted-foreground">
                <span>丢包率</span>
                <b className="text-foreground [font-variant-numeric:tabular-nums]">{s.loss == null ? "--" : `${s.loss.toFixed(1)}%`}</b>
              </div>
              {(window as unknown as Record<string, unknown>).LatencyBarStyle === "bars" ? (
                <Bars points={pts.map((v) => (v == null ? 100 : 0))} colorFn={lossColor} />
              ) : (
                <div
                  className="h-[3px] rounded-full"
                  style={{ background: gradient(pts.map((v) => (v == null ? 100 : 0)), lossColor) }}
                />
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
