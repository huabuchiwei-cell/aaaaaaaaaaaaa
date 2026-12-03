-- Cloudflare D1 スキーマ
-- 適用: npx wrangler d1 execute kadai-db --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS posts (
  id          TEXT PRIMARY KEY,
  author_id   TEXT NOT NULL,
  author      TEXT NOT NULL,
  title       TEXT NOT NULL,
  subject     TEXT,
  body        TEXT,
  deadline    TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);

-- 個人データ（時間割・課題・分類・掲示板レイアウト）を JSON で保存
CREATE TABLE IF NOT EXISTS user_data (
  user_id     TEXT PRIMARY KEY,
  data        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
