# Đặc tả yêu cầu đề tài: Pulseboard (Real-Time Multi-Asset Workbench)

## 1. Tổng quan đề tài & Bối cảnh bài toán

* **Tên đề tài:** `Pulseboard` — Nền tảng giám sát thị trường và mô phỏng đặt lệnh thời gian thực đa giao diện.
* **Bài toán cần giải quyết:** Khi dữ liệu tài chính thay đổi liên tục hàng trăm lần mỗi giây, các ứng dụng web thông thường dễ gặp tình trạng giật khung hình, lệch dữ liệu khi rớt mạng và rò rỉ bộ nhớ nếu mở tab lâu. Đề tài tập trung giải quyết bài toán này đồng thời phục vụ **2 nhóm người dùng** trên cùng một lõi dữ liệu:
  * **Pro Terminal (`apps/terminal`):** Dành cho người dùng chuyên sâu — mật độ thông tin cao, bảng giá, sổ lệnh, biểu đồ và phím tắt.
  * **Customer Portal (`apps/portal`):** Dành cho khách hàng phổ thông — giao diện gọn gàng, đặt lệnh an toàn và dễ đọc.
* **Quy mô đề xuất:** Phù hợp cho **nhóm 1–3 người** trong khoảng **8–10 tuần** (nếu làm cá nhân, ưu tiên trọn bộ yêu cầu *Bắt buộc*).

---

## 2. Yêu cầu chức năng (Functional Requirements)

*(Cột "Mức độ" dùng chuẩn ưu tiên phổ biến: **Bắt buộc** cần hoàn thành để đủ điều kiện bảo vệ đạt khá/giỏi; **Mở rộng** dùng để nâng cấp hoặc lấy điểm cộng.)*

| Mã | Tên yêu cầu | Mô tả cụ thể | Mức độ |
| :--- | :--- | :--- | :--- |
| **FR-01** | **Mock Market Simulator** | Xây dựng dịch vụ `services/simulator` (Python/FastAPI hoặc Node.js) phát tối thiểu khoảng 20–50 mã giả lập qua WebSocket, luồng sự kiện khớp lệnh/thông báo qua SSE, và cung cấp REST API trả snapshot Order Book cùng dữ liệu nến lịch sử. | Bắt buộc |
| **FR-02** | **Chaos Panel (Bơm lỗi)** | Thanh công cụ nội bộ cho phép chỉnh tốc độ phát dữ liệu (khoảng 10 đến 1.000 gói/giây), chủ động ngắt socket, ngừng phản hồi `pong`, bỏ sót `sequence_id` và bắn gói JSON lỗi. | Bắt buộc |
| **FR-03** | **Bảng giá trực tiếp (Ticker)** | Hiển thị danh sách mã nhảy giá thời gian thực, nháy màu tăng/giảm, hỗ trợ tìm kiếm/lọc/sắp xếp nhanh và badge trạng thái kết nối (`idle`, `connecting`, `open`, `reconnecting`, `closed`). | Bắt buộc |
| **FR-04** | **Order Book & Live Trades** | Sổ lệnh hai phía (Bids/Asks) kèm thanh tỷ lệ khối lượng (depth bar), hiển thị chênh lệch giá (spread), đồng bộ bằng Snapshot + Delta theo `sequence_id`; kèm lịch sử khớp lệnh giữ khoảng 10.000–50.000 dòng dùng virtualization. | Bắt buộc |
| **FR-05** | **Biểu đồ nến & Độ sâu** | Vẽ biểu đồ nến OHLC cập nhật trực tiếp bằng Canvas (gợi ý `Lightweight Charts`), cho phép đổi khung thời gian (`1m`, `5m`, `15m`, `1h`), bật/tắt đường trung bình động (`MA`) và xem biểu đồ độ sâu (`Depth`). | Bắt buộc |
| **FR-06** | **Customer Portal & Đặt lệnh** | Xây dựng `apps/portal` tối giản cho người dùng cuối đặt lệnh mua/bán bằng số dư ảo; hỗ trợ khóa nút khi mất mạng, chống bấm đúp (`idempotency key`) và cập nhật trạng thái lệnh (`Pending → Filled / Cancelled / Rejected`) qua SSE. | Bắt buộc |
| **FR-07** | **Telemetry Bar (Giám sát)** | Thanh thông số nội bộ hiển thị FPS thực tế, số gói tin/giây nhận vào, độ trễ từ lúc server gửi đến lúc cập nhật UI và dung lượng JS Heap (nếu trình duyệt hỗ trợ API đo). | Bắt buộc |
| **FR-08** | **Bàn phím & Accessibility** | Cho phép thao tác form/bảng bằng bàn phím, gắn phím tắt cơ bản trên `Terminal`, đảm bảo độ tương phản chữ/nền tốt và giới hạn tần suất (throttle) các thông báo `aria-live`. | Bắt buộc |
| **FR-09** | **Web Worker & Binary** | Chuyển kết nối WS, bộ đồng bộ Order Book và tính toán chỉ báo sang Web Worker; thêm công tắc chuyển đổi qua lại giữa JSON và định dạng nhị phân (`MessagePack` hoặc `Protobuf`). | Mở rộng |
| **FR-10** | **Design System & Storybook** | Tách các component dùng chung vào `packages/ui` và tài liệu hóa ít nhất 5–6 component cốt lõi trên Storybook kèm đủ trạng thái (`loading`, `stale`, `reconnecting`, `error`). | Mở rộng |
| **FR-11** | **Bản đồ nhiệt (Heatmap)** | Xây dựng màn hình treemap phân nhóm ngành/tài sản có tooltip theo mã, mô phỏng cách quét nhanh thị trường. | Mở rộng |
| **FR-12** | **Micro-frontend / Dual Backend** | Tách `terminal` và `portal` theo Module Federation, hoặc viết thêm một bản simulator bằng Rust (`Axum` + `Tokio`) để so sánh throughput và độ trễ với bản Python. | Mở rộng |

