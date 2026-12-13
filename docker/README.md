# Proxy Affiliate trên Docker

Cài đặt riêng cho Linux ARM64 hoặc AMD64. Máy chủ cần Docker Compose v2 trở lên và OpenSSL. Chạy các lệnh bằng cùng một tài khoản có quyền Docker. Hướng dẫn dùng cổng mẫu `3211` và tên dự án `proxy-affiliate`. Kiểm tra cả hai trước khi dùng trên máy có nhiều dịch vụ.

## Chuẩn bị thư mục

Từ bản Git đã clone, chạy `node docker/package.mjs` tại gốc kho mã rồi chép **nội dung** của `docker/aff-tool/` vào một thư mục triển khai mới. Chuyển vào thư mục này. Giữ dữ liệu vận hành bên ngoài thư mục đóng gói của Git.

Nếu nhận gói nén kèm checksum, dùng các lệnh sau thay cho bước chép thư mục. Chọn `aff-tool-linux-amd64.tar.gz` nếu dùng bản kèm image cho x86-64.

```sh
archive=aff-tool-source.tar.gz
sha256sum -c "$archive.sha256" && mkdir proxy-affiliate &&
  tar xzf "$archive" -C proxy-affiliate --strip-components=1
cd proxy-affiliate
```

## Cài mới

```sh
ss -ltn 'sport = :3211'
docker compose ls -a
sh init.sh http://localhost:3211 3211
docker compose -p proxy-affiliate config --quiet
docker compose -p proxy-affiliate build app migrate
docker compose -p proxy-affiliate up -d --no-build
docker compose -p proxy-affiliate ps -a
curl -fsS http://127.0.0.1:3211/api/health
```

Nếu gói có `images.tar`, thay lệnh build bằng `docker image load -i images.tar` và thêm `--pull never` vào lệnh up. Kiểm tra các tag trước khi nạp trên máy dùng chung. Dịch vụ `migrate` thoát với mã 0 khi hoàn tất. Đợi `app`, `postgres` và `redis` báo `healthy`.

## Tạo quản trị viên đầu tiên

Từ máy cá nhân, mở đường hầm và giữ phiên SSH trong lúc thiết lập.

```sh
ssh -L 3211:127.0.0.1:3211 user@host
cd ~/proxy-affiliate
sudo cat runtime/web/setup-token
```

Mở [trang thiết lập](http://localhost:3211/setup). Nhập token, email và mật khẩu từ 16 ký tự, tối đa 72 byte. Sau khi tạo OWNER, hệ thống xóa token và chuyển đến [đăng nhập](http://localhost:3211/login). Khi đã có quản trị viên, trang thiết lập đóng. Không gửi token qua chat hoặc đưa vào URL.

## Cấu hình và nâng cấp

- `init.sh` tạo `.env` với quyền 600. Tệp giữ khóa ký, thông tin PostgreSQL, URL, cổng và UID/GID. Mật khẩu quản trị được lưu dưới dạng hash bcrypt trong PostgreSQL. Chạy lại script giữ nguyên `.env`.
- Chỉ ứng dụng mở cổng trên loopback. Để phục vụ liên kết công khai, cấu hình reverse proxy HTTPS, đặt `APP_BASE_URL` theo tên miền thực rồi tạo lại dịch vụ `app`. Giữ đúng Host và giao thức. Proxy phải ghi đè các header IP và quốc gia từ nguồn tin cậy trước khi bật Geo Routing.
- Trước khi cập nhật, sao lưu riêng `.env`, cơ sở dữ liệu và kiểm tra khả năng phục hồi. Giữ nguyên tên dự án, các volume và thư mục `runtime/web`. Với bản cũ, bổ sung `APP_UID`, `APP_GID` theo tài khoản sở hữu thư mục này. Loại bỏ `OWNER_EMAIL` và `OWNER_PASSWORD` cũ sau khi xác nhận đã có quản trị viên. Không xóa volume khi nâng cấp.
- Chép bản mã mới, dựng lại `app migrate` và chạy lại lệnh up với cùng tên dự án. Bootstrap bổ sung cấu hình còn thiếu và giữ nguyên tài khoản hiện có.

## Vận hành

```sh
docker compose -p proxy-affiliate logs --tail 60 app migrate
umask 077
docker compose -p proxy-affiliate exec -T postgres pg_dump -U afftool -d afftool -Fc > "$HOME/afftool-$(date +%Y%m%d-%H%M%S).dump"
```

Để tạm dừng, dùng `docker compose -p proxy-affiliate stop`. Để chạy lại với image sẵn có, dùng `docker compose -p proxy-affiliate up -d --no-build --pull never`.
