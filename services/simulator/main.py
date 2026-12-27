import asyncio
import json
import os
import random
import time
import uuid
from decimal import Decimal, InvalidOperation
from typing import Optional

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

# --- Cấu hình từ biến môi trường (.env) ---
DEFAULT_SYMBOL = os.getenv("SIMULATOR_DEFAULT_SYMBOL", "BTCUSDT")
INITIAL_PRICE = Decimal(os.getenv("SIMULATOR_INITIAL_PRICE", "64250.00"))
INITIAL_SEQ = int(os.getenv("SIMULATOR_INITIAL_SEQ", "1000"))
INITIAL_MSG_PER_SEC = max(1, min(1000, int(os.getenv("SIMULATOR_MSG_PER_SEC", "10"))))
CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv("SIMULATOR_CORS_ORIGINS", "*").split(",")
    if origin.strip()
] or ["*"]
ENABLE_CHAOS = os.getenv("ENABLE_CHAOS", "false").lower() == "true"

_seed = os.getenv("SIMULATOR_SEED", "").strip()
if _seed:
    random.seed(_seed)

app = FastAPI(title="Pulseboard Market Simulator")

# Chỉ mở rộng CORS cho môi trường dev cục bộ
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Lưu danh sách socket đang kết nối để chaos-console có thể chủ động ngắt từ phía server
active_ws_clients: set[WebSocket] = set()

# --- Trạng thái in-memory dùng chung ---
state = {
    "symbol": DEFAULT_SYMBOL,
    "price": INITIAL_PRICE,
    "seq": INITIAL_SEQ,
    "msg_per_sec": INITIAL_MSG_PER_SEC,
    "skip_next_seq": False,
    "freeze_pong": False,
    "send_bad_payload_once": False,
}

if ENABLE_CHAOS:

    class ChaosConfig(BaseModel):
        msg_per_sec: Optional[int] = None
        skip_next_seq: Optional[bool] = None
        freeze_pong: Optional[bool] = None
        send_bad_payload_once: Optional[bool] = None

    @app.get("/chaos/status")
    async def get_chaos_status():
        return {
            "connected_ws_clients": len(active_ws_clients),
            "msg_per_sec": state["msg_per_sec"],
            "skip_next_seq": state["skip_next_seq"],
            "freeze_pong": state["freeze_pong"],
            "send_bad_payload_once": state["send_bad_payload_once"],
        }

    @app.post("/chaos")
    async def update_chaos(cfg: ChaosConfig):
        if cfg.msg_per_sec is not None:
            state["msg_per_sec"] = max(1, min(1000, cfg.msg_per_sec))
        if cfg.skip_next_seq is not None:
            state["skip_next_seq"] = cfg.skip_next_seq
        if cfg.freeze_pong is not None:
            state["freeze_pong"] = cfg.freeze_pong
        if cfg.send_bad_payload_once is not None:
            state["send_bad_payload_once"] = cfg.send_bad_payload_once
        return {
            "msg_per_sec": state["msg_per_sec"],
            "skip_next_seq": state["skip_next_seq"],
            "freeze_pong": state["freeze_pong"],
            "send_bad_payload_once": state["send_bad_payload_once"],
        }

    @app.post("/chaos/drop-ws")
    async def drop_all_ws():
        targets = list(active_ws_clients)
        for client in targets:
            try:
                await client.close(code=1011, reason="Injected chaos disconnect")
            except Exception:
                pass
        return {"dropped": len(targets)}


orders: dict[str, dict] = {}
idempotency_cache: dict[str, dict] = {}
sse_clients: list[asyncio.Queue] = []


def build_snapshot_levels(
    base_price: Decimal,
) -> tuple[list[list[str]], list[list[str]]]:
    bids = [
        [
            str((base_price - Decimal(i) * Decimal("0.50")).quantize(Decimal("0.01"))),
            f"{random.uniform(0.1, 3.0):.3f}",
        ]
        for i in range(1, 11)
    ]
    asks = [
        [
            str((base_price + Decimal(i) * Decimal("0.50")).quantize(Decimal("0.01"))),
            f"{random.uniform(0.1, 3.0):.3f}",
        ]
        for i in range(1, 11)
    ]
    return bids, asks


async def broadcast_sse(event: dict) -> None:
    for q in list(sse_clients):
        try:
            q.put_nowait(event)
        except asyncio.QueueFull:
            pass


# --- Schemas ---
class OrderRequest(BaseModel):
    symbol: str = DEFAULT_SYMBOL
    side: str  # "BUY" hoặc "SELL"
    price: str
    qty: str


# --- 1. REST Snapshot & Order API (Idempotency) ---
@app.get("/api/depth")
async def get_depth_snapshot(symbol: str = DEFAULT_SYMBOL):
    bids, asks = build_snapshot_levels(state["price"])
    return {
        "symbol": symbol,
        "lastUpdateId": state["seq"],
        "bids": bids,
        "asks": asks,
    }


