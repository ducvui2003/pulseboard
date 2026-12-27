import type {
  ChaosPatch,
  ChaosStatus,
  CreateOrderResponse,
  DepthSnapshot,
} from "./types";

export function getDefaultSimulatorUrl(): string {
  const fromWindow = window.__APP_CONFIG__?.simulatorUrl?.trim();
  if (fromWindow) return fromWindow.replace(/\/+$/, "");

  const fromEnv = import.meta.env.VITE_SIMULATOR_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, "");

  return "http://localhost:8000";
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function toWsUrl(baseUrl: string, path: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  const wsBase = normalized.replace(/^http/i, "ws");
  return `${wsBase}${path}`;
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { detail?: string };
      if (body?.detail) detail = body.detail;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

export function fetchChaosStatus(baseUrl: string): Promise<ChaosStatus> {
  return requestJson<ChaosStatus>(`${normalizeBaseUrl(baseUrl)}/chaos/status`);
}

export function updateChaosConfig(
  baseUrl: string,
  patch: ChaosPatch
): Promise<Omit<ChaosStatus, "connected_ws_clients">> {
  return requestJson(`${normalizeBaseUrl(baseUrl)}/chaos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function dropAllWsClients(
  baseUrl: string
): Promise<{ dropped: number }> {
  return requestJson(`${normalizeBaseUrl(baseUrl)}/chaos/drop-ws`, {
    method: "POST",
  });
}

export function fetchDepthSnapshot(
  baseUrl: string,
  symbol: string
): Promise<DepthSnapshot> {
  const q = encodeURIComponent(symbol.trim() || "BTCUSDT");
  return requestJson<DepthSnapshot>(
    `${normalizeBaseUrl(baseUrl)}/api/depth?symbol=${q}`
  );
}

export function submitOrder(
  baseUrl: string,
  payload: { symbol: string; side: "BUY" | "SELL"; price: string; qty: string },
  idempotencyKey?: string
): Promise<CreateOrderResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (idempotencyKey && idempotencyKey.trim()) {
    headers["Idempotency-Key"] = idempotencyKey.trim();
  }
  return requestJson<CreateOrderResponse>(
    `${normalizeBaseUrl(baseUrl)}/api/orders`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    }
  );
}
