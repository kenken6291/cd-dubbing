# 💿 CDダビング工房 v1.1.3 — セットアップ手順書

CDのダビング依頼・曲目/音源/ジャケット/特典映像の管理、家族・友人への限定公開、LINE共有ができるWebアプリです。

---

## 1. システム全体構成図

```
┌──────────────────────────── ブラウザ（GitHub Pages） ────────────────────────────┐
│  index.html / style.css / app.js / config.js                                      │
│   ├─ 会員UI（登録・仮PW・初回PW変更・再発行・👁️表示切替）                          │
│   ├─ ダビング依頼エディタ（曲目・レーベルメモ・ジャケット・音源・Earth Studio映像）   │
│   ├─ 公開管理（非公開/限定公開・メンバー追加解除・LINEで送る・リンクコピー）          │
│   ├─ Web Speech API 音声入力（continuous + 自動再開 + 8秒無音で区切り）              │
│   ├─ Gemini TTS 読み上げ（メタ発言フィルタ → PCM→WAV再生／失敗時ブラウザ音声）       │
│   └─ モック動作モード（GAS URL未設定時：localStorageで全機能を再現）                 │
└───────────────┬───────────────────────────────────────┬──────────────────────────┘
                │ POST (text/plain JSON)                 │ 直接呼び出し（任意）
                ▼                                        ▼
┌──────── Google Apps Script（Code.gs） ────────┐   ┌──────── Gemini API ────────┐
│ 認証 / プロジェクトCRUD / 権限 / アップロード   │──▶│ テキスト生成（4モード）     │
│ Gemini プロキシ（KEY_1→2→3 自動フォールバック） │   │ thinkingConfig.thinkingLevel│
└──────┬───────────────────────┬─────────────────┘   │ Gemini TTS                  │
       ▼                       ▼                     └────────────────────────────┘
┌─ スプレッドシート ─┐   ┌──── Google Drive ────┐
│ Users / Sessions   │   │ CDダビング工房_データ/ │
│ Projects           │   │  └ {プロジェクトID}/   │
│ Permissions / Logs │   │     ├ audio/          │
└────────────────────┘   │     ├ jacket/         │
                         │     └ video/（Earth Studio）│
                         └──────────────────────┘
```

### ファイル一覧

| ファイル | 役割 |
|---|---|
| `index.html` | 画面構成（認証・PW変更・メイン・公開管理・AIサポート・ガイド・設定） |
| `style.css` | デザイン（大きめ文字・シニア配慮・レスポンシブ） |
| `app.js` | 全ロジック（API通信・モック・Gemini・TTS・音声入力・共有） |
| `config.js` | **設定ファイル**（GAS URL、バージョン、モデルID、APIキー等） |
| `gas/Code.gs` | GASバックエンド（シート自動初期化を含む完全版） |

---

## 2. まずはモックで試す（1分）

1. フォルダ内で `python3 -m http.server` などを起動し `http://localhost:8000` を開く
   （`index.html` をダブルクリックでも大半は動きますが、音声入力はhttps/localhostが必要です）
2. ヘッダーに「モック動作中」と出ていればOK。会員登録→仮パスワード→PW変更→CD作成まで試せます
3. 限定公開を試すには、ログアウトして別メールで2人目を登録 → 1人目でその人を公開先に追加

---

## 3. GASのデプロイ手順

1. Googleドライブで **新しいスプレッドシート** を作成（名前例：`CDダビング工房_DB`）
2. メニュー **拡張機能 → Apps Script** を開く
3. `Code.gs` の中身を全て消し、`gas/Code.gs` を貼り付けて保存
4. 関数選択で **`setup`** を選び ▶実行 → 権限を承認（シート5枚と Drive フォルダが自動作成されます）
5. **プロジェクトの設定（⚙️）→ スクリプト プロパティ** に必要に応じて追加

   | キー | 内容 |
   |---|---|
   | `GEMINI_API_KEY_1` / `_2` / `_3` | Gemini APIキー（GAS経由でAIを使う場合・推奨） |
   | `APP_NAME` | メール件名のアプリ名（省略可） |
   | `APP_URL` | 公開URL（メール本文に記載。例：`https://kenken6291.github.io/cd-dubbing/`） |
   | `SHOW_RESET_PW_ON_SCREEN` | `true` でPW再発行時も画面に表示（既定はメールのみ） |
   | `FILE_LINK_SHARING` | `false` にするとアップロードファイルをリンク共有にしない |
   | `DRIVE_FOLDER_ID` | 既存フォルダを使う場合（未設定なら自動作成） |

