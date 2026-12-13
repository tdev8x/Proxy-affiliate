import type { IconName } from "@/components/admin/Icon";

export type Topic = {
  id: string;
  title: string;
  icon: IconName;
  action: string;
  href: string;
  intro: string;
  steps: [string, string][];
  tip: string;
};

export const topics: Topic[] = [
  {
    id: "bat-dau", title: "Bắt đầu nhanh", icon: "guide", action: "Tạo chiến dịch", href: "/admin/campaigns",
    intro: "Tạo một đường dẫn cố định cho bài đăng. Sau này bạn có thể thay sản phẩm đích mà vẫn giữ nguyên đường dẫn đó.",
    steps: [
      ["Tạo chiến dịch", "Mở Chiến dịch → Tạo chiến dịch. Nhập tên “Ưu đãi hè”, đặt slug uu-dai-he, chọn Asia/Ho_Chi_Minh và bật Hoạt động. Lần đầu hãy để trống lịch chạy và thẻ ưa thích."],
      ["Thêm sản phẩm đầu tiên", "Mở Kho liên kết → Tạo liên kết. Chọn chiến dịch trên, nhập nhãn, URL affiliate đầy đủ và nền tảng. Để trống Quốc gia, đặt trọng số 100, giữ Hoạt động rồi lưu."],
      ["Kiểm tra phân phối", "Nếu đã bật chia tách nền tảng trong Cấu hình, vào Nền tảng và kiểm tra nền tảng vừa chọn đang bật với trọng số lớn hơn 0."],
      ["Thử đường dẫn", "Trong Chiến dịch, nhấn biểu tượng sao chép cạnh /r/uu-dai-he. Mở địa chỉ vừa chép bằng trình duyệt, giữ tab hiển thị cho đến khi đến đúng sản phẩm. Vào Nhật ký click và lọc theo chiến dịch để đối chiếu."],
      ["Chia sẻ đúng địa chỉ", "Nút sao chép dùng tên miền HTTPS trong APP_BASE_URL, kể cả khi bạn quản trị qua Tailscale hoặc SSH. Khi chưa cấu hình tên miền HTTPS, nút dùng địa chỉ đang mở. Kiểm tra tên miền và thử /r/uu-dai-he trên thiết bị khác trước khi đăng."],
    ],
    tip: "Dùng Ctrl + K hoặc ⌘ + K để tìm nhanh một trang quản trị. Trên điện thoại, mở menu ở góc trái. Nút mũi tên vòng ở góc phải tải lại dữ liệu.",
  },
  {
    id: "tong-quan", title: "Đọc Dashboard", icon: "overview", action: "Mở Tổng quan", href: "/admin",
    intro: "Chọn 7, 14 hoặc 30 ngày ở Tổng quan. Biểu đồ chia ngày theo giờ Việt Nam, kể cả khi máy chủ chạy theo UTC.",
    steps: [
      ["Phân biệt lượt click với khách", "Lượt click là yêu cầu hợp lệ đã chọn được liên kết. Khách truy cập đếm phiên khách duy nhất. Một khách có thể nhấp nhiều lần hoặc có nhiều phiên khi đổi trình duyệt."],
      ["Hiểu số chuyển hướng", "Chuyển hướng được ghi nhận qua API claim ở chế độ token. Chế độ direct đưa khách thẳng đến đích nên có thể có click mà chỉ số này vẫn bằng 0. Đối soát đơn hàng và hoa hồng tại nền tảng affiliate."],
      ["Đọc tỷ lệ", "Hệ thống chia số chuyển hướng ghi nhận được cho lượt click hợp lệ. Ví dụ 24 lượt xác nhận trên 80 click cho tỷ lệ 30%. Khi chưa tính được tỷ lệ, ô hiển thị dấu gạch ngang."],
      ["Điều tra biến động", "Tìm ngày bất thường trên biểu đồ, xem luồng chuyển hướng và mở Nhật ký click để đối chiếu theo chiến dịch. Danh sách chiến dịch mới chỉ hiển thị những mục gần nhất."],
    ],
    tip: "Nếu kỳ xem dài hơn thời hạn lưu nhật ký, những ngày đầu có thể thiếu dữ liệu. Khi có cảnh báo lỗi kết nối, hãy tải lại trước khi diễn giải số liệu.",
  },
  {
    id: "chien-dich", title: "Chiến dịch và lịch chạy", icon: "campaigns", action: "Mở Chiến dịch", href: "/admin/campaigns",
    intro: "Mỗi chiến dịch tập hợp nhiều đích dưới một URL dạng /r/slug. Tìm chiến dịch theo tên, slug hoặc thẻ.",
    steps: [
      ["Chọn slug lâu dài", "Dùng 1–64 ký tự gồm chữ thường a–z, chữ số và dấu gạch ngang. Slug là duy nhất và cố định sau khi tạo. Muốn có đường dẫn khác, tạo chiến dịch mới rồi thêm các đích cho chiến dịch đó."],
      ["Đặt lịch", "Nhập múi giờ hợp lệ như Asia/Ho_Chi_Minh. Hai trường bắt đầu và kết thúc trên biểu mẫu dùng giờ Việt Nam. Bỏ trống đầu nào thì lịch không bị giới hạn ở đầu đó. Kiểm tra giờ kết thúc sau giờ bắt đầu."],
      ["Chọn nhóm sản phẩm", "Nhập tối đa 32 thẻ ưa thích, cách nhau bằng dấu phẩy. Ví dụ với he, bien, chỉ đích có ít nhất một thẻ trùng mới đủ điều kiện. Để trống nếu muốn xét tất cả liên kết."],
      ["Chọn URL fallback", "Dùng URL http hoặc https đầy đủ tới trang thay thế khi ngoài lịch hoặc hết đích hợp lệ. Tránh trỏ lại chính /r/slug để không tạo vòng lặp."],
      ["Tạm dừng và mở lại", "Dùng công tắc Hoạt động trên danh sách. Chiến dịch tắt hoặc slug không tồn tại sẽ đi theo dự phòng toàn cục. Khi bật lại, lịch và các điều kiện liên kết vẫn áp dụng."],
    ],
    tip: "Khi kết thúc một đợt ưu đãi và muốn khách đến trang dự phòng riêng, hãy đặt thời điểm kết thúc và giữ chiến dịch hoạt động.",
  },
  {
    id: "lien-ket", title: "Kho liên kết", icon: "links", action: "Mở Kho liên kết", href: "/admin/links",
    intro: "Lọc theo chiến dịch trước khi tạo hoặc sửa đích. Giữ nguyên các tham số theo dõi do nền tảng cung cấp.",
    steps: [
      ["Nhập thông tin đích", "Chọn chiến dịch, nhãn dễ nhận biết, URL đích đầy đủ và đúng nền tảng. Mỗi URL chỉ nên xuất hiện một lần trong một chiến dịch. Nếu gặp lỗi trùng, kiểm tra cả liên kết đã lưu trữ."],
      ["Đặt trọng số", "Nhập số nguyên từ 0 đến 10.000. Giá trị 0 loại đích khỏi lượt chọn. Hai đích đủ điều kiện có trọng số 75 và 25 sẽ có xác suất tương ứng 75% và 25% khi cùng tham gia một lần chọn."],
      ["Phân loại và gắn thẻ", "Dùng Hub cho trang tập hợp sản phẩm và Deal cho ưu đãi cụ thể. Vai trò mô tả loại đích. Gắn thẻ cách nhau bằng dấu phẩy để khớp thẻ ưa thích của chiến dịch."],
      ["Gán thị trường", "Nhập mã hai chữ cái như VN, SG hoặc để trống cho đích dùng chung. Cấu hình → Định tuyến quyết định khi nào áp dụng quốc gia."],
      ["Tạm ngưng hoặc lưu trữ", "Tắt Hoạt động để dừng ngắn hạn. Chọn Lưu trữ để loại đích khỏi phân phối nhưng giữ lịch sử. Khi chọn Khôi phục, kiểm tra lại công tắc và trọng số trước khi chạy."],
    ],
    tip: "Khi đổi ưu đãi, thêm đích mới và thử trước khi dừng đích cũ. Không thay slug đã chia sẻ trên bài đăng.",
  },
  {
    id: "nen-tang", title: "Nền tảng và trọng số", icon: "platforms", action: "Mở Nền tảng", href: "/admin/settings/platforms",
    intro: "Chọn cách phân bổ lưu lượng giữa Shopee, Lazada, TikTok Shop và nhóm Khác. Công tắc chia tách nằm trong Cấu hình → Định tuyến.",
    steps: [
      ["Khi tắt chia tách", "Hệ thống chọn trực tiếp theo trọng số liên kết. Cấu hình trọng số và công tắc ở trang Nền tảng không chi phối lượt chọn này. Muốn dừng một đích, hãy tắt ngay trong Kho liên kết."],
      ["Khi bật chia tách", "Bật các nền tảng cần dùng và lưu trọng số dương cho từng nền tảng. Hệ thống chỉ xét nền tảng đang bật, có trọng số dương và có đích đủ điều kiện. Sau đó mới chọn đích trong nền tảng thắng."],
      ["Thử tỷ lệ 70/30", "Đặt Shopee 70, Lazada 30. Nếu Shopee có hai đích ngang trọng số và Lazada có một, xác suất ban đầu của ba đích là 35%, 35% và 30%. Mẫu nhỏ có thể khác tỷ lệ này."],
      ["Kiểm tra khi thiếu lưu lượng", "Xem cảnh báo trên trang Nền tảng. Kiểm tra liên kết hoạt động, thẻ, lịch và quốc gia của từng nhóm. Nếu không nhóm nào hợp lệ, yêu cầu đi theo đường dự phòng."],
    ],
    tip: "Đích gần đây của cùng một phiên có thể bị bỏ qua khi vẫn còn lựa chọn khác. Hãy xem nhiều phiên trước khi điều chỉnh tỷ lệ.",
  },
  {
    id: "quoc-gia", title: "Định tuyến quốc gia", icon: "redirect", action: "Mở Định tuyến", href: "/admin/settings#rotator",
    intro: "Geo Routing dùng mã quốc gia của khách và trường Quốc gia trên từng liên kết. Hãy cấu hình proxy tin cậy cung cấp CF-IPCountry trước khi bật.",
    steps: [
      ["Chuẩn bị dữ liệu", "Trong một chiến dịch, tạo đích A có mã VN, B có mã SG và C để trống. Bật cả ba với trọng số dương. Vào Cấu hình → Định tuyến và chọn chế độ."],
      ["Tắt", "Cả A, B và C đều có thể được chọn nếu thỏa các điều kiện khác. Quốc gia của khách không ảnh hưởng đến kết quả."],
      ["Ưu tiên nội địa", "Khách ở Việt Nam được xét A. Nếu A không đủ điều kiện, hệ thống xét C. Khách chưa rõ quốc gia cũng chỉ được xét nhóm dùng chung."],
      ["Bắt buộc nội địa", "Khách ở Việt Nam chỉ được xét A. Nếu thiếu mã quốc gia hoặc thiếu đích khớp, hệ thống dùng phương án dự phòng, kể cả khi C đang bật."],
      ["Lưu và kiểm tra", "Nhấn Lưu thay đổi. Tra quốc gia và đích nhận được trong Nhật ký click. Khi vào trực tiếp bằng localhost qua SSH, yêu cầu thường thiếu thông tin quốc gia."],
    ],
    tip: "Giữ một liên kết dùng chung khi ưu tiên nội địa. Trong chế độ bắt buộc, chuẩn bị URL fallback riêng cho chiến dịch.",
  },
  {
    id: "chuyen-tiep", title: "Trang chuyển tiếp và token", icon: "click", action: "Mở Trang chuyển tiếp", href: "/admin/settings#interstitial",
    intro: "Tùy chỉnh những gì khách thấy trong lúc chờ chuyển hướng. Các trường thời gian dùng hai đơn vị khác nhau.",
    steps: [
      ["Đặt lời nhắn và độ trễ", "Nhập nội dung ngắn, tối đa 4.000 ký tự. Độ trễ từ 0 đến 10.000 mili giây. Ví dụ 1.800 ms tương đương 1,8 giây. Nhấn Lưu thay đổi."],
      ["Kiểm tra khi ẩn tab", "Đặt thời gian chờ từ 1 đến 300 giây. Khi khách đổi tab, bộ đếm tạm dừng. Quay lại trước ngưỡng để tiếp tục đếm. Sau ngưỡng, khách cần chủ động bấm tiếp tục."],
      ["Phân biệt direct và token", "Quản trị máy chủ chọn INTERSTITIAL_RENDER_MODE trong .env và tạo lại dịch vụ app khi đổi. Direct có sẵn URL đích. Token yêu cầu trình duyệt gửi mã một lần tới API claim để lấy đích."],
      ["Cài thời hạn và trang cảm ơn", "Ở mục Token, chọn thời hạn 30–600 giây. Mã vẫn có thể hết hạn khi ẩn tab. Đặt thời hạn đủ cho độ trễ và thời gian chờ. Khi xác nhận thất bại, khách có thể được đưa đến trang cảm ơn."],
      ["Chọn đích dự phòng", "Đặt URL dự phòng toàn cục cho trường hợp không có dự phòng chiến dịch phù hợp. Đây là URL đầy đủ. HTML trang cảm ơn là nội dung riêng của luồng xác nhận."],
    ],
    tip: "Token liên kết dành cho khách truy cập. Setup Token chỉ dùng để tạo quản trị viên đầu tiên. Không đưa mã thiết lập vào nội dung trang.",
  },
  {
    id: "nhat-ky", title: "Nhật ký click và phiên khách", icon: "logs", action: "Mở Nhật ký click", href: "/admin/logs",
    intro: "Dùng nhật ký để kiểm tra từng sự kiện và trang Khách truy cập để xem hoạt động của một phiên.",
    steps: [
      ["Khoanh vùng sự kiện", "Chọn 1, 7 hoặc 30 ngày, sau đó chọn chiến dịch và trạng thái hợp lệ. Lọc thêm bằng mã quốc gia như VN, lý do từ chối hoặc tiền tố ID. Nếu không tìm thấy, bỏ bớt bộ lọc và mở rộng khoảng thời gian."],
      ["Đọc lý do từ chối", "RATE_LIMIT cho biết đã vượt giới hạn. OUT_OF_WINDOW liên quan lịch chạy. BOT_UA và BOT_HEADERS liên quan đến nhận diện yêu cầu. Một số yêu cầu bị chặn sớm chỉ làm tăng bộ đếm tổng hợp."],
      ["Tra phiên khách", "Mở Khách truy cập và chọn kỳ tương ứng. So sánh ID phiên, số click, lần đầu, lần gần nhất và liên kết đã nhận. Mã băm giúp đối chiếu phiên mà không hiển thị cookie gốc."],
      ["Kiểm tra lặp đích", "Trong Cấu hình → Lưu lượng, đặt kích thước bộ khử trùng lặp từ 1 đến 50 liên kết gần nhất. Hệ thống ưu tiên đích chưa gặp trong nhóm đã chọn. Nếu tất cả đều đã gặp, hệ thống dùng lại nhóm đó."],
    ],
    tip: "Một người có thể có nhiều phiên. Khi so sánh lượng khách với click, hãy dùng cùng khoảng thời gian và kiểm tra xem dữ liệu cũ đã được dọn chưa.",
  },
  {
    id: "chong-bot", title: "Chống bot và giới hạn IP", icon: "security", action: "Mở Chống bot", href: "/admin/security",
    intro: "Trang Chống bot hiển thị bộ đếm theo IP đã che. Các ngưỡng và danh sách chặn nằm ở Cấu hình → Lưu lượng.",
    steps: [
      ["Đặt ngưỡng", "Chọn từ 1 đến 1.000 lượt mỗi phút và 1 đến 100.000 lượt mỗi ngày cho mỗi IP. Nhấn Lưu thay đổi. Xem riêng hai cửa sổ vì một IP có thể vượt ngưỡng ngày dù chưa chạm ngưỡng phút."],
      ["Quản lý User-Agent", "Mỗi dòng nhập một đoạn nhận diện cần chặn. Hệ thống tìm chuỗi con, không phân biệt chữ hoa và chữ thường. Tránh từ quá chung có thể chặn nhầm trình duyệt hợp lệ. Tổng danh sách tối đa 20.000 ký tự."],
      ["Xử lý chặn nhầm", "Tại Chống bot, đối chiếu IP đã che, cửa sổ, số đếm và ngưỡng. Chọn Gỡ chặn trên đúng hàng rồi xác nhận. Kiểm tra cửa sổ còn lại nếu khách vẫn gặp giới hạn."],
      ["Đặt lại toàn bộ bộ đếm IP", "Xóa bộ đếm IP ảnh hưởng mọi khách. Chỉ dùng khi đã kiểm tra phạm vi. Thao tác này giữ nguyên nhật ký click và bộ đếm từ chối claim. Nếu còn bộ đếm, hệ thống sẽ báo."],
    ],
    tip: "Nếu nhiều khách cùng bị giới hạn, hãy kiểm tra proxy chuyển đúng IP khách trước khi tăng ngưỡng. Các mạng dùng chung IP cũng có thể tạo lưu lượng tập trung.",
  },
  {
    id: "an-toan", title: "Cấu hình và chế độ an toàn", icon: "settings", action: "Mở Cấu hình", href: "/admin/settings",
    intro: "Dùng chế độ an toàn khi bảo trì hoặc khi phát hiện đích sai trên nhiều chiến dịch. Nếu sự cố chỉ ở một liên kết, hãy tạm tắt riêng liên kết đó.",
    steps: [
      ["Chuẩn bị trang thay thế", "Điền HTML trang chế độ an toàn, ghi rõ thời gian dự kiến hoạt động lại và lưu. HTML trang an toàn và trang cảm ơn có thể được phục vụ nguyên văn. Chỉ dùng nội dung do bạn kiểm duyệt."],
      ["Đặt hạn", "Nhập mốc Unix tính bằng giây. Đặt 0 nếu chỉ muốn bật và tắt thủ công. Đây là thời điểm tuyệt đối, vì vậy nhập 3600 sẽ không tạo khoảng chờ một giờ. Khi sửa mốc, nhấn Lưu thời hạn."],
      ["Bật và xác minh", "Công tắc chế độ an toàn lưu riêng. Bật công tắc, xem trạng thái và thời gian còn lại. Mở một đường dẫn chiến dịch để kiểm tra trang thay thế. Khi hoàn tất, tắt và thử lại đường dẫn."],
      ["Lưu cấu hình thường", "Dùng các mục ở đầu trang để chuyển nhóm. Nhấn Lưu thay đổi cho các trường đã sửa hoặc Hoàn tác để bỏ chỉnh sửa chưa lưu. Kiểm tra thông báo lỗi tại từng trường trước khi rời trang."],
    ],
    tip: "Nếu thay đổi chưa xuất hiện ngay, đợi khoảng 10 giây hoặc dùng Đồng bộ Cấu hình ngay trong Bảo trì. Kiểm tra Lịch sử quản trị để biết ai đã chỉnh sửa.",
  },
  {
    id: "bao-tri", title: "Bảo trì và lưu trữ dữ liệu", icon: "database", action: "Mở Bảo trì", href: "/admin/settings#maintenance",
    intro: "Tác vụ này tổng hợp nhật ký theo ngày UTC rồi dọn bản ghi chi tiết đã quá hạn. Hãy sao lưu PostgreSQL trước khi áp dụng.",
    steps: [
      ["Đọc chính sách lưu", "CLICK_LOG_RETENTION_DAYS trong môi trường máy chủ quy định số ngày giữ nhật ký. Mặc định Docker là 30 ngày. Việc giảm thời hạn sẽ làm tăng số bản ghi có thể bị xóa trong lần chạy kế tiếp."],
      ["Xem trước", "Mở Cấu hình → Bảo trì → Lưu trữ nhật ký và nhấn Xem trước. Kiểm tra khoảng ngày, số dòng DailyStat sẽ ghi, số ngày cần xóa và các ngày bị bỏ qua. Dừng lại nếu phạm vi khác dự kiến."],
      ["Áp dụng", "Nhấn Áp dụng và đọc hộp xác nhận. Hệ thống ghi DailyStat trước, rồi chỉ xóa ClickLog quá hạn thuộc các ngày đã gộp. Kiểm tra kết quả trả về và lịch sử thao tác."],
      ["Phân biệt mốc ngày", "Bảo trì gộp theo UTC, trong khi Tổng quan hiển thị ngày theo giờ Việt Nam. Các sự kiện gần nửa đêm có thể thuộc hai ngày khác nhau giữa hai cách tính."],
    ],
    tip: "Cửa sổ gộp tối đa 400 ngày. Nếu có cảnh báo về ngày cũ chưa gộp, giữ bản sao lưu và kiểm tra cùng người vận hành. Dữ liệu tổng hợp không thay thế được từng dòng nhật ký đã xóa.",
  },
  {
    id: "lich-su", title: "Lịch sử quản trị", icon: "audit", action: "Mở Lịch sử quản trị", href: "/admin/audit",
    intro: "Dùng lịch sử để truy vết một lần chỉnh sửa chiến dịch, liên kết, cài đặt hoặc nội dung thông báo.",
    steps: [
      ["Chọn phạm vi", "Chọn khoảng thời gian bao gồm thời điểm nghi ngờ. Lọc theo loại đối tượng và hành động. Nếu chưa thấy kết quả, gỡ bộ lọc hành động trước."],
      ["Thu hẹp theo đối tượng", "Nhập ID đối tượng hoặc email người thực hiện. Dùng đúng ID của bản ghi cần tra cứu, tránh nhầm với slug chiến dịch hoặc mã phiên khách."],
      ["Đối chiếu thay đổi", "So sánh giá trị trước và sau với thời điểm số liệu thay đổi. Để khôi phục một thiết lập, vào đúng trang chức năng, nhập lại giá trị đã kiểm chứng rồi lưu."],
    ],
    tip: "Sau khi sửa, kiểm tra bản ghi mới và thử lại đường dẫn. Lịch sử quản trị dùng để tra cứu và không tự hoàn tác thay đổi.",
  },
  {
    id: "thong-bao", title: "Soạn và xuất bản thông báo", icon: "changelog", action: "Mở Thông báo", href: "/admin/changelog",
    intro: "Chuẩn bị thông báo bảo trì hoặc cập nhật dịch vụ. Trang hiển thị tối đa 100 bản ghi mới nhất.",
    steps: [
      ["Soạn bản nháp", "Chọn Tạo thông báo, nhập tiêu đề và nội dung HTML. Nêu rõ thời gian theo giờ Việt Nam, dịch vụ bị ảnh hưởng và hành động người dùng cần thực hiện."],
      ["Kiểm tra nội dung", "Đọc phần xem trước dạng văn bản. HTML được làm sạch khi lưu nên hãy mở lại bản đã lưu để kiểm tra liên kết và nội dung."],
      ["Quản lý trạng thái", "Chọn Xuất bản khi nội dung đã sẵn sàng. Dùng Gỡ xuất bản để đưa thông báo về bản nháp, sửa rồi xuất bản lại nếu cần. Xóa là thao tác vĩnh viễn và cần xác nhận."],
    ],
    tip: "Đăng thông báo bảo trì không tự bật chế độ an toàn. Nếu cần dừng chuyển hướng, hãy thao tác riêng trong Cấu hình.",
  },
  {
    id: "su-co", title: "Xử lý sự cố", icon: "refresh", action: "Tra nhật ký", href: "/admin/logs",
    intro: "Trước khi thay đổi cài đặt, ghi lại đường dẫn, thời điểm thử, quốc gia dự kiến và kết quả thực tế. Thử từng thay đổi riêng.",
    steps: [
      ["Luôn vào trang dự phòng", "Kiểm tra đúng slug, Hoạt động và lịch. Xem liên kết đã lưu trữ chưa, trọng số có lớn hơn 0 và thẻ có khớp không. Sau đó kiểm tra quốc gia và chia tách nền tảng."],
      ["Không tự chuyển khi quay lại tab", "Bấm tiếp tục nếu đã quá thời gian chờ. Nếu mã liên kết đã hết hạn, mở lại đường dẫn chiến dịch gốc để bắt đầu lượt mới. Không dùng lại URL claim cũ."],
      ["Có click nhưng không có chuyển hướng", "Kiểm tra ứng dụng có chạy direct hay không. Nếu đang chạy token, kiểm tra thời hạn, việc khách đóng tab và kết quả xác nhận. Xem nhật ký cùng khoảng thời gian."],
      ["Không mở được từ máy khác", "Nếu URL chứa localhost, 127.0.0.1 hoặc cổng đường hầm SSH, chỉ máy đang kết nối mới dùng được. Kiểm tra tên miền HTTPS và đường dẫn /r/slug. Giữ vùng quản trị trong phạm vi truy cập được phép."],
      ["Không lưu được thay đổi", "Kiểm tra lỗi tại trường nhập và quyền tài khoản. Nếu phiên hết hạn, đăng nhập lại và kiểm tra trạng thái trước khi gửi lại. Khi kết thúc công việc, dùng nút Đăng xuất cạnh tài khoản."],
    ],
    tip: "Trang /setup chỉ mở khi chưa có tài khoản quản trị và có tệp setup-token. Người dùng đã có tài khoản đăng nhập tại /login. Không gửi mật khẩu, cookie, token hoặc tệp .env khi nhờ hỗ trợ.",
  },
];
