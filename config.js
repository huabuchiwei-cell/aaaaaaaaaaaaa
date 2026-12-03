// 動作モードの設定
// API_BASE が空文字 → ブラウザ内保存（localStorage）モード。GitHub Pages だけで動きます。
//   ※このモードでは投稿は「同じブラウザ内」でしか共有されません。
// API_BASE に Cloudflare Worker の URL を入れる → D1 に保存され、全員で共有されます。
//   例: "https://kadai-api.<your-subdomain>.workers.dev"
window.APP_CONFIG = {
  API_BASE: "",
  POLL_SECONDS: 15, // 共有モードで掲示板を自動更新する間隔
};