async def simulate_order_lifecycle(order_id: str) -> None:
    await asyncio.sleep(0.6)
    orders[order_id]["status"] = "PARTIALLY_FILLED"
    await broadcast_sse({"type": "order_update", "data": orders[order_id].copy()})

    await asyncio.sleep(0.8)
    orders[order_id]["status"] = "FILLED"
    await broadcast_sse({"type": "order_update", "data": orders[order_id].copy()})


@app.post("/api/orders")
async def create_order(
    req: OrderRequest,
    idempotency_key: Optional[str] = Header(default=None, alias="Idempotency-Key"),
):
    if idempotency_key and idempotency_key in idempotency_cache:
        return {"duplicate": True, "order": idempotency_cache[idempotency_key]}

    try:
        d_price = Decimal(req.price)
        d_qty = Decimal(req.qty)
    except InvalidOperation:
        raise HTTPException(
            status_code=400, detail="price và qty phải là chuỗi số hợp lệ"
        )

    if (
        not d_price.is_finite()
        or not d_qty.is_finite()
        or d_price <= 0
        or d_qty <= 0
        or req.side not in ("BUY", "SELL")
    ):
        raise HTTPException(status_code=400, detail="Tham số lệnh không hợp lệ")

    order_id = str(uuid.uuid4())
    order = {
        "id": order_id,
        "symbol": req.symbol,
        "side": req.side,
        "price": str(d_price),
        "qty": str(d_qty),
        "status": "PENDING",
        "createdAt": int(time.time() * 1000),
    }
    orders[order_id] = order

    if idempotency_key:
        idempotency_cache[idempotency_key] = order

    await broadcast_sse({"type": "order_update", "data": order.copy()})
    asyncio.create_task(simulate_order_lifecycle(order_id))
    return {"duplicate": False, "order": order}


# --- 3. SSE Stream (trạng thái đơn hàng 1 chiều) ---
@app.get("/events/orders")
async def stream_orders():
    q: asyncio.Queue = asyncio.Queue(maxsize=100)
    sse_clients.append(q)

    async def event_generator():
        try:
            while True:
                try:
                    event = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"data: {json.dumps(event)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            if q in sse_clients:
                sse_clients.remove(q)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
    )


# --- 4. WebSocket Market Feed (Heartbeat + Sequence ID) ---
@app.websocket("/ws/market")
async def ws_market(ws: WebSocket):
    await ws.accept()
    active_ws_clients.add(ws)

    async def receive_loop():
        try:
            while True:
                raw = await ws.receive_text()
                try:
                    msg = json.loads(raw)
                    if msg.get("type") == "ping" and not state["freeze_pong"]:
                        await ws.send_json({"type": "pong", "ts": msg.get("ts")})
                except json.JSONDecodeError:
                    pass
        except (WebSocketDisconnect, RuntimeError):
            pass

    recv_task = asyncio.create_task(receive_loop())
    try:
        while True:
            if state["send_bad_payload_once"]:
                state["send_bad_payload_once"] = False
                await ws.send_text("{{broken_json")

            step = Decimal(str(round(random.uniform(-2.0, 2.0), 2)))
            state["price"] = max(Decimal("1.00"), state["price"] + step)

            # Bỏ sót sequence_id để kiểm chứng OrderBookSyncer tự gọi lại snapshot
            if state["skip_next_seq"]:
                state["seq"] += 5
                state["skip_next_seq"] = False
            else:
                state["seq"] += 1

            seq = state["seq"]
            bid_px = str((state["price"] - Decimal("0.50")).quantize(Decimal("0.01")))
            ask_px = str((state["price"] + Decimal("0.50")).quantize(Decimal("0.01")))

            await ws.send_json(
                {
                    "type": "ticker",
                    "channel": f"ticker:{state['symbol']}",
                    "data": {
                        "symbol": state["symbol"],
                        "price": str(state["price"].quantize(Decimal("0.01"))),
                        "volume": f"{random.uniform(0.01, 1.5):.3f}",
                        "ts": int(time.time() * 1000),
                    },
                }
            )
            await ws.send_json(
                {
                    "type": "depth_delta",
                    "channel": f"depth:{state['symbol']}",
                    "data": {
                        "firstUpdateId": seq,
                        "lastUpdateId": seq,
                        "bids": [[bid_px, f"{random.uniform(0.0, 2.5):.3f}"]],
                        "asks": [[ask_px, f"{random.uniform(0.0, 2.5):.3f}"]],
                    },
                }
            )
            await asyncio.sleep(1.0 / max(1, state["msg_per_sec"]))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        active_ws_clients.discard(ws)
        recv_task.cancel()
        try:
            await recv_task
        except asyncio.CancelledError:
            pass
