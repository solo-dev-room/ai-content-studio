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

## 段階3のGitHub Issue連携

Explorerの **AI Content Studio Issues** は、信頼済みの単一ローカルGitリポジトリのルートから `origin` を読み、github.com上のリポジトリを識別する。HTTPSと標準のSSH形式に対応する。Gitコマンドが利用可能で、`origin` のURLが1件であることが前提。GitHub Enterprise Server、SSHホストの独自エイリアス、複数リポジトリはこの段階の対象外。

VS Codeの組み込みGitHub認証で、許可済みセッションを使用する。必要な場合はコマンドパレットの **AI Content Studio: Connect to GitHub** から接続する。非公開リポジトリも参照するためGitHub OAuthの `repo` スコープを利用する。拡張が行うAPI操作はGETのみで、トークンをプロジェクト設定・ログ・成果物に保存しない。

GitHubのREST応答はInfrastructureで制作対象・コメントへ変換する。Issue本文・コメントの正本はGitHubにあり、詳細はVS Codeの読み取り専用テキストで表示する。Markdownのプレビューや実行、Issueやコメントの編集はこの段階の対象外。PRは制作対象一覧から除外し、Issue一覧は新しいものから30件単位のAPIページで取得する。GitHubのページにPRが含まれるため、表示件数は30件未満の場合がある。

### 手動確認と期待される動作

1. PRのブランチを開き、`pnpm install --frozen-lockfile` と `pnpm build` を実行する。確認対象のGitリポジトリのルートを最初から指定して開発ホストを起動する。以下は現在のPRクローンを確認対象にする例。macOSで `code` がPATHにない場合は `"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"` に置き換える。

   ```sh
   code --new-window --extensionDevelopmentPath="$PWD/extensions/core" "$PWD"
   ```

2. 開発ホストのExplorerで **AI Content Studio Issues** を展開する。GitHubへの接続を促されたら、コマンドパレットで **AI Content Studio: Connect to GitHub** を実行し、VS CodeのGitHubアカウントを選ぶ。ビューに `solo-dev-room/ai-content-studio` とIssue番号・題名・状態が表示され、PRは一覧に出ない。
3. Issueを選ぶ。読み取り専用エディターの上部にIssueの投稿者（`Author`）と更新時刻（`Updated`）、続けて本文が表示される。コメントがあるIssueでは、各コメントにも投稿者・更新時刻・本文が表示される。**Load more issues** があれば選ぶと続きを取得する。
4. GitHub認証の許可がない新しいVS Codeプロファイルでは、接続するまでビューにサインイン案内が表示される。オフラインでビューの更新を実行すると通信エラーが表示され、接続を戻して更新すると一覧が復帰する。Gitリポジトリ外のフォルダーで開いた場合は、リポジトリのルートを開くよう表示される。

### 自動検証

VitestでGit remoteの形式と実リポジトリのルート判定、IssueとPRの区別、ページ分割、本文と全コメントの取得、認証・権限・通信エラー、ワークスペース切り替え後の誤取得防止を確認する。VS Code Extension Hostのスモークテストでは、開発版とVSIX版でIssueビューと更新コマンドを起動する。実アカウントのブラウザー認証は上記の手動手順で確認する。

## 段階4のCLI実行と工程状態

**AI Content Studio Issues** のIssue行で **Workflow Run** を開くと、現在の工程と実行履歴を確認できる。工程は設定の先頭から順に進み、次工程の起動は人間が指示する。段階4では `execution.kind: skill` の工程を実行できる。

