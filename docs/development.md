# 開発環境と段階1の検証

[Issue #16](https://github.com/solo-dev-room/ai-content-studio/issues/16)で整備した開発手順と検証結果。全体の責務と実装順序は[アーキテクチャ設計書](architecture.md)を参照。

## セットアップと起動

Node.js 24以上、pnpm 10.30.0、VS Code 1.110以上を使用する。CIはNode.js 24で実行する。

```sh
pnpm install --frozen-lockfile
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm package
pnpm test:vscode
```

- 開発起動はリポジトリをVS Codeで開き、`Run Core and activation probe` を実行する。起動前に拡張をビルドする。Extension Development Hostのコマンドパレットから `AI Content Studio: Open Smoke View` を実行すると検証画面が開く。
- `pnpm package` はビルド後に `artifacts/core.vsix` と `artifacts/activation-probe.vsix` を生成する。probeのVSIXは連携検証用。
- `pnpm test:vscode` はVS Code 1.110.0を取得してテストする。既存のデスクトップ版を使う場合は `VSCODE_EXECUTABLE_PATH` に実行ファイルの絶対パスを指定する。Linuxのヘッドレス環境では `xvfb-run -a pnpm test:vscode` を使う。
- スモークテストは一時プロファイルと専用の拡張ディレクトリを使う。VSIXのインストール先もこの一時ディレクトリに含める。

## ビルドと配布の構成

- **拡張ホスト** — esbuildで拡張ごとにCommonJSを出力し、`vscode` はホストが提供するモジュールとして外部化する。
- **CoreのWebview** — Reactをブラウザー用にバンドルし、Tailwind CLIでCSSを生成する。ローカルリソースはビルド先に限定し、配色にはVS Codeのテーマ変数を使う。
- **拡張間の境界** — Coreとprobeは `packages/extension-api` の最小契約を共有する。probeがVS Codeの `extensions.getExtension()` と `Extension.activate()` を通じてCoreの `ping()` を呼び出す。Coreは単体でも起動する。
- **VSIX** — バンドル済みファイル、マニフェスト、ライセンスを `vsce` でパッケージ化する。実行時にpnpmワークスペースのリンクや `node_modules` を必要としない。

単純なTypeScript発行に加えて、ホスト向けとブラウザー向けの依存を個別に束ねる必要があるため、esbuildを選んだ。開発サーバーを使う構成は、今回の小規模なWebviewには導入していない。型検査は `tsc --noEmit` で独立して行う。

## 検証結果

macOS arm64、Node.js 26.13.1、pnpm 10.30.0、VS Code 1.148.0で、フォーマット、Lint、型検査、Vitest、ビルド、VSIX生成を確認した。実際のExtension Hostでも次のケースが成功した。

1. **Core単体** — コマンドによる遅延起動、Core APIの応答、ReactとTailwindの検証画面の描画を確認。
2. **開発版の2拡張** — probeによる未起動Coreの有効化、共通型のAPIを使った応答、検証画面の描画を確認。
3. **VSIX版の2拡張** — 隔離した拡張ディレクトリへ両方をインストールし、インストール済み拡張から同じAPI呼び出しと画面描画を確認。

GitHub ActionsはUbuntu上で、lockfile固定のインストール、フォーマット、Lint、型検査、Vitest、VSIX生成、VS Code 1.110.0での上記スモークテストを実行する。

## 後続の検証

検証用の `ping()` は段階1で使う仮の契約。本格的な工程登録、登録解除、互換性管理、工程固有画面との連携は段階6で扱う。shadcn/uiの採用範囲と、実際の操作画面でのテーマ・フォーカス・キーボード操作の適合性は後続で確認する。Windows、リモート拡張ホスト、ブラウザー版VS Codeの動作は未検証。

## 段階2のプロジェクト設定

Explorerの **AI Content Studio Workflow** は、開いている単一のファイルシステムフォルダーを制作プロジェクトとみなし、フォルダー直下の `.ai-workflow/project.yml` を読み込む。共有する工程設定はこのファイルに置き、Gitで管理する。[設定例](examples/project.yml)をコピーして使える。

- `steps` の配列順が工程順。`id` はプロジェクト内で一意の英小文字・数字・ハイフン・アンダースコアで、先頭は英小文字か数字とする。`name` は一覧の表示名。
- `execution.kind` が `skill` の場合は `ai` と `skill` が必須。`extension` の場合は `extension` に `publisher.extension` 形式の識別子を指定し、必要に応じて `ai` と `skill` を追加できる。
- `review` は人間によるレビューが必要な `human` または不要な `none`。`completion` には `approved`（承認）、`artifact-confirmed`（成果物確定）、`succeeded`（処理成功）、`result-verified`（結果確認）を指定できる。`none` では処理成功と結果確認が必須で、承認は指定できない。
- 工程IDの常時表示は、VS Codeの利用者設定 `aiContentStudio.showStepIds` で切り替える。この値はYAMLに含めない。認証情報も共有設定に含めない。

### 手動確認

1. リポジトリで `pnpm install --frozen-lockfile` を実行する。VS Codeの **Run Core and activation probe** で開発ホストを起動する。
2. 開発ホストで任意の確認用ローカルフォルダーを1つ開く。Explorerの **AI Content Studio Workflow** を展開し、`Project settings not found` が出ることを確認する。
3. そのフォルダーに `.ai-workflow` を作り、[設定例](examples/project.yml)を `.ai-workflow/project.yml` として保存する。一覧が「記事原稿 → 画像企画 → 画像候補」の順に変わることを確認する。必要に応じてビュー見出しの更新ボタンを押す。
4. User Settingsで `aiContentStudio.showStepIds` を切り替え、YAMLの変更なしで工程IDの表示が変わることを確認する。
5. 2件目の `id` を1件目と同じ値にして保存する。工程一覧が消え、重複エラーが出ることを確認する。設定を戻すと一覧が再表示される。
6. **Add Folder to Workspace...** で別フォルダーを追加し、複数フォルダーの案内が出ることを確認する。すべてのフォルダーを閉じると1フォルダーを開くよう案内される。

### 検証対象と残りの設計

Vitestで設定例の読み込みと順序、設定未作成・読み取り失敗・不正YAML・工程定義の不備・対象外ワークスペースを確認した。macOS arm64のVS Code 1.148.0では、設定例を置いたフォルダーを開き、Core単体・開発版2拡張・VSIX版2拡張の全構成でビューの表示コマンドと更新コマンドが成功した。ビューの文言と順序、設定保存後の見え方は上記の手動手順で確認できる。

設定の実行方式・レビュー・完了条件はこの段階では宣言を検証する。制作対象のGitHub連携、AI実行、完了判定、工程別拡張の登録・互換性は後続段階で扱う。
