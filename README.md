# 課題ボード

## ファイル構成

| ファイル | 置き場所 | 役割 |
|---|---|---|
| index.html / style.css / app.js / config.js | GitHub Pages | 画面（フロントエンド） |
| worker.js / wrangler.toml / schema.sql | Cloudflare | API と D1 データベース |

## 1. GitHub Pages で動かす

1. リポジトリに `index.html` `style.css` `app.js` `config.js` を置いて push
2. Settings → Pages → Branch を `main` / `/(root)` にして保存
3. `https://<ユーザー名>.github.io/<リポジトリ名>/` で開く

この段階ではデータはブラウザ内（localStorage）に保存されます。
GitHub Pages は静的ファイルしか置けないため、**他の人との共有は手順2のCloudflare接続後に有効**になります。

## 2. Cloudflare Workers + D1 に接続する（共有モード）

```bash
npm install -g wrangler
wrangler login
wrangler d1 create kadai-db           # 表示された database_id を wrangler.toml に貼る
wrangler d1 execute kadai-db --remote --file=schema.sql
wrangler deploy                       # https://kadai-api.<subdomain>.workers.dev が発行される
```

`config.js` の `API_BASE` に発行された URL を入れて push すれば、投稿が全員に公開されます。
（`worker.js` の `ALLOW_ORIGIN` を GitHub Pages の URL にしておくと安全です）

フロント側も Cloudflare Pages に移す場合は、上の4ファイルをそのまま Pages にデプロイできます。

## 注意

- ログイン機能はなく、ブラウザごとに自動生成されるIDで個人データを区別しています。別の端末では別ユーザーになります。
- 誰でも書き込めるため、学外に公開する場合は認証（Cloudflare Access など）や投稿の削除権限の追加を検討してください。
