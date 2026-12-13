# Bảo mật Proxy Affiliate

## Báo cáo riêng tư

Nếu phát hiện lỗ hổng, hãy dùng **Report a vulnerability** trong thẻ **Security** trên GitHub khi tính năng này được bật. Nếu chưa có kênh báo cáo riêng, liên hệ [TDev Team](https://tdev.ovh) để thống nhất cách gửi thông tin trước khi chia sẻ chi tiết.

Ghi rõ phiên bản hoặc mã commit, môi trường chạy, các bước tái hiện trên dữ liệu thử, kết quả quan sát và phạm vi ảnh hưởng. Không đăng công khai thông tin giúp truy cập hệ thống, URL chứa token hoặc dữ liệu khách truy cập.

## Khi vận hành

- Bảo vệ `.env`, `runtime/web/setup-token` và các bản sao lưu. Tránh chia sẻ đầu ra đầy đủ của `docker compose config` hoặc `docker inspect`.
- Tạo OWNER qua SSH hoặc HTTPS. Nếu token bị lộ trước khi thiết lập, ngừng cho phép truy cập web, kiểm tra tài khoản đã tồn tại chưa và thay token trước khi mở lại.
- Giữ PostgreSQL và Redis trong mạng riêng. Chỉ mở giao diện quản trị và `/api/health` cho người vận hành.
- Đặt nguồn tin cậy cho IP và quốc gia ở reverse proxy. Kiểm tra cả trường hợp không nhận được mã quốc gia.
- Tách môi trường kiểm thử khỏi dữ liệu thật. Kiểm tra khả năng khôi phục trước khi áp dụng migration.

Xem [hướng dẫn Docker](docker/README.md) để biết đường dẫn, cổng và lệnh sao lưu.