- 共有YAMLの `execution.ai` はCLIプロファイルの名前。実行ファイルと引数は利用者の **User Settings** の `aiContentStudio.cliProfiles` に記述する。CLIは非対話モードで標準入力を読めるよう設定する。拡張は制作フォルダーでシェルを介さず起動し、制作対象ID、SKILL名、利用者自身の指示を標準入力で渡す。CLIの認証・契約は既存環境を利用する。
- GitHub由来のIssue題名・本文・コメントは初期選択を空にし、利用者が選んだ項目だけを参考情報として送る。CLIへ渡す全文が読み取り専用エディターに表示され、**Send and run** で確認するまで起動しない。カスタムCLIでGitHubの文章を含める場合は、そのCLIで必要最小限の権限を設定したうえで `externalSandbox: true` を指定する。この設定は利用者による確認で、拡張が外部の権限を検証するものではない。
- 同じVS Codeプロファイルの同じ制作フォルダーでは、Issueが異なる場合もCLIを同時に1件だけ実行できる。複数ウィンドウ間では、ローカルストレージの排他的な予約で競合を防ぐ。
- `timeoutSeconds` の既定値は900秒、設定範囲は1〜3600秒。期限に達すると停止処理を実行し、履歴に **Timed out** と記録する。手動キャンセルは **Cancelled**。停止を確認できない場合は予約を保持する。macOS／LinuxではCLIのプロセスグループを確認する。グループを離れたプロセスやWindowsの子孫プロセスは利用者が停止を確認する。停止処理が終わった後、**Confirm CLI stopped and release reservation** を選び、記録されたCLIプロセスが停止していれば、同じウィンドウで再実行できる。
- 標準出力・標準エラーは、既知の認証用環境変数の値（8文字以上）や一般的なトークン表記を保存前にマスクする。未知の秘密や独自形式をすべて検出できるわけではない。ログは制作フォルダー外に1件最大1 MiB、直近20回分まで保存し、次の実行時に古い・上限超過のログを整理する。**Open log** を開き直すと末尾256 KiBが更新され、先頭に保存場所が出る。終了済みのログは **Delete log** で削除でき、工程と実行の履歴は残る。旧版のログは自動で再マスクされない。
- 再起動後も過去の結果と工程の完了は残る。通常の拡張終了ではCLIに停止を要求する。前の拡張ホストが異常終了した場合は、実行中だった記録を **Interrupted** として扱い、以前のCLIに再接続しない。CLIが停止したことを確認してから **Recover interrupted run** を実行する。以前のホストや記録されたプロセスが残っている場合は予約を解除しない。
- CLIの終了コードが0でも、それだけでは工程は完了しない。レビュー不要で完了条件が `[succeeded, result-verified]` の工程は、`artifacts` に制作フォルダーからの相対ファイルパスを指定する。成功後に **Check artifacts and complete step** を実行すると、全ファイルがフォルダー内に存在することを確認して工程を完了する。ファイルの内容や更新日時の判定はこの段階の対象外。人間のレビューや成果物確定を要求する工程は、その条件を後続段階で扱う。

### 手動確認

1. **開発用ターミナル**でPRブランチのリポジトリルートを開き、以下を実行する。設定の変更や出力は一時の制作フォルダーで行う。

   ```sh
   pnpm install --frozen-lockfile
   pnpm build
   acs_dev="$PWD"
   acs_project="$(mktemp -d /tmp/acs-workflow.XXXXXX)"
   git -C "$acs_project" init
   git -C "$acs_project" remote add origin https://github.com/solo-dev-room/ai-content-studio.git
   mkdir -p "$acs_project/.ai-workflow"
   cp "$acs_dev/docs/examples/cli-smoke.yml" "$acs_project/.ai-workflow/project.yml"
   printf 'Node: %s\nFixture: %s\nProject: %s\n' "$(command -v node)" "$acs_dev/tests/fixtures/workflow-cli.mjs" "$acs_project"
   code --new-window --extensionDevelopmentPath="$acs_dev/extensions/core" "$acs_project"
   ```

   macOSで `code` がPATHにない場合、最後の行の `code` を `"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"` に置き換える。

2. **新しく開いた開発ホスト**で、Explorerのルート名が `acs-workflow.…` であることを確認する。自分で作った確認用フォルダーを信頼し、`Preferences: Open User Settings (JSON)` で次のプロファイルを追加する。パスは手順1で表示した絶対パスに置き換える。

   ```json
   {
     "aiContentStudio.cliProfiles": {
       "local-smoke": {
         "command": "/absolute/path/to/node",
         "args": [
           "/absolute/path/to/tests/fixtures/workflow-cli.mjs",
           "success"
         ]
       }
     }
   }
   ```

