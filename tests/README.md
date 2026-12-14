# テスト

各アプリを実際の Chrome で操作して確かめるテストです。テスト用のブラウザ操作ライブラリ(Playwright)はアプリには含まれず、アプリの通信の有無にも影響しません。

## 準備

Google Chrome をインストールしておきます。初回だけ、このフォルダで依存パッケージを入れます。

```sh
cd tests
npm install --ignore-scripts
```

## 実行

```sh
npm test                      # すべて実行
node run-all.mjs markdown     # ファイル名に markdown を含むテストだけ実行
node markdown-outline.test.mjs  # 1つだけ実行して詳細を見る
```

テストはアプリの HTML をそのまま読み込み、内部の関数を呼べるように起動直前だけフックを足します。フォルダの選択ダイアログは自動操作できないため、ブラウザ内のファイルシステム(OPFS)で代用しています。スクリーンショットなどの出力は OS の一時フォルダに保存します。

## テスト一覧

| ファイル | 対象 |
|:--|:--|
| `markdown-editor.test.mjs` | Markdown Studio のリストと表の補完、整形、リンク、チェックボックス、保存、ファイル操作、検索、テンプレート、フォルダ名でMDを作成、画像の貼り付け |
| `markdown-preview-export.test.mjs` | Markdown Studio のプレビュー、危険な入力の無害化、外部リンク、表示モード、PDF と Word の出力、許可した通信だけであること |
| `html-studio-security.test.mjs` | HTML Studio のプレビューの安全性(スクリプトを実行しない、外部へ通信しない、CSS を漏らさない)と PDF 出力 |
| `macro-schedule-tabs-drag.test.mjs` | Macro Schedule Editor のタブを閉じるときの確認、開き直したときの巻き戻り防止、端のドラッグと取り消し、◆ のドラッグ、古い形式のファイルの変換、階層の検証、子ごとのドラッグ、行のドラッグでの階層の変更 |
| `macro-schedule-exports.test.mjs` | Macro Schedule Editor の出力の中身(階層ごとの見え方、PowerPoint のスライド分割・長期間・色・はみ出し、Excel の階層ごとのシート・セル固定位置・結合セル・色・印刷設定、重なる矢羽とマイルストーンのずらし) |
| `org-chart-export.test.mjs` | Org Chart Editor の PowerPoint の中身(リーダーの目印、備考、色、別スライドの案内、文字の大きさ、はみ出し) |
| `markdown-safety.test.mjs` | Markdown Studio の前回フォルダの復元(権限の再要求)、チェックボックスの対応ずれ防止 |
| `markdown-word.test.mjs` | Markdown Studio の Word 出力の中身(見出しスタイル、自動番号、表、画像、リンク、コード) |
| `pdf-pagination.test.mjs` | Markdown Studio と HTML Studio の PDF のページ分割(はみ出し、表の見出し行、見出しの残り、リストの番号、ブロックの分割) |
| `file-protocol.test.mjs` | 6つのアプリを `file://` で開いたときの起動、CSP、起動時の通信 |
| `windows-shortcuts.test.mjs` | 5つのアプリを Windows として開いたときのショートカット(Ctrl キー、日本語配列の記号キー、IME がオンのとき) |
| `macro-schedule-core.test.mjs` | Macro Schedule Editor の画面、入力、3階層と折りたたみ、階層の変更と並べ替え、ドラッグ、保存と読み込み、タブ、PowerPoint と Excel の出力 |
| `macro-schedule-quarter.test.mjs` | Macro Schedule Editor の四半期表示(切り替え、見出し、暦の区切り、矢羽の位置と文字、ドラッグ、設定の保持、PowerPoint と Excel の出力) |
| `macro-schedule-undo.test.mjs` | Macro Schedule Editor の元に戻す・やり直す、未保存の内容の自動退避 |
| `macro-schedule-context-menu.test.mjs` | Macro Schedule Editor の右クリックメニュー(子の追加、折りたたみ、複製、削除)とキーボード操作 |
| `org-chart-basics.test.mjs` | Org Chart Editor の基本操作、保存、不正なファイル、PowerPoint 出力 |
| `org-chart-undo-fit.test.mjs` | Org Chart Editor の元に戻す・やり直す、全体表示、自動退避 |
| `diagram-studio.test.mjs` | Diagram Studio の図形の追加・移動・大きさの変更(Shift で水平・垂直、縦横比の維持)、吹き出し、文字の位置、線でつなぐ、双方向の線、やりとりするデータ、文字の編集、元に戻す、グループ化、保存と不正なファイル、SVG / PNG の書き出しと表示、通信がないこと |
| `markdown-outline.test.mjs` | Markdown Studio のアウトライン |
| `markdown-paste-table.test.mjs` | Markdown Studio の Excel の表の貼り付け(見出し、右寄せ、`\|` と改行、前後の空行、そのまま貼る場合) |
| `markdown-emoji.test.mjs` | Markdown Studio の絵文字入力(検索、挿入と元に戻す、選択範囲の置き換え、最近使ったもの、キーボード操作) |
| `markdown-folding.test.mjs` | Markdown Studio の見出しの折りたたみ |
| `html-studio-json.test.mjs` | HTML Studio の JSON(読み取り、エラーの位置、整形で値が変わらないこと、ツリー表示、エディタの位置への移動) |
| `html-studio-editor.test.mjs` | HTML Studio のインデント、折り返し、新規作成の名前 |
| `csv-editor.test.mjs` | CSV Editor の読み取り(値の中の改行・`""`・区切り文字、塊の境目、CRLF / LF、Shift_JIS と UTF-8 の判定)、列の並べ替え(ドラッグ、メニュー、キー、列の一覧での複数選択・ドラッグ・番号指定・元の順に戻す)、セルの編集と改行、列の表示と非表示(まとめて、選んだ列だけ、すべて隠せないこと)、JSON の中の項目の列表示(入れ子、親の項目でまとめて切り替え、大きな数、編集できないこと、表示どおりの保存)、ファイル名の列(いちばん左、編集できないこと)、行のマージ(列名での対応付け、表記の違い、入れる先の変更、新しい列、重複の除外、複数ファイル、行ごとのファイル名)、行と列の追加・削除、見出しの切り替え、元に戻す、検索、保存(囲み、文字コード、改行、Shift_JIS で表せない文字)、20万行のファイル、通信がないこと |
| `db-viewer.test.mjs` | DB Viewer の接続、テーブル一覧、テーブル名のコピー、列の定義、絞り込み(範囲と yyyymmdd の日付を含む)、並べ替え、ページ送り、件数、SQL の実行と SELECT 以外の拒否、SQL の履歴とフォルダ分けした保存、CSV 保存、トークンと宛先の確認、古い sqlplus への対応、通信先が自分のサーバーだけであること。sqlplus の代わりに `fixtures/mock-sqlplus.py` を使う。PowerShell(`pwsh`)がない環境では省略する |

Markdown Studio、HTML Studio、PowerPoint 出力、Word 出力のテストは、CDN からライブラリを読み込むので、インターネット接続が必要です。

ショートカットは、Mac では `⌘`、それ以外では `Ctrl` で押します。テストは Mac の Chrome で確認しています。