6. 右上 **デプロイ → 新しいデプロイ → 種類：ウェブアプリ**
   - 実行ユーザー：**自分**
   - アクセスできるユーザー：**全員**
7. 表示された `https://script.google.com/macros/s/……/exec` をコピー
8. `config.js` の `GAS_WEB_APP_URL` に貼り付け

> コードを修正したら **デプロイを管理 → 編集 → バージョン：新バージョン** で更新（URLはそのまま）。

---

## 4. GitHub Pagesへの公開

1. GitHubで新規リポジトリ（例：`cd-dubbing`）を作成
2. `index.html` `style.css` `app.js` `config.js` をルートにアップロード（`gas/` は置いても置かなくても可）
3. **Settings → Pages → Source：Deploy from a branch / main / (root)** → Save
4. 数分後 `https://kenken6291.github.io/cd-dubbing/` で公開
5. ⚠️ `config.js` に **APIキーを書いてコミットしない** でください（公開リポジトリから漏れます）

---

## 5. Gemini APIキーの設定

[Google AI Studio](https://aistudio.google.com/apikey) でキーを発行（最大3つ）。設定方法は2通り：

| 方式 | 設定場所 | おすすめ |
|---|---|---|
| **GAS経由**（`GEMINI_ROUTE: 'gas'`） | スクリプトプロパティ `GEMINI_API_KEY_1〜3` | ✅ 公開運用。キーがブラウザに出ない |
| ブラウザ直接 | 画面右上 ⚙️設定（端末のローカルストレージに保存） | 個人テスト・モック用 |

- 429（上限）/403/5xx が返ると **第1→第2→第3** へ自動で切替。ヘッダーの 🔑 に「キー2で稼働中（切替済）」のように表示されます
- 指定モデルが存在しない(404)ときは `FALLBACK_MODEL`（既定 `gemini-3.8-flash`）で自動再試行
- 思考レベル非対応モデルで400が出た場合は `thinkingConfig` を外して自動再試行

### モデル・思考レベル
`config.js` の `MODELS` で4モードと実モデルIDを対応付けます。

| モード | 既定モデルID | 使われ方 |
|---|---|---|
| 自動モード | タスクで自動選択 | チャット→Hydrogen／曲順分析→Neon／複雑作業→Carbon |
| 日々の暮らしをサポート | `gemini-4-hydrogen` | 短く簡潔に |
| 詳細な分析（New） | `gemini-4-neon` | 理由・比較・整理 |
| コードと複雑な作業 | `gemini-4-carbon` | 手順分解・JSON |

※ Gemini 4 系のモデルIDは提供状況に合わせて `config.js` を書き換えてください。思考レベル（低/中/高）は `generationConfig.thinkingConfig.thinkingLevel` に `low / medium / high` として送られます。

---

## 6. Google Drive 素材の連携

- **アップロード**：画面の「📤 Driveへアップロード」→ GAS経由で `CDダビング工房_データ/{プロジェクトID}/{audio|jacket|video}/` に保存
  - 上限は `config.js` の `MAX_UPLOAD_MB`（既定25MB。GASの受信制限のため）
- **大きなファイル**：Driveに直接アップ →「共有 → リンクを知っている全員（閲覧者）」→ リンクを画面に貼り付けて登録
- ファイルは「リンクを知っている人が閲覧可」になります。リンク自体はアプリ内で**公開先に指定した会員にしか表示されません**が、URLを他人に転送すれば見られる点にご注意ください

## 7. Google Earth Studio 素材の連携

1. [Earth Studio](https://earth.google.com/studio/) でズーム演出を作成 → **Render** で MP4 書き出し
   （連番JPEGで書き出した場合は、動画編集ソフトやFFmpegでMP4化：`ffmpeg -framerate 30 -i frame_%03d.jpeg -pix_fmt yuv420p out.mp4`）
2. CD編集画面の「🌏 特典映像・思い出ムービー」から
   - 25MB以下 → 「動画をDriveへアップロード」
   - それ以上 → Driveに入れて共有リンクを登録（YouTube限定公開リンクも可）
3. トップのオープニング映像にしたい場合は `config.js` の `OPENING_VIDEO_URL` にDrive共有リンク等を設定
4. ⚠️ Earth Studio の映像には Google の帰属表示（クレジット）が必要です。書き出し時のクレジットを消さないでください

---

## 7.5 📀 CD取り込み・コピー機能（v1.1.0）

ブラウザはCDドライブを直接操作できないため、**ブラウザ（読み込み・変換）＋ PC用ツール（書き込み）** の2段構えです。

| 手順 | Windows | Mac |
|---|---|---|
| ① CDを読み込む | Windows Media Player で「CDの取り込み」（形式：**WAV**）→ 取り込んだフォルダをアプリで選択 | CDをそのままアプリで選択（中身のAIFFを直接読み込み） |
| ② 共有 | 「曲目リストに反映」「MP3にしてDriveへ保存」 | 同左 |
| ③ CD-Rに書き込む | アプリで「書き込み用WAVを作る」→ `tools/cd-burn.bat` をダブルクリック | `bash cd-burn.command` →「2」 |
| CD→CD直接コピー | （①→③の流れで行います） | `bash cd-burn.command` →「1」 |

- **書き込み用WAV**：どの音源（WAV/AIFF/MP3/FLAC/M4A）でも、ブラウザ内でCD規格（44.1kHz/16bit/ステレオ）に変換し「01 曲名.wav」で保存
- **Windowsツール**（`cd-burn.bat` + `cd-burn.ps1` v1.1.3）：Windows標準のIMAPI2で音楽CD（CD-DA）として書き込み・ファイナライズ・自動取り出し。枚数指定で連続作成
- **Macツール**（`cd-burn.command`）：macOS標準の `drutil burn -audio` を使用
- **Driveの音源からCDを作る**：公開先の家族も「このCDのDrive音源を読み込む」→ WAV作成 → 書き込みでCDが作れます（GASは、そのCDに登録された音源だけを返します）
- 80分超・99曲超は警告。コピーガード付きCDの回避機能はありません（私的複製でも違法になるため）

## 8. 主な仕様メモ

- **デフォルト非公開**：保存時は必ず `private`。限定公開＋公開先メンバー登録で初めて相手の「家族・友人から共有」に表示
- **共有リンク**：`?p=プロジェクトID`。開いた人はログイン後、権限があれば自動で開きます
- **LINEで送る**：`https://line.me/R/msg/text/?{メッセージ+URL}` を自動生成
- **認証**：パスワードはソルト付きSHA-256（ストレッチ）で保存、5回失敗で15分ロック、セッション7日
- **TTSメタ発言対策**：①システムプロンプトで本文のみ出力を指示 ②「承知しました」「以下の文章を読み上げます」「〜で読み上げてください」等の行・前置き・演出括弧を除去してから音声化
- **音声入力**：`continuous=true` / `interimResults=true`、ブラウザ側で切れても停止ボタンまで自動再開、`SPEECH_SILENCE_SECONDS`（既定8秒）無音で区切り

---

## 9. トラブルシューティング

| 症状 | 対処 |
|---|---|
| 「通信エラー」 | GASのデプロイで「アクセス：全員」になっているか、URL末尾が `/exec` か確認 |
| 仮パスワードのメールが来ない | 迷惑メール確認。GASの1日メール上限超過時も画面表示で登録できます |
| AIが「すべてのAPIキーで失敗」 | キーの有効性、モデルIDを確認（⚙️ → AI接続テスト） |
| 🎤が反応しない | Chrome/Edge/Safariで、https または localhost で開く。マイク許可を確認 |
| Driveの画像/動画が表示されない | ファイルの共有が「リンクを知っている全員」になっているか確認 |