---

## 3. Yêu cầu phi chức năng (Non-Functional Requirements)

*(Các ngưỡng số dưới đây là mục tiêu tham khảo đo trên máy lập trình phổ thông ở chế độ production build; kết quả thực tế có thể dao động tùy cấu hình CPU và trình duyệt.)*

| Hạng mục | Chỉ tiêu đo lường đề xuất | Cách kiểm chứng |
| :--- | :--- | :--- |
| **Hiệu năng khung hình** | Ở mức tải khoảng 300–500 msg/s, duy trì xấp xỉ 55–60 FPS; hạn chế tối đa các tác vụ chặn Main Thread dài hơn 50 ms. Khi 1 mã đổi giá, chỉ ô giá tương ứng re-render. | Chrome DevTools (`Performance`, `Paint flashing`) và React DevTools Profiler. |
| **Virtualization & DOM** | Khi bảng lịch sử giao dịch có từ 20.000 dòng trở lên, số lượng DOM node của các dòng thực tế chỉ tương ứng vùng đang nhìn thấy (thường vài chục đến hơn một trăm node). | Kiểm tra tab `Elements` và cuộn nhanh trên trình duyệt. |
| **Độ ổn định bộ nhớ** | Chạy liên tục khoảng 15–30 phút (hoặc lặp mở/đóng panel 50 lần ở tải cao), đồ thị JS Heap sau khi dọn rác đi ngang dạng răng cưa, không tăng đều không ngừng. | `Memory` Heap Snapshot hoặc thu thập số liệu qua CDP. |
| **Khả năng chịu lỗi mạng** | Phát hiện kết nối chết ngầm qua heartbeat tầng ứng dụng; tự kết nối lại theo Exponential Backoff + Jitter; tự resync Order Book khi thiếu `sequence_id` mà không làm sập UI. | Bấm các nút bơm lỗi trên **Chaos Panel** và xem log. |
| **Độ chính xác số học** | Không dùng phép tính số thực IEEE-754 (`number`) cho giá tiền, spread và tổng khối lượng hiển thị chính; ưu tiên `string` và `decimal.js` hoặc `big.js`. | Unit test các trường hợp cộng/nhân thập phân dễ lỗi (`0.1 + 0.2`). |
| **Chất lượng mã & Vận hành** | Bật TypeScript `strict` mode; toàn hệ thống chạy được trên môi trường Linux/WSL2 qua một lệnh khởi động container (`docker-compose.yml`). | Chạy sạch pipeline lint → typecheck → test → build. |

