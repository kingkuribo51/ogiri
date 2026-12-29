# 誰喜利

Node.js（Render では Node 22+、ローカルは Node 20+）で動作するオンライン大喜利ゲームです。

## ローカル起動
- 依存関係のインストール：`npm.cmd ci`
- お題と模範解答コーパスの取得：`npm.cmd run questions`
  - `prepare.js` が [ちんすこう大喜利](https://chinsukoustudy.com/og-top/og-highpoint/) からお題・秀逸回答（`ai/deck.json`）を生成し、さらに **ちんすこう大喜利**・**大喜利たろう**・**ネタボケライフ**・**ヒトボケ** の4サイトから高評価の模範解答を収集して学習用コーパス（`ai/corpus.json`）を作成します（収集自体は API を使わず無料です）。
- 起動：`npm.cmd start`（デフォルトは TCP 3189 番、`http://127.0.0.1:3189/`）
- テスト：`npm.cmd test`（実機APIテストは `node test.js --live`）

## AI（Gemini API）と模範解答の事前学習
- 環境変数 `GEMINI_API_KEY` を設定すると、`ai.js` が `@google/genai`（Interactions API）経由で Gemini API を呼び出します（デフォルトモデル：`gemini-helium`、変更は `GEMINI_MODEL`）。
- 起動時に `ai/corpus.json` と `extra-examples.json` の全模範解答をメモリに読み込み、出題中のお題だけを除外した全件をシステムプロンプトへ渡して回答させます（Gemini の暗黙的キャッシュを活用）。
- 無料枠などでトークン制限（429 等）に当たった場合は、自動的に偏差値上位 300 件へフォールバックして再試行します。件数を固定したい場合は環境変数 `GEMINI_EXAMPLE_LIMIT` を指定できます。
- 他の大喜利サイトや身内の名ボケを追加したい場合は、`extra-examples.json` に `[{"q":"お題","answers":["ボケ1","ボケ2"]}]` の形式で追記してください。
- ローカルで `GEMINI_API_KEY` 未設定の場合は、従来の Antigravity CLI（`agy.js`）にフォールバックします。

## Render へのデプロイ手順
リポジトリに `render.yaml` を同梱しています。

1. GitHub にプッシュする
2. Render で **New + → Blueprint**（または **Web Service**）を選び、このリポジトリを接続する
   - Build Command: `npm ci && npm run questions`
   - Start Command: `npm start`
   - Health Check Path: `/healthz`
3. Environment Variables に **`GEMINI_API_KEY`**（Google AI Studio で発行した API キー）を設定してデプロイする
   - 招待リンクのベースURLは Render の `RENDER_EXTERNAL_URL` が自動で反映されます（独自ドメイン時は `PUBLIC_ORIGIN` を設定）。

## 遊び方・運用メモ
- 2〜8人で開演できます。ロビーで **AIあり（模範解答＋AI＋みんな）** と **AIなし（模範解答＋みんなのみ・API消費ゼロ）** を切り替えられます。
- AIありモードで API の利用上限（無料枠切れ等）やキーエラーが発生した場合は画面に理由を表示し、席亭は再試行または **「AIなしでこのまま予想へ進む」** を選べます。
- 部屋番号での参加時に「観戦モードで入る」を選ぶと、開演中でも閲覧でき、思いついた回だけ任意で回答・予想に参加できます（最大20人。観戦者が入力中・予想中の間は次フェーズへ進まず待機します）。
- 部屋データはメモリ上に保持されるため、サーバー再起動・Render無料枠の15分無通信スリープで消えます。同時AI生成は最大3件です。
- 公開時は転載条件を確認してください。公開する静的ファイルは `public/` のみで、`ai/` には正解が含まれます。
