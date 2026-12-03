// Cloudflare Worker（D1 バインディング名: DB）
// エンドポイント:
//   GET    /api/posts                     公開投稿の一覧
//   POST   /api/posts                     投稿を作成
//   DELETE /api/posts/:id?authorId=...    自分の投稿を削除
//   GET    /api/users/:id                 個人データを取得
//   PUT    /api/users/:id                 個人データを保存

// GitHub Pages の URL に変えるとより安全です（例: "https://yourname.github.io"）
const ALLOW_ORIGIN = "*";

const cors = {
  "Access-Control-Allow-Origin": ALLOW_ORIGIN,
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors } });
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean); // ["api","posts",id]

    try {
      // ---- 公開投稿 ----
      if (parts[0] === "api" && parts[1] === "posts") {
        if (request.method === "GET" && parts.length === 2) {
          const { results } = await env.DB.prepare(
            "SELECT id, author_id AS authorId, author, title, subject, body, deadline, created_at AS createdAt FROM posts ORDER BY created_at DESC LIMIT 500"
          ).all();
          return json(results);
        }
        if (request.method === "POST" && parts.length === 2) {
          const b = await request.json();
          const post = {
            id: str(b.id, 64) || crypto.randomUUID(),
            authorId: str(b.authorId, 64),
            author: str(b.author, 30) || "匿名",
            title: str(b.title, 100).trim(),
            subject: str(b.subject, 50),
            body: str(b.body, 2000),
            deadline: str(b.deadline, 40) || null,
            createdAt: new Date().toISOString(),
          };
          if (!post.title || !post.authorId) return json({ error: "title と authorId は必須です" }, 400);
          await env.DB.prepare(
            "INSERT INTO posts (id, author_id, author, title, subject, body, deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
          )
            .bind(post.id, post.authorId, post.author, post.title, post.subject, post.body, post.deadline, post.createdAt)
            .run();
          return json(post, 201);
        }
        if (request.method === "DELETE" && parts.length === 3) {
          const authorId = url.searchParams.get("authorId") || "";
          await env.DB.prepare("DELETE FROM posts WHERE id = ? AND author_id = ?").bind(parts[2], authorId).run();
          return new Response(null, { status: 204, headers: cors });
        }
      }

      // ---- 個人データ ----
      if (parts[0] === "api" && parts[1] === "users" && parts.length === 3) {
        const userId = parts[2].slice(0, 64);
        if (request.method === "GET") {
          const row = await env.DB.prepare("SELECT data FROM user_data WHERE user_id = ?").bind(userId).first();
          return json(row ? { data: JSON.parse(row.data) } : null);
        }
        if (request.method === "PUT") {
          const text = await request.text();
          if (text.length > 500_000) return json({ error: "データが大きすぎます" }, 413);
          const { data } = JSON.parse(text);
          await env.DB.prepare(
            "INSERT INTO user_data (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
          )
            .bind(userId, JSON.stringify(data), new Date().toISOString())
            .run();
          return new Response(null, { status: 204, headers: cors });
        }
      }

      return json({ error: "Not found" }, 404);
    } catch (e) {
      return json({ error: String(e.message || e) }, 500);
    }
  },
};