---

## 4. Ràng buộc kiến trúc & Lựa chọn giao thức

1. **Cấu trúc monorepo bắt buộc:** Tách rõ `apps/terminal`, `apps/portal`, `packages/market-core`, `packages/ui`, `services/simulator` và `docker-compose.yml` ở thư mục gốc.
2. **Tách lõi khỏi giao diện:** Toàn bộ code trong `packages/market-core` (`MarketWebSocketClient`, `TickerBatcher`, `OrderBookSyncer`, bộ giải mã dữ liệu) phải viết bằng TypeScript thuần, không phụ thuộc React hay DOM để dễ viết unit test và thuận tiện chuyển sang Web Worker ở phần mở rộng.
3. **Chế độ dữ liệu xác định (Deterministic Mode):** Simulator cần hỗ trợ tùy chọn seed cố định (hoặc kịch bản phát mẫu sẵn) để các bài kiểm thử tự động không bị chập chờn (flaky).
4. **Đóng gói chạy cục bộ:** Cung cấp `docker-compose.yml` tương thích môi trường Linux/WSL2 kèm file `.env.example`.

### Lựa chọn giao thức truyền tải

Thay vì dùng `Short polling` hay `Long polling` (vốn gây độ trễ chờ và tốn overhead request lặp lại), **Pulseboard** phối hợp đúng hai cơ chế:

* **WebSocket (full-duplex):** Dùng cho kênh bảng giá tần suất cao, sổ lệnh và các thao tác trao đổi hai chiều liên tục.
* **SSE — Server-Sent Events (uni-directional):** Dùng cho luồng chỉ đẩy một chiều từ server xuống trình duyệt như thông báo khớp lệnh, cảnh báo hệ thống hoặc trạng thái đơn hàng trên `Customer Portal`.

---

## 5. Yêu cầu kiểm thử tự động (Testing & QA)

Đề tài cần đủ **3 lớp kiểm thử** để đảm bảo không chỉ "chạy được khi demo" mà còn bắt lỗi sớm khi refactor:

* **Unit Test (`Vitest` hoặc `Jest`):** Kiểm tra `MarketWebSocketClient` (heartbeat timeout, Exponential Backoff + Jitter, re-subscribe kênh), `OrderBookSyncer` (trùng gói, thiếu `sequence_id`, xóa mức giá khi khối lượng về 0) và các hàm tính toán số thập phân.
* **Integration Test (`React Testing Library`):** Kiểm tra badge trạng thái kết nối thay đổi đúng, bảng giá gom batch và form đặt lệnh trong `Portal` tự khóa khi mất kết nối hoặc đang gửi request.
* **E2E & Soak Test (`Playwright`):**
  1. Luồng khách hàng đặt lệnh trên `Portal` và nhận thông báo `Filled` qua SSE.
  2. Luồng giả lập rớt mạng hoặc nhảy `sequence_id`, xác nhận UI tự phục hồi dữ liệu khớp với snapshot mới.
  3. Kịch bản *soak test* lặp thao tác mở/đóng panel nhiều lần dưới tải cao, xuất biểu đồ theo dõi bộ nhớ để kiểm tra rò rỉ.