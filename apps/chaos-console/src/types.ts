declare global {
  interface Window {
    __APP_CONFIG__?: {
      simulatorUrl?: string;
    };
  }
}

export interface ChaosStatus {
  connected_ws_clients: number;
  msg_per_sec: number;
  skip_next_seq: boolean;
  freeze_pong: boolean;
  send_bad_payload_once: boolean;
}

export interface ChaosPatch {
  msg_per_sec?: number;
  skip_next_seq?: boolean;
  freeze_pong?: boolean;
  send_bad_payload_once?: boolean;
}

export interface DepthSnapshot {
  symbol: string;
  lastUpdateId: number;
  bids: [string, string][];
  asks: [string, string][];
}

export interface OrderRecord {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  price: string;
  qty: string;
  status: string;
  createdAt: number;
}

export interface CreateOrderResponse {
  duplicate: boolean;
  order: OrderRecord;
}

export interface TickerPayload {
  symbol: string;
  price: string;
  volume: string;
  ts: number;
}

export interface DepthDeltaPayload {
  firstUpdateId: number;
  lastUpdateId: number;
  bids: [string, string][];
  asks: [string, string][];
}

export interface LogEntry {
  id: number;
  time: string;
  kind: "info" | "ticker" | "depth" | "pong" | "warn" | "error";
  summary: string;
}

export {};