3. 同じ開発ホストで **AI Content Studio Issues** を展開する。必要ならコマンドパレットから **AI Content Studio: Connect to GitHub** を実行する。Issue行の再生アイコン **Workflow Run → Run current step** を選び、追加指示に `manual smoke` と入力してEnter。読み取り専用の入力プレビューを開き、GitHubの本文・コメントが含まれていないことを確認して **Send and run** を押す。確認を閉じると実行しない。選択動作も試す場合は検証用プロファイルにだけ一時的に `"externalSandbox": true` を加え、選んだ項目だけがプレビューに出ることを確認する。
4. 同じIssueの **Workflow Run → Open log** を開く。GitHub上の対象ID、`acs-workflow-smoke`、`manual smoke`、一時制作フォルダーがログに出て、`out/acs-smoke.txt` が作られる。実行結果は **CLI succeeded** で、現在の工程はまだ最初の工程。**Check artifacts and complete step** を選んだ後、同じIssueの **Workflow Run** を開き直すと `Next step` が表示される。
5. 別のIssueを選び、User Settingsの引数末尾を `wait` に変更して実行する。**Running** のログから開始を確認し、同じフォルダーの別ウィンドウまたは別Issueから再度開いても、実行中は新規実行を選べない。開始したウィンドウの **Cancel running CLI** を押すと **Cancelled** が残る。**Confirm CLI stopped and release reservation** が出た場合は、検証用CLIと子プロセスが終了したことを確認し、**The CLI and subprocesses are stopped** を押す。IDEを再起動せず、引数末尾を `fail` に変更して **Re-run current step** を選ぶと、**Failed** と終了コード7の履歴が残る。
6. 開発ホストで **Developer: Reload Window** を実行する。Issuesビューから前と同じIssueの **Workflow Run** を開き、完了済みの工程や失敗・キャンセルした履歴、各ログが残ることを確認する。`no-artifact` を新しいIssueで実行するとCLIは成功するが、生成物がない場合は完了確認で止まる。このケースは手順1から別の空の制作フォルダーを作って確認する。

7. タイムアウトを試す場合は引数末尾を `wait`、`timeoutSeconds` を `2` に設定し、確認後に実行する。履歴に **Timed out** が出る。Windowsでは同じ開発ホストの **Workflow Run** を開き直し、手順5と同様に停止を確認してから予約を解除し、再実行できることを確認する。終了済みの履歴から **Delete log** を選び、実行結果は残っていることを確認する。

検証用CLIはNode.jsのローカルプロセスで、AIサービスへの通信は行わない。既に認証済みのCodex CLIを使う場合は、プロファイルに `"kind": "codex"` と実行ファイルの `command` を指定する。既定は `read-only` で、制作フォルダーへの書き込みが必要な場合だけ `"access": "workspace-write"` を選ぶ。管理プロファイルは利用者のCodex設定と任意引数を読み込まず、認証情報は既存環境から使う。承認による権限昇格、追加書き込みルート、サンドボックス内のネットワーク接続を許可しない。使用可能なSKILLを選び、YAMLの `ai` と `skill` を対応する名前に変更する。サービス側の利用枠・課金は既存契約に従う。

## 段階5の共通レビュー

**AI Content Studio Issues → Workflow Run** で、現在の `review: human` 工程に **Link pull request** から同じリポジトリのPRを紐付ける。紐付けは制作フォルダー・Issue・工程ID単位で保存する。工程ごとに別のPRを使う。未マージのまま閉じたPRは、進行中の工程から **Replace closed PR** で差し替えられる。

- **Review** を開き直すたびにGitHubから最新の状態を読み取る。変更ファイル、テキスト差分、会話コメント、提出済みレビュー、行コメントを参照できる。全体へのコメントは **Add review comment**、行指摘は差分から変更行を選ぶ。GitHubがテキスト差分を返さないファイルや大きな差分は **Open pull request on GitHub** から確認する。
- **Request corrections with AI CLI** は、初回実行と同じプロファイル、SKILL、ログ、キャンセル機能を使う。制作フォルダーでPRの先頭ブランチとコミットをチェックアウトしてから実行する。GitHubのコメントは権限境界を持つプロファイルで選択したものだけを送る。入力プレビューで確認してから起動する。修正は利用者が確認してコミット・pushする。CLIが成功しても同じPRの新しいコミットを読み取るまでは承認・確定に進めない。
- **Mark PR ready for review**、**Approve current revision**、**Finalize artifact by merging PR** は別操作。GitHubではPR作成者と承認者に別のアカウントが必要。拡張は現行コミットへの承認と有効な変更要求を確認する。承認の必要数、コードオーナー、必須チェック、マージ方法などの最終判定にはGitHubのリポジトリルールが適用される。
- **Check review and complete step** は最新の状態とYAMLの完了条件を確認して進捗を記録する。`approved` は承認、`artifact-confirmed` はマージ済みの版、`succeeded` はCLI成功、`result-verified` は設定したローカル成果物の存在確認を要求する。中断・失敗した直近のCLI実行がある場合も完了できない。外部操作やマージの失敗で工程が自動的に進むことはない。完了済み工程は記録した版を表示し、次工程は人間が指示する。

### 手動確認と期待される動作

GitHubにIssue・PR・ブランチを作成してマージするため、確認専用の書き込み可能なリポジトリを使う。PR作成者と別のレビュー担当者を用意する。以下のCLIはローカルで動く検証用で、AIサービスの呼び出しは行わない。

