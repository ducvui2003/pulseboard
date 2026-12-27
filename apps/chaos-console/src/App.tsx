import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  dropAllWsClients,
  fetchChaosStatus,
  fetchDepthSnapshot,
  getDefaultSimulatorUrl,
  normalizeBaseUrl,
  submitOrder,
  toWsUrl,
  updateChaosConfig,
} from "./api";
import type {
  ChaosPatch,
  ChaosStatus,
  CreateOrderResponse,
  DepthDeltaPayload,
  DepthSnapshot,
  LogEntry,
  OrderRecord,
  TickerPayload,
} from "./types";

const RATE_PRESETS = [1, 10, 50, 200, 500, 1000] as const;
const MAX_LOGS = 80;

function nowTime(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0");
}

function makeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `key-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

type WsConnState = "closed" | "connecting" | "open" | "error";
type SseConnState = "closed" | "connecting" | "open" | "error";

interface WsSnapshotView {
  ticker: TickerPayload | null;
  lastSeq: number | null;
  framesPerSec: number;
  totalFrames: number;
  seqGaps: number;
  badPayloads: number;
  disconnects: number;
  lastRttMs: number | null;
  pongPendingMs: number | null;
  logs: LogEntry[];
}

export function App() {
  // --- Simulator URL & Chaos state ---
  const [baseUrlInput, setBaseUrlInput] = useState<string>(getDefaultSimulatorUrl);
  const [baseUrl, setBaseUrl] = useState<string>(getDefaultSimulatorUrl);

  const [chaosStatus, setChaosStatus] = useState<ChaosStatus | null>(null);
  const [chaosStateMode, setChaosStateMode] = useState<
    "loading" | "online" | "disabled" | "offline"
  >("loading");
  const [chaosFeedback, setChaosFeedback] = useState<{
    kind: "ok" | "warn" | "err" | "info";
    text: string;
  } | null>(null);
  const [autoPoll, setAutoPoll] = useState<boolean>(true);
  const [rateInput, setRateInput] = useState<number>(10);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // --- WebSocket Monitor state ---
  const [wsState, setWsState] = useState<WsConnState>("closed");
  const [wsPaused, setWsPaused] = useState<boolean>(false);
  const [wsView, setWsView] = useState<WsSnapshotView>({
    ticker: null,
    lastSeq: null,
    framesPerSec: 0,
    totalFrames: 0,
    seqGaps: 0,
    badPayloads: 0,
    disconnects: 0,
    lastRttMs: null,
    pongPendingMs: null,
    logs: [],
  });

  const wsRef = useRef<WebSocket | null>(null);
  const wsPausedRef = useRef<boolean>(false);
  wsPausedRef.current = wsPaused;

  const logSeqRef = useRef<number>(1);
  const wsStatsRef = useRef({
    ticker: null as TickerPayload | null,
    lastSeq: null as number | null,
    framesThisWindow: 0,
    windowStart: performance.now(),
    framesPerSec: 0,
    totalFrames: 0,
    seqGaps: 0,
    badPayloads: 0,
    disconnects: 0,
    pendingPingTs: null as number | null,
    lastRttMs: null as number | null,
    logs: [] as LogEntry[],
    dirty: false,
  });

  // --- REST Depth Snapshot state ---
  const [depthSymbol, setDepthSymbol] = useState<string>("BTCUSDT");
  const [depthData, setDepthData] = useState<DepthSnapshot | null>(null);
  const [depthError, setDepthError] = useState<string | null>(null);
  const [depthLoading, setDepthLoading] = useState<boolean>(false);

  // --- Orders + SSE state ---
  const [orderSymbol, setOrderSymbol] = useState<string>("BTCUSDT");
  const [orderSide, setOrderSide] = useState<"BUY" | "SELL">("BUY");
  const [orderPrice, setOrderPrice] = useState<string>("64250.00");
  const [orderQty, setOrderQty] = useState<string>("0.25");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeUuid());
  const [lastOrderRes, setLastOrderRes] = useState<CreateOrderResponse | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [orderSubmitting, setOrderSubmitting] = useState<boolean>(false);

  const [sseState, setSseState] = useState<SseConnState>("closed");
  const [ordersMap, setOrdersMap] = useState<Record<string, OrderRecord>>({});
  const [sseLogs, setSseLogs] = useState<LogEntry[]>([]);
  const sseRef = useRef<EventSource | null>(null);

  const pushWsLog = useCallback((kind: LogEntry["kind"], summary: string) => {
    const s = wsStatsRef.current;
    if (wsPausedRef.current && (kind === "ticker" || kind === "depth")) {
      return;
    }
    const entry: LogEntry = {
      id: logSeqRef.current++,
      time: nowTime(),
      kind,
      summary,
    };
    s.logs = [entry, ...s.logs].slice(0, MAX_LOGS);
    s.dirty = true;
  }, []);

  const pushSseLog = useCallback((kind: LogEntry["kind"], summary: string) => {
    const entry: LogEntry = {
      id: logSeqRef.current++,
      time: nowTime(),
      kind,
      summary,
    };
    setSseLogs((prev) => [entry, ...prev].slice(0, MAX_LOGS));
  }, []);

  // --- Poll Chaos Status ---
  const refreshChaosStatus = useCallback(
    async (silent = false) => {
      try {
        const data = await fetchChaosStatus(baseUrl);
        setChaosStatus(data);
        setChaosStateMode("online");
        if (!silent) {
          setRateInput(data.msg_per_sec);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          setChaosStatus(null);
          setChaosStateMode("disabled");
        } else {
          setChaosStatus(null);
          setChaosStateMode("offline");
        }
      }
    },
    [baseUrl]
  );

  useEffect(() => {
    void refreshChaosStatus(false);
  }, [refreshChaosStatus]);

  useEffect(() => {
    if (!autoPoll) return;
    const id = window.setInterval(() => {
      void refreshChaosStatus(true);
    }, 2000);
    return () => window.clearInterval(id);
  }, [autoPoll, refreshChaosStatus]);

  // --- Flush high-frequency WS stats to React state at 10 Hz ---
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = wsStatsRef.current;
      const now = performance.now();
      const elapsed = now - s.windowStart;
      if (elapsed >= 1000) {
        s.framesPerSec = Math.round((s.framesThisWindow * 1000) / elapsed);
        s.framesThisWindow = 0;
        s.windowStart = now;
        s.dirty = true;
      }
      const pongPendingMs =
        s.pendingPingTs !== null ? Math.round(Date.now() - s.pendingPingTs) : null;
      if (pongPendingMs !== null) {
        s.dirty = true;
      }
      if (!s.dirty) return;
      s.dirty = false;
      setWsView({
        ticker: s.ticker,
        lastSeq: s.lastSeq,
        framesPerSec: s.framesPerSec,
        totalFrames: s.totalFrames,
        seqGaps: s.seqGaps,
        badPayloads: s.badPayloads,
        disconnects: s.disconnects,
        lastRttMs: s.lastRttMs,
        pongPendingMs,
        logs: s.logs,
      });
    }, 100);
    return () => window.clearInterval(id);
  }, []);

  // --- Cleanup WS & SSE on unmount ---
  useEffect(() => {
    return () => {
      wsRef.current?.close();
      sseRef.current?.close();
    };
  }, []);

  // --- Chaos actions ---
  const applyChaos = async (patch: ChaosPatch, label: string) => {
    setBusyAction(label);
    setChaosFeedback(null);
    try {
      const res = await updateChaosConfig(baseUrl, patch);
      setChaosStatus((prev) => ({
        connected_ws_clients: prev?.connected_ws_clients ?? 0,
        ...res,
      }));
      setRateInput(res.msg_per_sec);
      setChaosFeedback({ kind: "ok", text: `${label} applied` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update chaos";
      setChaosFeedback({ kind: "err", text: msg });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDropWs = async () => {
    setBusyAction("drop-ws");
    setChaosFeedback(null);
    try {
      const res = await dropAllWsClients(baseUrl);
      setChaosFeedback({
        kind: "warn",
        text: `Dropped ${res.dropped} active WebSocket client(s)`,
      });
      void refreshChaosStatus(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to drop WS clients";
      setChaosFeedback({ kind: "err", text: msg });
    } finally {
      setBusyAction(null);
    }
  };

  // --- WebSocket connect / disconnect / ping ---
  const disconnectWs = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close(1000, "Manual disconnect");
      wsRef.current = null;
    }
  }, []);

  const connectWs = useCallback(() => {
    disconnectWs();
    const url = toWsUrl(baseUrl, "/ws/market");
    setWsState("connecting");
    pushWsLog("info", `Connecting to ${url} ...`);

    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsState("open");
      pushWsLog("info", "WebSocket connected");
      void refreshChaosStatus(true);
    };

    ws.onmessage = (event) => {
      const s = wsStatsRef.current;
      s.framesThisWindow += 1;
      s.totalFrames += 1;
      s.dirty = true;

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        s.badPayloads += 1;
        pushWsLog("error", `Malformed JSON payload: ${String(event.data)}`);
        return;
      }

      const type = parsed.type;
      if (type === "pong") {
        const sentTs = typeof parsed.ts === "number" ? parsed.ts : s.pendingPingTs;
        const rtt = sentTs ? Math.max(0, Date.now() - sentTs) : 0;
        s.lastRttMs = rtt;
        s.pendingPingTs = null;
        pushWsLog("pong", `Pong received (RTT ${rtt} ms)`);
        return;
      }

      if (type === "ticker" && parsed.data && typeof parsed.data === "object") {
        const t = parsed.data as TickerPayload;
        s.ticker = t;
        // Sample logs under heavy throughput to keep log readable
        if (s.framesPerSec <= 25 || s.totalFrames % 20 === 0) {
          pushWsLog("ticker", `${t.symbol} px=${t.price} vol=${t.volume}`);
        }
        return;
      }

      if (type === "depth_delta" && parsed.data && typeof parsed.data === "object") {
        const d = parsed.data as DepthDeltaPayload;
        if (s.lastSeq !== null && d.firstUpdateId !== s.lastSeq + 1) {
          s.seqGaps += 1;
          pushWsLog(
            "warn",
            `SEQ GAP detected! expected ${s.lastSeq + 1}, got ${d.firstUpdateId}`
          );
        } else if (s.framesPerSec <= 25 || s.totalFrames % 20 === 0) {
          pushWsLog(
            "depth",
            `seq=${d.lastUpdateId} bid=${d.bids?.[0]?.[0] ?? "-"} ask=${d.asks?.[0]?.[0] ?? "-"}`
          );
        }
        s.lastSeq = d.lastUpdateId;
      }
    };

    ws.onerror = () => {
      setWsState("error");
      pushWsLog("error", "WebSocket transport error");
    };

    ws.onclose = (ev) => {
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      setWsState("closed");
      const s = wsStatsRef.current;
      s.pendingPingTs = null;
      if (ev.code !== 1000) {
        s.disconnects += 1;
        pushWsLog(
          "warn",
          `Disconnected abnormally (code=${ev.code}${ev.reason ? `, reason="${ev.reason}"` : ""})`
        );
      } else {
        pushWsLog("info", "WebSocket closed cleanly");
      }
      s.dirty = true;
      void refreshChaosStatus(true);
    };
  }, [baseUrl, disconnectWs, pushWsLog, refreshChaosStatus]);

  const sendPing = () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const ts = Date.now();
    wsStatsRef.current.pendingPingTs = ts;
    wsStatsRef.current.dirty = true;
    wsRef.current.send(JSON.stringify({ type: "ping", ts }));
    pushWsLog("info", `Ping sent (ts=${ts})`);
  };

  const resetWsStats = () => {
    const s = wsStatsRef.current;
    s.seqGaps = 0;
    s.badPayloads = 0;
    s.disconnects = 0;
    s.totalFrames = 0;
    s.lastRttMs = null;
    s.logs = [];
    s.dirty = true;
  };

  // --- REST Depth Snapshot ---
  const handleFetchDepth = async () => {
    setDepthLoading(true);
    setDepthError(null);
    try {
      const snap = await fetchDepthSnapshot(baseUrl, depthSymbol);
      setDepthData(snap);
    } catch (err) {
      setDepthError(err instanceof Error ? err.message : "Failed to fetch depth");
    } finally {
      setDepthLoading(false);
    }
  };

  // --- Orders + SSE ---
  const disconnectSse = useCallback(() => {
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }
    setSseState("closed");
  }, []);

  const connectSse = useCallback(() => {
    disconnectSse();
    const url = `${normalizeBaseUrl(baseUrl)}/events/orders`;
    setSseState("connecting");
    pushSseLog("info", `Subscribing to ${url} ...`);

    const es = new EventSource(url);
    sseRef.current = es;

    es.onopen = () => {
      setSseState("open");
      pushSseLog("info", "SSE connected");
    };

    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as { type?: string; data?: OrderRecord };
        if (msg.type === "order_update" && msg.data?.id) {
          const ord = msg.data;
          setOrdersMap((prev) => ({ ...prev, [ord.id]: ord }));
          pushSseLog(
            "pong",
            `[${ord.status}] ${ord.side} ${ord.qty} ${ord.symbol} @ ${ord.price} (${ord.id.slice(0, 8)})`
          );
        } else {
          pushSseLog("info", event.data);
        }
      } catch {
        pushSseLog("warn", `Unparsed SSE message: ${event.data}`);
      }
    };

    es.onerror = () => {
      setSseState("error");
      pushSseLog("error", "SSE connection error (retrying or closed)");
    };
  }, [baseUrl, disconnectSse, pushSseLog]);

  const handleSubmitOrder = async (e: FormEvent) => {
    e.preventDefault();
    setOrderSubmitting(true);
    setOrderError(null);
    try {
      const res = await submitOrder(
        baseUrl,
        {
          symbol: orderSymbol.trim() || "BTCUSDT",
          side: orderSide,
          price: orderPrice.trim(),
          qty: orderQty.trim(),
        },
        idempotencyKey
      );
      setLastOrderRes(res);
      setOrdersMap((prev) => ({ ...prev, [res.order.id]: res.order }));
    } catch (err) {
      setOrderError(err instanceof Error ? err.message : "Order failed");
    } finally {
      setOrderSubmitting(false);
    }
  };

  const applyBaseUrl = (e: FormEvent) => {
    e.preventDefault();
    const next = normalizeBaseUrl(baseUrlInput);
    if (!next) return;
    disconnectWs();
    disconnectSse();
    setBaseUrl(next);
    setBaseUrlInput(next);
  };

  const sortedOrders = Object.values(ordersMap).sort(
    (a, b) => b.createdAt - a.createdAt
  );

  const spread =
    depthData && depthData.asks[0] && depthData.bids[0]
      ? (Number(depthData.asks[0][0]) - Number(depthData.bids[0][0])).toFixed(2)
      : null;

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          <div>
            <h1>Pulseboard Chaos Console</h1>
            <span>Standalone simulator control & telemetry workbench</span>
          </div>
        </div>

        <form className="topbar-controls" onSubmit={applyBaseUrl}>
          <input
            className="url-input"
            value={baseUrlInput}
            onChange={(e) => setBaseUrlInput(e.target.value)}
            placeholder="http://localhost:8000"
            aria-label="Simulator Base URL"
          />
          <button type="submit" className="btn">
            Set Target
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void refreshChaosStatus(false)}
          >
            Refresh
          </button>
          {chaosStateMode === "online" && (
            <span className="badge ok">
              Chaos API Online · {chaosStatus?.connected_ws_clients ?? 0} WS
            </span>
          )}
          {chaosStateMode === "disabled" && (
            <span className="badge warn">Chaos API Disabled (404)</span>
          )}
          {chaosStateMode === "offline" && (
            <span className="badge err">Simulator Unreachable</span>
          )}
          {chaosStateMode === "loading" && (
            <span className="badge">Connecting...</span>
          )}
        </form>
      </header>

      {chaosStateMode === "disabled" && (
        <div className="notice warn">
          Simulator is reachable, but <code>/chaos/*</code> returned 404. Set{" "}
          <code>SIMULATOR_ENABLE_CHAOS=true</code> in <code>.env</code> and restart the
          simulator container to enable chaos injection.
        </div>
      )}

      {chaosStateMode === "offline" && (
        <div className="notice err">
          Cannot reach simulator at <code>{baseUrl}</code>. Verify the service is running
          and <code>SIMULATOR_CORS_ORIGINS</code> allows this origin (
          <code>{window.location.origin}</code>).
        </div>
      )}

      {/* Row 1: Chaos Controls + WebSocket Monitor */}
      <div className="grid-2">
        {/* Panel 1: Chaos Control */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Chaos Injection</h2>
            <div className="panel-actions">
              <label className="muted row" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={autoPoll}
                  onChange={(e) => setAutoPoll(e.target.checked)}
                />
                Auto-poll (2s)
              </label>
            </div>
          </div>

          <div className="metrics">
            <div className="metric">
              <span className="metric-label">Rate (msg/s)</span>
              <span className="metric-value accent">
                {chaosStatus ? chaosStatus.msg_per_sec : "--"}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">WS Clients</span>
              <span className="metric-value">
                {chaosStatus ? chaosStatus.connected_ws_clients : "--"}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Freeze Pong</span>
              <span
                className={`metric-value ${
                  chaosStatus?.freeze_pong ? "amber" : "green"
                }`}
              >
                {chaosStatus ? (chaosStatus.freeze_pong ? "ON" : "OFF") : "--"}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Pending Faults</span>
              <span className="metric-value">
                {chaosStatus
                  ? [
                      chaosStatus.skip_next_seq ? "SKIP_SEQ" : null,
                      chaosStatus.send_bad_payload_once ? "BAD_JSON" : null,
                    ]
                      .filter(Boolean)
                      .join(", ") || "None"
                  : "--"}
              </span>
            </div>
          </div>

          {/* Rate control */}
          <div className="field">
            <label>Throughput (`msg_per_sec`: 1 – 1000)</label>
            <div className="slider-row">
              <input
                type="range"
                min={1}
                max={1000}
                value={rateInput}
                onChange={(e) => setRateInput(Number(e.target.value))}
                disabled={chaosStateMode !== "online"}
              />
              <input
                type="number"
                className="num-input"
                min={1}
                max={1000}
                value={rateInput}
                onChange={(e) =>
                  setRateInput(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))
                }
                disabled={chaosStateMode !== "online"}
              />
              <button
                type="button"
                className="btn primary"
                disabled={chaosStateMode !== "online" || busyAction !== null}
                onClick={() =>
                  void applyChaos({ msg_per_sec: rateInput }, `Rate ${rateInput} msg/s`)
                }
              >
                Apply
              </button>
            </div>
            <div className="row" style={{ marginTop: 4 }}>
              {RATE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`btn sm ${
                    chaosStatus?.msg_per_sec === preset ? "active" : ""
                  }`}
                  disabled={chaosStateMode !== "online" || busyAction !== null}
                  onClick={() => {
                    setRateInput(preset);
                    void applyChaos({ msg_per_sec: preset }, `Rate ${preset} msg/s`);
                  }}
                >
                  {preset}/s
                </button>
              ))}
            </div>
          </div>

          {/* Freeze Pong toggle */}
          <div className="toggle-box">
            <div className="toggle-label">
              <strong>Freeze Pong Response</strong>
              <small>Ignore client ping frames to test heartbeat timeout detection</small>
            </div>
            <button
              type="button"
              className={`btn ${chaosStatus?.freeze_pong ? "warn" : ""}`}
              disabled={chaosStateMode !== "online" || busyAction !== null}
              onClick={() =>
                void applyChaos(
                  { freeze_pong: !(chaosStatus?.freeze_pong ?? false) },
                  `Freeze Pong ${chaosStatus?.freeze_pong ? "OFF" : "ON"}`
                )
              }
            >
              {chaosStatus?.freeze_pong ? "Unfreeze Pong" : "Freeze Pong"}
            </button>
          </div>

          {/* One-shot fault triggers */}
          <div className="row">
            <button
              type="button"
              className="btn warn"
              disabled={chaosStateMode !== "online" || busyAction !== null}
              onClick={() =>
                void applyChaos({ skip_next_seq: true }, "Skip Next Seq (+5)")
              }
            >
              Skip Next Seq (+5)
            </button>
            <button
              type="button"
              className="btn warn"
              disabled={chaosStateMode !== "online" || busyAction !== null}
              onClick={() =>
                void applyChaos(
                  { send_bad_payload_once: true },
                  "Inject Broken JSON"
                )
              }
            >
              Inject Broken JSON
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={chaosStateMode !== "online" || busyAction !== null}
              onClick={() => void handleDropWs()}
            >
              Drop All WS Clients
            </button>
          </div>

          {chaosFeedback && (
            <div className={`notice ${chaosFeedback.kind}`}>{chaosFeedback.text}</div>
          )}
        </section>

        {/* Panel 2: WebSocket Market Feed */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">WebSocket Feed (`/ws/market`)</h2>
            <div className="panel-actions">
              <span
                className={`badge ${
                  wsState === "open"
                    ? "ok"
                    : wsState === "connecting"
                      ? "info"
                      : wsState === "error"
                        ? "err"
                        : ""
                }`}
              >
                {wsState.toUpperCase()}
              </span>
              {wsState === "open" || wsState === "connecting" ? (
                <button type="button" className="btn danger sm" onClick={disconnectWs}>
                  Disconnect
                </button>
              ) : (
                <button type="button" className="btn primary sm" onClick={connectWs}>
                  Connect WS
                </button>
              )}
              <button
                type="button"
                className="btn sm"
                disabled={wsState !== "open"}
                onClick={sendPing}
              >
                Send Ping
              </button>
            </div>
          </div>

          <div className="metrics">
            <div className="metric">
              <span className="metric-label">
                {wsView.ticker?.symbol || "Ticker"} Price
              </span>
              <span className="metric-value accent">
                {wsView.ticker ? wsView.ticker.price : "--"}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Last Seq</span>
              <span className="metric-value">
                {wsView.lastSeq !== null ? wsView.lastSeq : "--"}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Rx Frames/s</span>
              <span className="metric-value">{wsView.framesPerSec}</span>
            </div>
            <div className="metric">
              <span className="metric-label">Ping RTT</span>
              <span
                className={`metric-value ${
                  wsView.pongPendingMs !== null && wsView.pongPendingMs > 1500
                    ? "red"
                    : "green"
                }`}
              >
                {wsView.pongPendingMs !== null
                  ? `wait ${wsView.pongPendingMs}ms`
                  : wsView.lastRttMs !== null
                    ? `${wsView.lastRttMs} ms`
                    : "--"}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Seq Gaps</span>
              <span className={`metric-value ${wsView.seqGaps > 0 ? "red" : ""}`}>
                {wsView.seqGaps}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Bad JSON</span>
              <span className={`metric-value ${wsView.badPayloads > 0 ? "amber" : ""}`}>
                {wsView.badPayloads}
              </span>
            </div>
          </div>

          <div className="row space-between">
            <span className="muted">
              Total frames: <strong className="mono">{wsView.totalFrames}</strong> ·
              Abnormal drops: <strong className="mono">{wsView.disconnects}</strong>
            </span>
            <div className="row">
              <button
                type="button"
                className={`btn sm ${wsPaused ? "warn" : ""}`}
                onClick={() => setWsPaused((p) => !p)}
              >
                {wsPaused ? "Resume Log" : "Pause Log"}
              </button>
              <button type="button" className="btn sm" onClick={resetWsStats}>
                Clear
              </button>
            </div>
          </div>

          <div className="log-box" role="log" aria-live="off">
            {wsView.logs.length === 0 ? (
              <div className="empty-state">
                Click <strong>Connect WS</strong> to stream ticker & depth deltas.
              </div>
            ) : (
              wsView.logs.map((entry) => (
                <div key={entry.id} className="log-line">
                  <span className="log-time">{entry.time}</span>
                  <span className={`log-tag ${entry.kind}`}>{entry.kind}</span>
                  <span>{entry.summary}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Row 2: Order Book Snapshot + Orders & SSE */}
      <div className="grid-2">
        {/* Panel 3: REST Depth Snapshot */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">REST Depth Snapshot (`/api/depth`)</h2>
            <div className="panel-actions">
              <input
                className="num-input"
                style={{ width: 110, textAlign: "left" }}
                value={depthSymbol}
                onChange={(e) => setDepthSymbol(e.target.value.toUpperCase())}
                aria-label="Depth symbol"
              />
              <button
                type="button"
                className="btn primary sm"
                disabled={depthLoading}
                onClick={() => void handleFetchDepth()}
              >
                {depthLoading ? "Loading..." : "Fetch Snapshot"}
              </button>
            </div>
          </div>

          {depthError && <div className="notice err">{depthError}</div>}

          {depthData ? (
            <>
              <div className="row space-between">
                <span className="badge info">
                  {depthData.symbol} · lastUpdateId: {depthData.lastUpdateId}
                </span>
                {spread && (
                  <span className="muted">
                    Spread: <strong className="mono">{spread}</strong>
                  </span>
                )}
              </div>

              <div className="book-grid">
                <table className="book-table">
                  <thead>
                    <tr>
                      <th>Bid Price</th>
                      <th>Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {depthData.bids.map(([px, qty], idx) => (
                      <tr key={`b-${idx}`}>
                        <td className="bid-px">{px}</td>
                        <td>{qty}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <table className="book-table">
                  <thead>
                    <tr>
                      <th>Ask Price</th>
                      <th>Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {depthData.asks.map(([px, qty], idx) => (
                      <tr key={`a-${idx}`}>
                        <td className="ask-px">{px}</td>
                        <td>{qty}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="empty-state">
              Click <strong>Fetch Snapshot</strong> to inspect top 10 bids & asks from{" "}
              <code>GET /api/depth</code>.
            </div>
          )}
        </section>

        {/* Panel 4: Orders & SSE Stream */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Orders (`/api/orders`) & SSE (`/events/orders`)</h2>
            <div className="panel-actions">
              <span
                className={`badge ${
                  sseState === "open"
                    ? "ok"
                    : sseState === "connecting"
                      ? "info"
                      : sseState === "error"
                        ? "err"
                        : ""
                }`}
              >
                SSE: {sseState.toUpperCase()}
              </span>
              {sseState === "open" || sseState === "connecting" ? (
                <button type="button" className="btn danger sm" onClick={disconnectSse}>
                  Disconnect SSE
                </button>
              ) : (
                <button type="button" className="btn success sm" onClick={connectSse}>
                  Connect SSE
                </button>
              )}
            </div>
          </div>

          <form onSubmit={handleSubmitOrder} className="form-grid">
            <div className="field">
              <label>Symbol</label>
              <input
                value={orderSymbol}
                onChange={(e) => setOrderSymbol(e.target.value.toUpperCase())}
              />
            </div>

            <div className="field">
              <label>Side</label>
              <div className="row">
                <button
                  type="button"
                  className={`btn sm ${orderSide === "BUY" ? "success" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => setOrderSide("BUY")}
                >
                  BUY
                </button>
                <button
                  type="button"
                  className={`btn sm ${orderSide === "SELL" ? "danger" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => setOrderSide("SELL")}
                >
                  SELL
                </button>
              </div>
            </div>

            <div className="field">
              <label>Price</label>
              <div className="input-group">
                <input
                  value={orderPrice}
                  onChange={(e) => setOrderPrice(e.target.value)}
                />
                {wsView.ticker && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => setOrderPrice(wsView.ticker!.price)}
                    title="Use live ticker price"
                  >
                    Live
                  </button>
                )}
              </div>
            </div>

            <div className="field">
              <label>Quantity</label>
              <input
                value={orderQty}
                onChange={(e) => setOrderQty(e.target.value)}
              />
            </div>

            <div className="field full">
              <label>Idempotency-Key (keep same key & submit twice to test dedupe)</label>
              <div className="input-group">
                <input
                  value={idempotencyKey}
                  onChange={(e) => setIdempotencyKey(e.target.value)}
                  placeholder="Optional Idempotency-Key header"
                />
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => setIdempotencyKey(makeUuid())}
                >
                  New Key
                </button>
                <button
                  type="submit"
                  className="btn primary sm"
                  disabled={orderSubmitting}
                >
                  {orderSubmitting ? "Sending..." : "Submit Order"}
                </button>
              </div>
            </div>
          </form>

          {orderError && <div className="notice err">{orderError}</div>}

          {lastOrderRes && (
            <div className={`notice ${lastOrderRes.duplicate ? "warn" : "ok"}`}>
              {lastOrderRes.duplicate ? "DUPLICATE (idempotent replay)" : "CREATED"} ·{" "}
              <span className="mono">{lastOrderRes.order.id.slice(0, 8)}</span> ·{" "}
              {lastOrderRes.order.side} {lastOrderRes.order.qty}{" "}
              {lastOrderRes.order.symbol} @ {lastOrderRes.order.price}
            </div>
          )}

          {/* Live Order Status Table */}
          <div className="orders-table-wrap">
            {sortedOrders.length === 0 ? (
              <div className="empty-state">
                Connect SSE & submit an order to watch{" "}
                <code>PENDING → PARTIALLY_FILLED → FILLED</code>.
              </div>
            ) : (
              <table className="orders-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Side</th>
                    <th>Price</th>
                    <th>Qty</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedOrders.map((o) => (
                    <tr key={o.id}>
                      <td>{o.id.slice(0, 8)}</td>
                      <td className={o.side === "BUY" ? "bid-px" : "ask-px"}>{o.side}</td>
                      <td>{o.price}</td>
                      <td>{o.qty}</td>
                      <td>
                        <span
                          className={`badge ${
                            o.status === "FILLED"
                              ? "ok"
                              : o.status === "PARTIALLY_FILLED"
                                ? "info"
                                : "warn"
                          }`}
                        >
                          {o.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {sseLogs.length > 0 && (
            <div className="log-box" style={{ height: 110 }}>
              {sseLogs.map((entry) => (
                <div key={entry.id} className="log-line">
                  <span className="log-time">{entry.time}</span>
                  <span className={`log-tag ${entry.kind}`}>{entry.kind}</span>
                  <span>{entry.summary}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
