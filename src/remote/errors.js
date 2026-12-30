"use strict";
// Refusals of a remote project: a stable code, and a sentence that is shown as it is in the editor, the CLI and to agents.

const TEXT = {
  REMOTE_CODE_INVALID: "Mã kết nối không đúng dạng. Hãy sao chép lại cả dòng mã.",
  REMOTE_CODE: "Mã kết nối không còn đúng. Hãy xin mã mới từ máy giữ project.",
  REMOTE_OFFLINE: "Không kết nối được. Máy giữ project có thể đã tắt hoặc ngừng chia sẻ.",
  REMOTE_UNSURE: "Mất kết nối khi đang lưu, chưa rõ đã lưu hay chưa. Hãy tải lại để kiểm tra trước khi lưu lần nữa.",
  REMOTE_UPDATE_HERE: "Máy này đang dùng na-hook cũ hơn máy giữ project. Hãy cập nhật na-hook trên máy này.",
  REMOTE_UPDATE_THERE: "Máy giữ project đang dùng na-hook cũ hơn. Hãy cập nhật na-hook trên máy đó.",
  REMOTE_TOO_LARGE: "Lần lưu này quá lớn (tối đa 1 MiB). Hãy chia nhỏ ra.",
  REMOTE_BAD_REQUEST: "Máy giữ project không nhận yêu cầu này.",
  REMOTE_UNKNOWN: "Project từ xa này không có trong danh sách.",
  SHARE_PORT: "Cổng đang bận. Có thể project này đang được chia sẻ ở cửa sổ khác; nếu không phải, hãy đổi mã để dùng cổng khác.",
  SHARE_NO_NETWORK: "Máy này chưa vào mạng nào. Hãy kết nối Wi-Fi hoặc chọn cách qua Internet.",
  SHARE_ADDRESS: "Địa chỉ phải bắt đầu bằng https:// hoặc http://.",
  TUNNEL_MISSING: "Máy này chưa có cloudflared.",
  TUNNEL_CONFIG: "cloudflared trên máy này đã có file cấu hình riêng nên không mở được địa chỉ tạm.",
  TUNNEL_FAILED: "Cloudflare chưa mở được địa chỉ.",
  TUNNEL_NOT_PUBLISHED: "Cloudflare đã nhận kết nối nhưng chưa công bố địa chỉ. Hãy thử lại sau ít phút, hoặc dùng ngrok.",
  TUNNEL_INSTALL: "Không cài được cloudflared.",
};

class RemoteError extends Error {
  constructor(code, detail) {
    super((TEXT[code] || code) + (detail ? " (" + detail + ")" : ""));
    this.code = code;
  }
}

module.exports = { RemoteError };