1. **拡張を開発するウィンドウのターミナル**でPRブランチとリポジトリルートを開く。`OWNER/REVIEW-SANDBOX` を確認専用のGitHubリポジトリに置き換えて実行する。確認用リポジトリには既定ブランチとテスト用Issueを用意しておく。

   ```sh
   pnpm install --frozen-lockfile
   pnpm build
   acs_dev="$PWD"
   acs_test="$(mktemp -d)"
   gh repo clone OWNER/REVIEW-SANDBOX "$acs_test/project"
   cd "$acs_test/project"
   mkdir -p .ai-workflow
   cp "$acs_dev/docs/examples/review-smoke.yml" .ai-workflow/project.yml
   git switch -c acs-review-article
   command -v node
   printf '%s\n' "$acs_dev/tests/fixtures/workflow-cli.mjs"
   code --new-window --extensionDevelopmentPath="$acs_dev/extensions/core" "$PWD"
   ```

2. **新しく開いた開発ホスト**のExplorerで確認用リポジトリのルート `project` を確認して信頼する。**Preferences: Open User Settings (JSON)** から下記を既存設定に追加し、2つの絶対パスを手順1の出力で置き換える。`externalSandbox: true` はこのローカル検証用CLIでコメント選択を試すために使う。任意のCLIにGitHubテキストを渡す場合は、別途そのCLIの権限を制限する。

   ```json
   {
     "aiContentStudio.cliProfiles": {
       "review-smoke": {
         "command": "/absolute/path/to/node",
         "args": [
           "/absolute/path/to/tests/fixtures/workflow-cli.mjs",
           "success"
         ],
         "externalSandbox": true
       }
     }
   }
   ```

3. 同じ開発ホストで必要なら **AI Content Studio: Connect to GitHub** を実行する。テスト用Issue行の **Workflow Run → Run current step** を選ぶ。GitHubの文章は選択を空にして **Send and run**。**CLI succeeded** と `article.md` の生成を確認する。**開発ホスト側のターミナル**で次を実行し、表示されたPRのURLを控える。

   ```sh
   git add article.md
   git commit -m "Add article draft"
   git push -u origin acs-review-article
   gh pr create --draft --title "Review smoke: article" --body "Review verification"
   ```

4. 同じIssueから **Workflow Run → Link pull request: Article draft** を選んでURLを入力し、**Link PR**。**Review: Article draft → View changed files and diff → article.md** を開く。追加行を選んでコメントを投稿する。**Add review comment** から全体にもコメントを投稿し、**View review comments** とGitHubのPRで両方の記録を確認する。
5. 開発ホストのUser Settingsで `review-smoke` の最後の引数を `revision` に変更する。**Review: Article draft → Request corrections with AI CLI** で `Tighten the introduction` を入力し、行コメントのみを選ぶ。プレビューに対象PR、コミット、行コメント、追加指示が表示されることを確認して **Send and run**。同じIssueの実行ログで成功し、`article.md` が更新される。push前はレビュー画面に新しい版の待機が出る。開発ホスト側のターミナルで次を実行する。

   ```sh
   git add article.md
   git commit -m "Revise the article"
   git push
   ```

6. **Review: Article draft** を開き直し、新しいコミットと差分を確認する。**Mark PR ready for review** を選び、承認者がGitHubから新しい版を承認する。再度メニューを開くと **Approved** が表示される。この時点で **Check review and complete step** を試すと、確定待ちで停止する。作成者がVS Codeで **Finalize artifact by merging PR** を確認してマージし、メニューを開き直す。確定版が表示され、**Check review and complete step** の操作で初めて **Image plan** が現在の工程になる。
7. 同じ開発ホストのターミナルで `git fetch origin` と `git switch -c acs-review-image-plan origin/HEAD` を順に実行する。最後の引数を `success` に戻し、同じIssueの **Run current step** で `image-plan.md` を生成する。手順3と同様に別ブランチのDraft PRを作成して **Link pull request: Image plan** に紐付ける。指摘・修正push後、今度はGitHub側でDraft解除・承認・マージを行う。開発ホストで **Developer: Reload Window** を実行し、リンク・レビュー・確定版が復元されること、明示的な完了確認で全工程完了になることを確認する。承認後に新しいコミットをpushした場合は、再承認まで完了できないことも確認できる。

実際の記事生成・画像企画で検証する場合は、同じ工程構成の `execution.ai` と `skill` を使用するプロファイルとSKILLに置き換える。管理Codexプロファイルで制作フォルダーのファイルを修正する場合は `access: workspace-write` を指定する。
