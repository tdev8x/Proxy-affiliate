<div align="center">

# Proxy Affiliate

**Quản lý chiến dịch, phân phối liên kết và theo dõi lưu lượng affiliate.**

[Trang chủ TDev Team](https://tdev.ovh) · [Cài đặt Docker](docker/README.md) · [Thiết lập quản trị](#tạo-tài-khoản-quản-trị) · [Phát triển](#phát-triển-cục-bộ)

**Next.js 15** · **TypeScript** · **PostgreSQL 16** · **Redis 7** · **Docker Compose**

</div>

Một chiến dịch có một địa chỉ cố định dạng `/r/<slug>`. Quản trị viên có thể đổi đích, phân bổ lưu lượng giữa các nền tảng hoặc tạm dừng liên kết mà vẫn giữ nguyên địa chỉ đã chia sẻ.

## Tính năng

| Khu vực | Khả năng |
| --- | --- |
| Chiến dịch | Quản lý slug, trạng thái, liên kết đích, trọng số và thẻ. |
| Phân phối | Chọn nền tảng và liên kết theo trọng số, hạn chế lặp lại đích cho cùng khách truy cập. |
| Quốc gia | Lưu mã quốc gia riêng trên từng liên kết. Có thể ưu tiên đích địa phương hoặc chỉ dùng đích khớp quốc gia. |
| Trang chuyển tiếp | Tạm dừng bộ đếm khi tab bị ẩn. Hỗ trợ chuyển trực tiếp hoặc xác nhận bằng token dùng một lần. |
| Dashboard | Theo dõi lượt truy cập được chấp nhận, bị từ chối và xu hướng theo ngày giờ Việt Nam. |
| Quản trị | Tra cứu nhật ký, kiểm tra hoạt động quản trị, cấu hình nền tảng và giới hạn lưu lượng. |
| Hướng dẫn | Tra cứu 14 chủ đề bằng tiếng Việt, tìm kiếm không dấu và mở trực tiếp màn hình cần thao tác. |

Các số liệu phản ánh sự kiện hệ thống ghi nhận khi xử lý truy cập. Đơn hàng và hoa hồng cần được đối soát tại nền tảng affiliate.

## Cài đặt nhanh bằng Docker

Trên máy Linux có Git, Node.js 22, OpenSSL và Docker Compose, chọn một cổng còn trống. Ví dụ dưới đây dùng `3211` và thư mục mới `~/proxy-affiliate`. Nếu đã cài đặt, xem [quy trình nâng cấp](docker/README.md#cấu-hình-và-nâng-cấp) để giữ dữ liệu.

```sh
git clone https://github.com/tdev8x/Proxy-affiliate.git proxy-affiliate-src
cd proxy-affiliate-src
node docker/package.mjs
mkdir -m 700 "$HOME/proxy-affiliate" || exit 1
cp -R docker/aff-tool/. "$HOME/proxy-affiliate/"
cd "$HOME/proxy-affiliate"
sh init.sh http://localhost:3211 3211
docker compose -p proxy-affiliate up -d --build
docker compose -p proxy-affiliate ps -a
```

Sau khi PostgreSQL sẵn sàng, `migrate` cập nhật schema, bổ sung thiết lập mặc định và thoát với mã 0. Ứng dụng lắng nghe tại `127.0.0.1:3211`. PostgreSQL và Redis chỉ sử dụng mạng nội bộ Docker.

### Tạo tài khoản quản trị

1. Nếu dùng VPS, mở đường hầm từ máy cá nhân bằng `ssh -L 3211:127.0.0.1:3211 user@host`. Giữ phiên SSH mở.
2. Trên máy chủ, chạy `cd ~/proxy-affiliate && sudo cat runtime/web/setup-token`.
3. Vào [trang thiết lập](http://localhost:3211/setup), nhập token, email và mật khẩu ít nhất 16 ký tự, tối đa 72 byte.
4. [Đăng nhập](http://localhost:3211/login), chọn **Hướng dẫn** dưới **Cấu hình** và làm theo [Bắt đầu nhanh](http://localhost:3211/admin/guide#bat-dau) để tạo chiến dịch, thêm đích và kiểm tra đường dẫn `/r/<slug>`.

Token chỉ dùng để tạo tài khoản đầu tiên. Ứng dụng xóa token sau khi lưu tài khoản và đóng trang thiết lập. Tệp `.env` giữ cấu hình dịch vụ và khóa ký. Giữ kín cả hai tệp.

> Để phục vụ người dùng bên ngoài, cấu hình tên miền HTTPS và reverse proxy trước khi chia sẻ liên kết. Chỉ cho phép mạng quản trị truy cập `/api/health`. Xem [hướng dẫn vận hành](docker/README.md).

## Luồng xử lý

```mermaid
flowchart LR
    A["/r/slug"] --> B{"Kiểm tra truy cập"}
    B -->|Hợp lệ| C["Lọc đích theo quốc gia"]
    C --> D["Chọn nền tảng và liên kết"]
    D --> E["Trang chuyển tiếp"]
    E --> F["Đích affiliate"]
    B -->|Từ chối| G["Nhật ký"]
    D --> G
    G --> H["Dashboard"]
```

| Geo Routing | Hành vi |
| --- | --- |
| `OFF` | Xét mọi đích đủ điều kiện. |
| `PREFER_LOCAL` | Ưu tiên đích khớp quốc gia. Nếu không có, dùng đích để trống quốc gia. |
| `STRICT_LOCAL` | Chỉ xét đích khớp quốc gia. Không xác định được quốc gia sẽ không có đích phù hợp. |

Quốc gia được lưu theo mã hai chữ cái như `VN`, `SG`. Chỉ bật định tuyến khi proxy tin cậy đã kiểm soát header `CF-IPCountry`.

## Phát triển cục bộ

Dùng cơ sở dữ liệu và Redis riêng cho phát triển. Từ thư mục gốc của bản Git mới, chạy `npm ci` và sao chép `.env.example` thành `.env`. Điền biến kết nối cùng các khóa ngẫu nhiên độc lập.

| Nhóm | Biến cần đặt |
| --- | --- |
| PostgreSQL | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` và `DATABASE_URL` trỏ đến cổng `5433` mặc định |
| Redis | `REDIS_URL=redis://127.0.0.1:6380` |
| Ứng dụng | `APP_BASE_URL=http://localhost:3000`, `NODE_ENV=development` |
| Khóa ký | `LINK_TOKEN_SECRET`, `VISITOR_COOKIE_SECRET`, `ADMIN_SESSION_SECRET`. Chạy `openssl rand -hex 32` riêng cho từng khóa. |
| Dữ liệu mẫu | `ADMIN_SEED_EMAIL` và `ADMIN_SEED_PASSWORD` từ 12 ký tự, chỉ dành cho môi trường phát triển |

```sh
docker compose -f docker-compose.dev.yml up -d --wait
npm run db:generate
npx prisma migrate deploy
npm run db:seed
npm run dev
```

Truy cập [quản trị cục bộ](http://localhost:3000/login). Bản Docker triển khai sử dụng Setup Token và khởi tạo cơ sở dữ liệu trống, không chạy seed mẫu.

### Kiểm thử

```sh
npm run typecheck
npm run lint
npm run build
```

Chỉ chạy `npm run verify:gates` trong môi trường kiểm thử biệt lập. Các bài kiểm thử có ghi dữ liệu và kiểm tra trạng thái Redis.

### Tạo gói chuyển sang máy chủ khác

Khi cần bản kèm image cho **Linux AMD64**, dựng hai image trên máy x86-64 và tải sẵn PostgreSQL, Redis theo phiên bản trong Compose. Từ gốc kho mã, chạy các lệnh sau trong shell Linux.

```sh
node docker/package.mjs
mkdir -p docker/local/aff-tool
docker image save --platform linux/amd64 -o docker/local/aff-tool/images.tar \
  local/proxy-affiliate:1.0.0 local/proxy-affiliate-init:1.0.0 postgres:16-alpine redis:7-alpine
node docker/package.mjs --archive
```

Trong `docker/`, gói `aff-tool-linux-amd64.tar.gz` chứa bốn image. Gói `aff-tool-source.tar.gz` dành cho máy tự build, bao gồm ARM64. Chuyển kèm tệp `.sha256` tương ứng. Không gửi thư mục `docker/local/`.

## Cấu trúc mã nguồn

| Thư mục | Nội dung |
| --- | --- |
| [src/app](src/app) | Giao diện quản trị, đăng nhập, thiết lập và các HTTP route |
| [src/lib](src/lib) | Quy tắc phân phối, xác thực, phân tích và cấu hình |
| [prisma](prisma) | Schema, migration, seed phát triển và công cụ dữ liệu |
| [docker](docker) | Đóng gói mã nguồn, dựng image và vận hành Compose |
| [scripts](scripts) · [log](log) | Trình chạy và mã kiểm thử hồi quy |

---

**[TDev Team](https://tdev.ovh)** · [Báo lỗi](https://github.com/tdev8x/Proxy-affiliate/issues) · [An toàn khi báo lỗi](SECURITY.md)

<sub>Miễn phí sử dụng. Vui lòng giữ dòng ghi công TDev Team theo <a href="./LICENSE">giấy phép</a>.</sub>
