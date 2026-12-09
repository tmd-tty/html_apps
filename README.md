# html_apps

HTMLファイルを保存するだけで使えるブラウザアプリの置き場です。ビルドもサーバーも不要で、開けばそのまま動きます。

- 1アプリにつき1フォルダを作り、その中に1つの HTML ファイルを置く(DB Viewer だけは、画面を含めて1つの PowerShell スクリプト)
- 外部サービスに頼らず、自作の CSS と JavaScript は HTML の中に書く
- アウトバウンド通信はしない。例外はライブラリの JavaScript を CDN から読み込むことだけ(詳細は `CLAUDE.md`)

## アプリ一覧

- [Markdown Studio](markdown-studio/README.md): ローカルフォルダを直接編集する Markdown エディタ
- [HTML Studio](html-studio/README.md): ローカルフォルダを直接編集する HTML エディタ
- [Macro Schedule Editor](macro-schedule-editor/README.md): プロジェクトの大日程を月単位で管理するガントチャート
- [Org Chart Editor](org-chart-editor/README.md): 階層構造の体制図を作成して PowerPoint に出力するツール
- [Diagram Studio](diagram-studio/README.md): フローチャートやシステム構成図を描く作図ツール
- [CSV Editor](csv-editor/README.md): 大きな CSV も開けて、列の並べ替えや値の編集ができる CSV 編集ツール
- [DB Viewer](db-viewer/README.md): PowerShell、Chrome、sqlplus.exe だけで動く、Oracle データベースの閲覧ツール

## テスト

`tests/` に、各アプリを実際の Chrome で操作して確かめるテストがあります。実行方法は [tests/README.md](tests/README.md) を参照してください。
