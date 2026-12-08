<#
.SYNOPSIS
  DB Viewer: PowerShell、Chrome、sqlplus.exe だけで動く、Oracle データベースの閲覧ツール

.DESCRIPTION
  このスクリプトは、この PC の中(127.0.0.1)だけで受け付ける小さな Web サーバーを起動し、Chrome で画面を開きます。
  画面からの依頼を受けて sqlplus.exe を実行し、結果を画面に返します。
  - 待ち受けるのは 127.0.0.1 だけです。起動ごとに作る合言葉(トークン)がないリクエストには応答しません
  - 実行できる SQL は SELECT と WITH で始まる1文だけです
  - パスワードはファイルにもコマンドラインにも残しません。sqlplus には標準入力で渡します
  終了するには、画面の「終了」ボタンを押すか、この画面で Ctrl+C を押します。

.PARAMETER SqlPlus
  sqlplus.exe の場所。省略すると PATH と ORACLE_HOME から探します

.PARAMETER Port
  待ち受けるポート番号。省略すると空いている番号を自動で選びます

.PARAMETER NoBrowser
  Chrome を開かず、開く URL を表示するだけにします

.PARAMETER QueryTimeoutSec
  1回の SQL を待つ最大の秒数(既定は 300 秒)

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\db-viewer.ps1
#>
param(
  [string]$SqlPlus = '',
  [int]$Port = 0,
  [switch]$NoBrowser,
  [int]$QueryTimeoutSec = 300
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Web

# ---------- 設定(接続先の一覧とテーマ。パスワードは保存しない) ----------
$configBase = $env:APPDATA
if (-not $configBase) { $configBase = Join-Path $HOME '.config' }
$script:ConfigDir = Join-Path (Join-Path $configBase 'html_apps') 'db-viewer'
$script:ConfigFile = Join-Path $script:ConfigDir 'settings.json'
$script:Profiles = @()
$script:History = @() # 最近実行した SQL(新しい順)
$script:Library = @() # 保存した SQL。フォルダ(type=folder, children)と SQL(type=query, sql)の木
$HISTORY_MAX = 30
$script:Theme = ''

<#
  画面や設定ファイルから受け取った木を確かめ、決まった形に直す。名前は 100 文字、SQL は 20 万文字、
  フォルダは 8 階層、全体で 3000 件まで
#>
function ConvertTo-Library($list, [int]$depth, [ref]$count) {
  $out = @()
  foreach ($n in @($list)) {
    if (-not $n) { continue }
    $name = ([string]$n.name).Trim()
    if (-not $name) { continue }
    if ($name.Length -gt 100) { $name = $name.Substring(0, 100) }
    $count.Value++
    if ($count.Value -gt 3000) { throw '保存できるのは、フォルダと SQL を合わせて 3000 件までです。' }
    if ($n.type -eq 'folder') {
      if ($depth -ge 8) { throw 'フォルダは 8 階層までです。' }
      $kids = ConvertTo-Library $n.children ($depth + 1) $count
      $out += , ([ordered]@{ type = 'folder'; name = $name; open = [bool]$n.open; children = @($kids) })
    } elseif ($n.type -eq 'query' -and $n.sql) {
      $sql = [string]$n.sql
      if ($sql.Length -gt 200000) { throw 'SQL が長すぎます(20 万文字まで)。' }
      $out += , ([ordered]@{ type = 'query'; name = $name; sql = $sql })
    }
  }
  return , $out
}

function Read-Config {
  if (-not (Test-Path -LiteralPath $script:ConfigFile)) { return }
  try {
    $cfg = [IO.File]::ReadAllText($script:ConfigFile) | ConvertFrom-Json
    $list = @()
    foreach ($p in $cfg.profiles) {
      if ($p -and $p.name) { $list += [pscustomobject]@{ name = [string]$p.name; user = [string]$p.user; connect = [string]$p.connect } }
    }
    $script:Profiles = $list
    $hs = @()
    foreach ($h in $cfg.history) { if ($h -and $h.sql) { $hs += [pscustomobject]@{ sql = [string]$h.sql; at = [string]$h.at } } }
    $script:History = @($hs | Select-Object -First $HISTORY_MAX)
    $count = 0
    if ($cfg.library) { $script:Library = ConvertTo-Library $cfg.library 0 ([ref]$count) }
    elseif ($cfg.queries) { # 以前の形(フォルダのない一覧)は、いちばん上に並べる
      $script:Library = ConvertTo-Library @($cfg.queries | ForEach-Object { [pscustomobject]@{ type = 'query'; name = $_.name; sql = $_.sql } }) 0 ([ref]$count)
    }
    if ($cfg.theme -eq 'dark' -or $cfg.theme -eq 'light') { $script:Theme = [string]$cfg.theme }
  } catch {
    Write-Warning "設定ファイルを読み込めませんでした: $($_.Exception.Message)"
  }
}

function Save-Config {
  if (-not (Test-Path -LiteralPath $script:ConfigDir)) { New-Item -ItemType Directory -Path $script:ConfigDir -Force | Out-Null }
  $json = ConvertTo-Json -InputObject ([ordered]@{ theme = $script:Theme; profiles = @($script:Profiles); history = @($script:History); library = @($script:Library) }) -Depth 40
  [IO.File]::WriteAllText($script:ConfigFile, $json, (New-Object Text.UTF8Encoding $false))
}

# ---------- sqlplus ----------
function Find-SqlPlus {
  if ($SqlPlus) {
    if (Test-Path -LiteralPath $SqlPlus) { return (Resolve-Path -LiteralPath $SqlPlus).Path }
    Write-Warning "指定された sqlplus が見つかりません: $SqlPlus"
    return $null
  }
  $cmd = Get-Command sqlplus -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Path }
  if ($env:ORACLE_HOME) {
    $p = Join-Path (Join-Path $env:ORACLE_HOME 'bin') 'sqlplus.exe'
    if (Test-Path -LiteralPath $p) { return $p }
  }
  return $null
}

function New-RandomHex([int]$bytes) {
  $b = New-Object byte[] $bytes
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($b)
  $rng.Dispose()
  return (($b | ForEach-Object { $_.ToString('x2') }) -join '')
}

function Get-PlainPassword($secure) {
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

<#
  sqlplus を1回起動して SQL を実行し、結果の部分(CSV か HTML)だけを返す。
  $Body は sqlplus に渡す SQL(最後に / の行を含む)。
  接続情報と結果の形式は $Conn から取る。失敗したときは、sqlplus のエラーメッセージを例外にする
#>
function Invoke-SqlPlus([string]$Body, $Conn) {
  $nonce = New-RandomHex 8
  $begin = "###BEGIN-$nonce###"
  $end = "###END-$nonce###"
  if ($Conn.Format -eq 'html') { $markupOn = 'SET MARKUP HTML ON ENTMAP ON PREFORMAT OFF'; $markupOff = 'SET MARKUP HTML OFF' }
  else { $markupOn = 'SET MARKUP CSV ON QUOTE ON'; $markupOff = 'SET MARKUP CSV OFF' }
  $target = ''
  if ($Conn.Connect) { $target = '@' + $Conn.Connect }
  $plain = Get-PlainPassword $Conn.Password
  $text = @(
    'SET DEFINE OFF', 'SET ECHO OFF', 'SET FEEDBACK OFF', 'SET VERIFY OFF', 'SET HEADING ON',
    'SET PAGESIZE 50000', 'SET LINESIZE 32767', 'SET LONG 1000000', 'SET LONGCHUNKSIZE 1000000',
    'SET TRIMOUT ON', 'SET TRIMSPOOL ON', 'SET TAB OFF', 'SET NUMWIDTH 40', 'SET SQLBLANKLINES ON',
    'SET NULL ""', 'SET TIMING OFF', 'SET SERVEROUTPUT OFF',
    'WHENEVER OSERROR EXIT 9', 'WHENEVER SQLERROR EXIT 1',
    ('CONNECT ' + $Conn.User + '/"' + $plain + '"' + $target),
    "ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS';",
    "ALTER SESSION SET NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF';",
    "ALTER SESSION SET NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM';",
    "ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,';",
    "PROMPT $begin", $markupOn, $Body, $markupOff, "PROMPT $end", 'EXIT'
  ) -join "`r`n"
  $plain = $null

  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $script:SqlPlusPath
  $psi.Arguments = '-S /nolog'
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  $psi.EnvironmentVariables['NLS_LANG'] = 'JAPANESE_JAPAN.AL32UTF8'
  $p = [Diagnostics.Process]::Start($psi)
  try {
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    # 標準入力には UTF-8 のバイト列を直接書く(既定の文字コードに左右されないように)
    $bytes = (New-Object Text.UTF8Encoding $false).GetBytes($text + "`r`n")
    $text = $null
    $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $p.StandardInput.BaseStream.Flush()
    $p.StandardInput.BaseStream.Close()
    [Array]::Clear($bytes, 0, $bytes.Length)
    if (-not $p.WaitForExit($QueryTimeoutSec * 1000)) {
      try { $p.Kill() } catch { }
      throw "SQL が $QueryTimeoutSec 秒以内に終わらなかったため、中止しました。"
    }
    $p.WaitForExit()
    $out = $outTask.Result
    $err = $errTask.Result
    $code = $p.ExitCode
  } finally {
    $p.Dispose()
  }

  $lines = $out -split "`r?`n"
  $bi = [Array]::IndexOf($lines, $begin)
  $ei = [Array]::IndexOf($lines, $end)
  $errPattern = '^\s*(ORA|SP2|TNS|PLS)-\d+'
  # 結果より前に出たエラー(接続の失敗など)
  $head = @()
  if ($bi -ge 0) { if ($bi -gt 0) { $head = $lines[0..($bi - 1)] } } else { $head = $lines }
  $headErr = @($head | Where-Object { $_ -match $errPattern })
  if ($code -ne 0 -or $bi -lt 0 -or $ei -lt 0 -or $headErr.Count -gt 0) {
    $msgs = @($lines + ($err -split "`r?`n") | Where-Object { $_ -match $errPattern } | ForEach-Object { $_.Trim() } | Select-Object -Unique)
    if ($msgs.Count -eq 0) {
      $msgs = @($lines + ($err -split "`r?`n") | Where-Object { $_.Trim() -and $_ -notmatch '^###' } | Select-Object -Last 8)
    }
    $msg = ($msgs -join "`n").Trim()
    if (-not $msg) { $msg = "sqlplus が終了コード $code で終了しました。" }
    if ($msg -match 'ORA-00918') { $msg += "`n(同じ名前の列があります。AS で別名を付けてください)" }
    throw $msg
  }
  if ($ei -le $bi + 1) { return '' }
  return ($lines[($bi + 1)..($ei - 1)] -join "`n")
}

<#
  画面から受け取った SQL を確かめる。SELECT と WITH で始まる1文だけを通す。
  sqlplus は行末の ; や、. や / だけの行、# で始まる行を特別に扱うため、それらも拒否する
#>
function Assert-SelectOnly([string]$sql) {
  $s = ($sql -replace '\s+$', '')
  $s = ($s -replace '(\s*[;/])+$', '').Trim()
  if (-not $s) { throw 'SQL が空です。' }
  # 文字列、引用符付きの名前、コメントを取り除いてから調べる
  $plain = [regex]::Replace($s, "(?s)'(?:[^']|'')*'|`"(?:[^`"]|`"`")*`"|/\*.*?\*/|--[^\r\n]*", ' ')
  if ($plain -notmatch '^\s*(SELECT|WITH)\b') { throw 'このツールでは、SELECT か WITH で始まる文だけを実行できます。' }
  if ($plain.Contains(';')) { throw '一度に実行できる文は1つだけです(; は使えません)。' }
  if ($plain -match '\bFOR\s+UPDATE\b') { throw 'FOR UPDATE は使えません(行がロックされるため)。' }
  foreach ($line in ($s -split "`r?`n")) {
    $t = $line.Trim()
    if ($t -eq '.' -or $t -eq '/') { throw '「.」や「/」だけの行は使えません。' }
    if ($t.EndsWith(';')) { throw '行の終わりに ; は使えません。' }
    if ($t.StartsWith('#')) { throw '# で始まる行は使えません。' }
    if ($line.Length -gt 2400) { throw '1行が長すぎます(2400 文字まで)。途中で改行してください。' }
  }
  return $s
}

function Assert-Connected {
  if (-not $script:Conn) { throw 'データベースに接続していません。' }
}

# ---------- 画面からの依頼 ----------
function ConvertTo-JsonString([string]$s) { return [Web.HttpUtility]::JavaScriptStringEncode($s, $true) }

function Invoke-Api([string]$action, $req) {
  switch ($action) {
    'state' {
      $connected = $null
      if ($script:Conn) { $connected = @{ user = $script:Conn.User; connect = $script:Conn.Connect; name = $script:Conn.Name; current = $script:Conn.Current } }
      return @{ ok = $true; sqlplus = $script:SqlPlusPath; profiles = @($script:Profiles); history = @($script:History); library = @($script:Library); theme = $script:Theme; connected = $connected; version = 1 }
    }
    'ping' { return @{ ok = $true } }
    'connect' {
      if (-not $script:SqlPlusPath) { throw 'sqlplus.exe が見つかりません。PATH を確認するか、-SqlPlus で場所を指定して起動し直してください。' }
      $user = ([string]$req.user).Trim()
      $pw = [string]$req.password
      $cs = ([string]$req.connect).Trim()
      $name = ([string]$req.name).Trim()
      if ($user -notmatch '^[A-Za-z][A-Za-z0-9_$#]{0,127}$') { throw 'ユーザー名には英数字と _ $ # だけを使えます。' }
      if (-not $pw) { throw 'パスワードを入力してください。' }
      if ($pw.Contains('"') -or $pw -match '[\r\n]') { throw 'パスワードに " や改行が含まれていると接続できません。' }
      if ($cs -match '[\r\n"''\s]') { throw '接続先に空白や引用符は使えません。' }
      $conn = @{ User = $user; Connect = $cs; Name = $name; Password = (ConvertTo-SecureString $pw -AsPlainText -Force); Format = 'csv'; Current = '' }
      $pw = $null
      $test = "SELECT USER AS CURRENT_USER FROM DUAL`r`n/"
      $data = Invoke-SqlPlus $test $conn
      if ($data -match 'SP2-') {
        # 古い sqlplus(12.2 より前)は CSV 形式に対応していないため、HTML 形式で受け取る
        $conn.Format = 'html'
        $data = Invoke-SqlPlus $test $conn
      }
      # 結果(CSV でも HTML でも)から、見出し以外の名前を取り出す
      $current = $user.ToUpper()
      foreach ($m in [regex]::Matches(($data -replace '<[^>]+>', "`n"), '(?m)^\s*"?([A-Za-z][A-Za-z0-9_$#]*)"?\s*$')) {
        if ($m.Groups[1].Value -ne 'CURRENT_USER') { $current = $m.Groups[1].Value; break }
      }
      $conn.Current = $current
      $script:Conn = $conn
      if ($req.save -and $name) {
        $list = @($script:Profiles | Where-Object { $_.name -ne $name })
        $script:Profiles = @([pscustomobject]@{ name = $name; user = $user; connect = $cs }) + $list
        Save-Config
      }
      return @{ ok = $true; user = $current; format = $conn.Format; profiles = @($script:Profiles) }
    }
    'disconnect' {
      if ($script:Conn) { $script:Conn.Password.Dispose() }
      $script:Conn = $null
      return @{ ok = $true }
    }
    'deleteProfile' {
      $name = [string]$req.name
      $script:Profiles = @($script:Profiles | Where-Object { $_.name -ne $name })
      Save-Config
      return @{ ok = $true; profiles = @($script:Profiles) }
    }
    'addHistory' {
      $sql = ([string]$req.sql).Trim()
      if (-not $sql -or $sql.Length -gt 200000) { return @{ ok = $true; history = @($script:History) } }
      # 同じ SQL は重ねず、先頭に移す
      $rest = @($script:History | Where-Object { $_.sql -cne $sql })
      $script:History = @(@([pscustomobject]@{ sql = $sql; at = (Get-Date).ToString('o') }) + $rest | Select-Object -First $HISTORY_MAX)
      Save-Config
      return @{ ok = $true; history = @($script:History) }
    }
    'removeHistory' {
      $at = [int]$req.at
      $script:History = @(for ($i = 0; $i -lt $script:History.Count; $i++) { if ($i -ne $at) { $script:History[$i] } })
      Save-Config
      return @{ ok = $true; history = @($script:History) }
    }
    'clearHistory' {
      $script:History = @()
      Save-Config
      return @{ ok = $true; history = @() }
    }
    'saveLibrary' {
      $count = 0
      $script:Library = ConvertTo-Library $req.library 0 ([ref]$count)
      Save-Config
      return @{ ok = $true; library = @($script:Library) }
    }
    'settings' {
      if ($req.theme -eq 'dark' -or $req.theme -eq 'light') { $script:Theme = [string]$req.theme; Save-Config }
      return @{ ok = $true }
    }
    'run' {
      Assert-Connected
      $sql = Assert-SelectOnly ([string]$req.sql)
      $offset = 0; $limit = 100
      if ($null -ne $req.offset) { $offset = [int]$req.offset }
      if ($null -ne $req.limit) { $limit = [int]$req.limit }
      if ($offset -lt 0 -or $limit -lt 1 -or $limit -gt 100001) { throw '取得する範囲が正しくありません。' }
      # ROWNUM でページを切り出す(古い Oracle でも使える書き方)。RN__ は画面側で取り除く
      $body = "SELECT * FROM (`r`nSELECT q__.*, ROWNUM AS RN__ FROM (`r`n$sql`r`n) q__ WHERE ROWNUM <= $($offset + $limit)`r`n) WHERE RN__ > $offset`r`n/"
      $data = Invoke-SqlPlus $body $script:Conn
      # 結果は大きくなることがあるので、JSON を自分で組み立てる
      return '{"ok":true,"format":' + (ConvertTo-JsonString $script:Conn.Format) + ',"data":' + (ConvertTo-JsonString $data) + '}'
    }
    'quit' {
      $script:Running = $false
      return @{ ok = $true }
    }
    default { throw "不明な操作です: $action" }
  }
}

# ---------- HTTP(127.0.0.1 だけで待ち受ける最小限のサーバー) ----------
$script:Latin1 = [Text.Encoding]::GetEncoding(28591)

function Send-Response($stream, [int]$status, [string]$type, [byte[]]$body, [hashtable]$headers) {
  $reasons = @{ 200 = 'OK'; 204 = 'No Content'; 400 = 'Bad Request'; 403 = 'Forbidden'; 404 = 'Not Found'; 405 = 'Method Not Allowed'; 413 = 'Payload Too Large'; 500 = 'Internal Server Error' }
  if ($null -eq $body) { $body = New-Object byte[] 0 }
  $h = "HTTP/1.1 $status $($reasons[$status])`r`n"
  if ($type) { $h += "Content-Type: $type`r`n" }
  $h += "Content-Length: $($body.Length)`r`nConnection: close`r`nCache-Control: no-store`r`nX-Content-Type-Options: nosniff`r`nReferrer-Policy: no-referrer`r`nX-Frame-Options: DENY`r`n"
  if ($headers) { foreach ($k in $headers.Keys) { $h += "$($k): $($headers[$k])`r`n" } }
  $h += "`r`n"
  $hb = [Text.Encoding]::ASCII.GetBytes($h)
  $stream.Write($hb, 0, $hb.Length)
  if ($body.Length -gt 0) { $stream.Write($body, 0, $body.Length) }
  $stream.Flush()
}

function Send-Json($stream, $result) {
  if ($result -is [string]) { $json = $result } else { $json = ConvertTo-Json -InputObject $result -Depth 40 -Compress }
  Send-Response $stream 200 'application/json; charset=utf-8' ([Text.Encoding]::UTF8.GetBytes($json)) $null
}

function Read-Request($client) {
  $stream = $client.GetStream()
  $stream.ReadTimeout = 10000
  $buf = New-Object byte[] 65536
  $ms = New-Object IO.MemoryStream
  $headerEnd = -1
  while ($headerEnd -lt 0) {
    $n = $stream.Read($buf, 0, $buf.Length)
    if ($n -le 0) { return $null }
    $ms.Write($buf, 0, $n)
    $headerEnd = $script:Latin1.GetString($ms.GetBuffer(), 0, [int]$ms.Length).IndexOf("`r`n`r`n")
    if ($headerEnd -lt 0 -and $ms.Length -gt 65536) { return $null }
  }
  $all = $ms.ToArray()
  $headText = $script:Latin1.GetString($all, 0, $headerEnd)
  $headLines = $headText -split "`r`n"
  $first = $headLines[0] -split ' '
  if ($first.Count -lt 3) { return $null }
  $headers = @{}
  foreach ($l in ($headLines | Select-Object -Skip 1)) {
    $i = $l.IndexOf(':')
    if ($i -gt 0) { $headers[$l.Substring(0, $i).Trim().ToLower()] = $l.Substring($i + 1).Trim() }
  }
  $len = 0
  if ($headers.ContainsKey('content-length')) { $len = [int]$headers['content-length'] }
  if ($len -gt 10MB) { return @{ TooLarge = $true; Stream = $stream } }
  $bodyStart = $headerEnd + 4
  $body = New-Object IO.MemoryStream
  if ($all.Length -gt $bodyStart) { $body.Write($all, $bodyStart, $all.Length - $bodyStart) }
  while ($body.Length -lt $len) {
    $n = $stream.Read($buf, 0, $buf.Length)
    if ($n -le 0) { break }
    $body.Write($buf, 0, $n)
  }
  return @{ Method = $first[0]; Path = $first[1]; Headers = $headers; Body = [Text.Encoding]::UTF8.GetString($body.ToArray()); Stream = $stream }
}

function Invoke-Client($client) {
  $r = Read-Request $client
  if (-not $r) { return }
  $stream = $r.Stream
  if ($r.TooLarge) { Send-Response $stream 413 'text/plain' $null $null; return }
  # 自分(127.0.0.1:ポート)あてのリクエストだけに応答する(DNS リバインディング対策)
  $origin = "http://127.0.0.1:$($script:Port)"
  if ($r.Headers['host'] -ne "127.0.0.1:$($script:Port)") { Send-Response $stream 403 'text/plain' $null $null; return }
  if ($r.Headers.ContainsKey('origin') -and $r.Headers['origin'] -ne $origin) { Send-Response $stream 403 'text/plain' $null $null; return }
  $path = ($r.Path -split '\?')[0]
  if ($r.Method -eq 'GET' -and $path -eq '/') {
    Send-Response $stream 200 'text/html; charset=utf-8' $script:HtmlBytes @{ 'Content-Security-Policy' = $script:Csp }
    return
  }
  if ($r.Method -eq 'GET' -and $path -eq '/favicon.ico') { Send-Response $stream 204 $null $null $null; return }
  if ($path.StartsWith('/api/')) {
    if ($r.Method -ne 'POST') { Send-Response $stream 405 'text/plain' $null $null; return }
    if ($r.Headers['x-token'] -cne $script:Token) { Send-Response $stream 403 'text/plain' $null $null; return }
    $script:PageSeen = $true
    $script:LastSeen = [DateTime]::UtcNow
    $action = $path.Substring(5)
    try {
      $req = $null
      if ($r.Body) { $req = $r.Body | ConvertFrom-Json }
      if ($null -eq $req) { $req = [pscustomobject]@{} }
      $result = Invoke-Api $action $req
    } catch {
      $result = @{ ok = $false; error = $_.Exception.Message }
    }
    Send-Json $stream $result
    $script:LastSeen = [DateTime]::UtcNow
    return
  }
  Send-Response $stream 404 'text/plain' $null $null
}

function Open-Browser([string]$url) {
  $candidates = @()
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if ($base) { $candidates += (Join-Path $base 'Google\Chrome\Application\chrome.exe') }
  }
  foreach ($c in $candidates) {
    if (Test-Path -LiteralPath $c) {
      Start-Process -FilePath $c -ArgumentList @("--app=$url")
      return
    }
  }
  Write-Warning 'Chrome が見つからないため、既定のブラウザーで開きます。'
  Start-Process $url
}

# ---------- 画面(HTML) ----------
$script:Csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
$Html = @'
<!doctype html>
<html lang="ja">
<head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DB Viewer</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23137c8b'/%3E%3Cg fill='none' stroke='%23fff' stroke-width='2.2'%3E%3Cellipse cx='16' cy='9' rx='8' ry='3'/%3E%3Cpath d='M8 9v14c0 1.7 3.6 3 8 3s8-1.3 8-3V9M8 16c0 1.7 3.6 3 8 3s8-1.3 8-3'/%3E%3C/g%3E%3C/svg%3E">
<style>
[data-theme="light"]{
  color-scheme:light;
  --bg:#f4f5f7;--panel:#ffffff;--panel2:#eceef2;--line:#dcdfe6;--text:#1f2430;--muted:#667085;
  --accent:#137c8b;--accent-soft:#e1f2f4;--danger:#b42318;--hover:#e6e8ee;--stripe:#f8f9fb;
}
[data-theme="dark"]{
  color-scheme:dark;
  --bg:#15181e;--panel:#1c2027;--panel2:#242933;--line:#323844;--text:#e3e6ec;--muted:#98a1b2;
  --accent:#4fc1cf;--accent-soft:#163a40;--danger:#f97066;--hover:#2b313c;--stripe:#20252d;
}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--text);overflow:hidden;font:13px/1.5 system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI","Meiryo",sans-serif;display:grid;grid-template-rows:44px minmax(0,1fr)}
button,input,select,textarea{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
header{display:flex;align-items:center;gap:6px;padding:0 10px;background:var(--panel);border-bottom:1px solid var(--line);min-width:0}
.brand{font-weight:700;margin:0 10px 0 6px;white-space:nowrap}.brand b{color:var(--accent)}
#connInfo{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#connInfo b{color:var(--text);font-weight:600}
.grow{flex:1}
.btn{height:30px;padding:0 12px;border:1px solid var(--line);border-radius:6px;background:var(--panel);cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:6px}
.btn:hover:not(:disabled){background:var(--hover)}
.btn:disabled{opacity:.45;cursor:default}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--panel);font-weight:700}
.btn.primary:hover:not(:disabled){filter:brightness(1.08);background:var(--accent)}
.btn.danger{color:var(--danger);border-color:var(--danger)}
.btn.sm{height:28px;padding:0 10px}
.btn.ghost{border-color:transparent;background:none}
input.txt,select.sel,textarea.txt{border:1px solid var(--line);border-radius:6px;background:var(--bg);padding:0 9px;height:32px;min-width:0;outline:0}
input.txt:focus,select.sel:focus,textarea.txt:focus{border-color:var(--accent)}
select.sel{background:var(--panel);padding:0 6px}
main{min-height:0;min-width:0;display:flex}
/* 接続画面 */
#login{flex:1;overflow:auto;display:flex;align-items:flex-start;justify-content:center;padding:6vh 16px 24px}
.card{width:min(460px,100%);background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:22px 24px;display:flex;flex-direction:column;gap:6px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
.card h1{margin:0;font-size:20px}
.card .lead{margin:0 0 10px;color:var(--muted)}
.card label{font-size:12px;color:var(--muted);margin-top:6px}
.card label.ck{display:flex;align-items:center;gap:6px;color:var(--text);font-size:13px}
.card .line{display:flex;gap:6px}
.card .line select{flex:1}
.card .actions{display:flex;justify-content:flex-end;margin-top:12px}
.warn,.errbox{border-radius:8px;padding:9px 12px;white-space:pre-wrap;overflow-wrap:anywhere}
.warn{background:#fff4e5;color:#7a4b00;border:1px solid #f3c27a}
[data-theme="dark"] .warn{background:#3a2a10;color:#f7c97a;border-color:#7a5520}
.errbox{background:#fdecea;color:var(--danger);border:1px solid #f4b4ad;font:12px/1.5 ui-monospace,Consolas,Menlo,monospace}
[data-theme="dark"] .errbox{background:#3a1a18;border-color:#7a302a}
.note{color:var(--muted);font-size:12px;margin:8px 0 0}
/* 本体 */
#app{flex:1;display:flex;min-width:0;min-height:0}
#side{width:270px;flex:none;background:var(--panel);border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
.side-top{padding:10px;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--line)}
.side-top select,.side-top input{width:100%}
#tableList{flex:1;overflow:auto;padding:4px 0 20px}
.trow{display:flex;align-items:center;gap:7px;padding:4px 12px;cursor:pointer;min-width:0}
.trow:hover{background:var(--hover)}
.trow.sel{background:var(--accent-soft);color:var(--accent)}
.trow .tn{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.trow .tc{color:var(--muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.trow.sel .tc{color:inherit;opacity:.8}
.tcopy{flex:none;width:24px;height:22px;padding:0;border:0;border-radius:4px;background:none;color:var(--muted);cursor:pointer;opacity:0;display:flex;align-items:center;justify-content:center}
.tcopy svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.trow:hover .tcopy,.tcopy:focus-visible{opacity:1}
.tcopy:hover{background:var(--panel2);color:var(--text)}
@media (hover:none){.tcopy{opacity:1}}
#objCopy{display:flex;gap:2px;flex:none;margin-left:auto}
.badge{flex:none;font-size:10px;font-weight:700;padding:0 5px;border-radius:4px;border:1px solid currentColor;line-height:16px;color:var(--muted)}
.badge.view{color:#7a5af5}
.side-foot{padding:6px 12px;color:var(--muted);font-size:12px;border-top:1px solid var(--line)}
.side-empty{padding:16px 14px;color:var(--muted)}
#content{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
#tabs{display:flex;align-items:center;height:38px;flex:none;background:var(--panel2);border-bottom:1px solid var(--line);padding:0 6px 0 0}
.tab{height:100%;padding:0 16px;border:0;background:none;cursor:pointer;color:var(--muted);border-right:1px solid var(--line)}
.tab.on{background:var(--panel);color:var(--text);box-shadow:inset 0 2px 0 var(--accent);font-weight:600}
#objTitle{padding:0 10px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#objTitle b{color:var(--text)}
.panel{flex:1;min-height:0;display:flex;flex-direction:column;background:var(--panel)}
.placeholder{flex:1;display:flex;align-items:center;justify-content:center;color:var(--muted);padding:24px;text-align:center}
.filters{padding:10px 12px 8px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:6px}
.frow{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.frow select.col{width:220px}
.frow select.op{width:190px}
.frow input.val{flex:1;min-width:140px}
.frow .tilde{color:var(--muted)}
.frow .x{width:30px;height:30px;padding:0;justify-content:center}
.frow .x:hover{color:var(--danger);border-color:var(--danger)}
.fbar{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.bar{display:flex;align-items:center;gap:6px;padding:7px 12px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.bar .info{color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.grid-wrap{flex:1;overflow:auto;min-height:0;position:relative}
table.grid{border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums}
table.grid th,table.grid td{padding:5px 10px;border-bottom:1px solid var(--line);border-right:1px solid var(--line);white-space:nowrap;max-width:420px;overflow:hidden;text-overflow:ellipsis;text-align:left;vertical-align:top}
table.grid th{position:sticky;top:0;z-index:1;background:var(--panel2);font-weight:600}
table.grid th.sortable{cursor:pointer;user-select:none}
table.grid th.sortable:hover{background:var(--hover)}
table.grid th .ar{color:var(--accent);margin-left:4px}
table.grid tbody tr:nth-child(even) td{background:var(--stripe)}
table.grid tbody tr:hover td{background:var(--hover)}
table.grid td.num{text-align:right}
table.grid td.null{color:var(--muted);font-style:italic;font-size:11px}
table.grid .rn{color:var(--muted);text-align:right;background:var(--panel2)!important;position:sticky;left:0;z-index:1}
table.grid th.rn{z-index:2}
table.grid td.dim{color:var(--muted)}
.empty{padding:28px;color:var(--muted);text-align:center}
#sqlBox{border-top:1px solid var(--line);padding:6px 12px;flex:none}
#sqlBox summary{cursor:pointer;color:var(--muted)}
#sqlBox pre{margin:6px 0;max-height:160px;overflow:auto;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:8px 10px;font:12px/1.5 ui-monospace,Consolas,Menlo,monospace;white-space:pre-wrap}
#sqlText{width:100%;height:100%;min-height:120px;padding:10px 12px;resize:none;font:13px/1.6 ui-monospace,Consolas,Menlo,monospace;border:0;border-radius:0;background:var(--bg)}
/* 履歴と保存した SQL */
.sql-wrap{flex:1;display:flex;min-height:0}
.sql-side{width:270px;flex:none;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--line);background:var(--panel)}
.sql-main{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
.ss-head{display:flex;align-items:center;justify-content:space-between;height:34px;padding:0 6px 0 12px;font-size:12px;font-weight:700;color:var(--muted);border-bottom:1px solid var(--line);background:var(--panel2);flex:none}
.ss-list{overflow:auto;min-height:0}
#histList{flex:0 0 38%;border-bottom:1px solid var(--line)}
#libTree{flex:1;padding-bottom:20px}
#libTree.drop-root{box-shadow:inset 0 0 0 2px var(--accent)}
.ss-empty{padding:12px 14px;color:var(--muted);font-size:12px}
.hrow{display:flex;align-items:center;gap:6px;padding:4px 6px 4px 12px;cursor:pointer;min-width:0}
.hrow:hover{background:var(--hover)}
.hrow .hs{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12px ui-monospace,Consolas,Menlo,monospace}
.hrow .ht{flex:none;color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
.ib{flex:none;width:22px;height:22px;padding:0;border:0;border-radius:4px;background:none;color:var(--muted);cursor:pointer;display:none;align-items:center;justify-content:center}
.ib svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.hrow:hover .ib,.ib:focus-visible{display:flex}
.hrow:hover .ht{display:none}
.ib:hover{background:var(--panel2);color:var(--text)}
@media (hover:none){.ib{display:flex}}
.lrow{display:flex;align-items:center;gap:5px;height:26px;padding-right:8px;cursor:pointer;white-space:nowrap;min-width:0}
.lrow:hover{background:var(--hover)}
.lrow.sel{background:var(--accent-soft);color:var(--accent)}
.lrow.drop{box-shadow:inset 0 0 0 2px var(--accent)}
.lrow .tw{width:12px;flex:none;color:var(--muted);font-size:9px;text-align:center}
.lrow .li{display:flex;flex:none}
.lrow .li svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.lrow.folder .li{color:#c99a2e}
.lrow .ln{overflow:hidden;text-overflow:ellipsis}
.modal .ml{font-size:12px;color:var(--muted);margin-top:4px}
.modal select.sel{width:100%;height:34px}
#ctx{position:fixed;z-index:65;min-width:190px;background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:4px;box-shadow:0 8px 28px rgba(0,0,0,.28)}
#ctx button{display:block;width:100%;padding:6px 10px;border:0;border-radius:4px;background:none;cursor:pointer;text-align:left}
#ctx button:hover,#ctx button:focus-visible{background:var(--hover);outline:0}
#ctx button.danger{color:var(--danger)}
#ctx hr{border:0;border-top:1px solid var(--line);margin:4px 0}
.modal input.txt{width:100%;height:34px;font-size:14px}
.sql-top{height:32%;min-height:120px;display:flex;flex-direction:column;border-bottom:1px solid var(--line)}
kbd{font:11px ui-monospace,Consolas,Menlo,monospace;background:var(--panel2);border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:0 5px}
/* 実行中・通知・モーダル */
#busy{position:fixed;inset:0;z-index:70;display:flex;align-items:center;justify-content:center;background:rgba(10,12,16,.18);cursor:progress}
#busy div{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 22px;display:flex;align-items:center;gap:12px;box-shadow:0 10px 30px rgba(0,0,0,.25)}
.spin{width:18px;height:18px;border-radius:50%;border:3px solid var(--accent-soft);border-top-color:var(--accent);animation:sp .8s linear infinite}
@keyframes sp{to{transform:rotate(360deg)}}
#toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:80;display:flex;flex-direction:column;gap:6px;align-items:center;pointer-events:none}
#toast div{background:var(--text);color:var(--panel);padding:7px 14px;border-radius:7px;max-width:70vw;box-shadow:0 6px 20px rgba(0,0,0,.3);white-space:pre-wrap}
#toast div.err{background:var(--danger);color:#fff}
.overlay{position:fixed;inset:0;z-index:60;background:rgba(10,12,16,.5);display:flex;align-items:flex-start;justify-content:center;padding:8vh 16px 16px}
.modal{background:var(--panel);border:1px solid var(--line);border-radius:10px;width:min(640px,100%);max-height:100%;display:flex;flex-direction:column;box-shadow:0 18px 50px rgba(0,0,0,.35)}
.modal h2{font-size:15px;margin:0;padding:14px 18px 8px;overflow-wrap:anywhere}
.modal .mb{padding:2px 18px 10px;overflow:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:8px}
.modal .mf{padding:10px 18px 14px;display:flex;justify-content:flex-end;gap:8px}
.modal textarea{width:100%;height:46vh;resize:vertical;padding:8px 10px;font:12px/1.5 ui-monospace,Consolas,Menlo,monospace;background:var(--bg);border:1px solid var(--line);border-radius:6px}
#ended{flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;color:var(--muted);padding:24px;text-align:center}
#ended h1{color:var(--text);font-size:20px;margin:0}
</style>
</head>
<body>
<header>
  <div class="brand">DB <b>Viewer</b></div>
  <span id="connInfo"></span>
  <span class="grow"></span>
  <button class="btn ghost" id="btnDisconnect" hidden>切断</button>
  <button class="btn ghost" id="btnTheme" title="テーマ切り替え">テーマ</button>
  <button class="btn ghost" id="btnQuit" title="DB Viewer を終了します">終了</button>
</header>
<main>
  <section id="login" hidden>
    <div class="card">
      <h1>データベースに接続</h1>
      <p class="lead">Oracle データベースの中身を、SQL を書かずに見られます。</p>
      <div id="sqlplusWarn" class="warn" hidden></div>
      <label for="profile">保存した接続</label>
      <div class="line"><select id="profile" class="sel"></select><button id="delProfile" class="btn" type="button">削除</button></div>
      <label for="cUser">ユーザー名</label>
      <input id="cUser" class="txt" autocomplete="off" spellcheck="false">
      <label for="cPass">パスワード</label>
      <input id="cPass" class="txt" type="password" autocomplete="off">
      <label for="cConn">接続先</label>
      <input id="cConn" class="txt" autocomplete="off" spellcheck="false" placeholder="例: dbserver:1521/ORCLPDB または TNS 名">
      <label class="ck"><input type="checkbox" id="cSave" checked> この接続を保存する(パスワードは保存しません)</label>
      <label for="cName">保存名</label>
      <input id="cName" class="txt" autocomplete="off" placeholder="例: 販売管理(参照用)">
      <div id="loginErr" class="errbox" hidden></div>
      <div class="actions"><button id="btnConnect" class="btn primary">接続</button></div>
      <p class="note">データの書き換えを防ぐため、実行できる SQL は SELECT だけです。参照専用のユーザーで接続すると、より安心です。</p>
    </div>
  </section>
  <section id="app" hidden>
    <aside id="side">
      <div class="side-top">
        <select id="schema" class="sel" title="スキーマ"></select>
        <input id="tableFilter" class="txt" placeholder="テーブル名・コメントで絞り込む" spellcheck="false">
      </div>
      <div id="tableList"></div>
      <div class="side-foot" id="tableCount"></div>
    </aside>
    <div id="content">
      <div id="tabs">
        <button class="tab on" data-tab="data">データ</button>
        <button class="tab" data-tab="cols">列の定義</button>
        <button class="tab" data-tab="sql">SQL</button>
        <span id="objTitle"></span>
        <span id="objCopy" hidden><button class="btn sm ghost" id="copyName" title="テーブル名をコピーします">名前をコピー</button><button class="btn sm ghost" id="copyFull" title="スキーマ名.テーブル名 の形でコピーします">スキーマ付きでコピー</button></span>
      </div>
      <div class="panel" id="p-data">
        <div id="noTable" class="placeholder">左の一覧からテーブルを選んでください。</div>
        <div id="dataArea" class="panel" hidden>
          <div class="filters">
            <div id="filterRows"></div>
            <div class="fbar">
              <button id="addFilter" class="btn sm">+ 条件を追加</button>
              <select id="match" class="sel"><option value="all">すべての条件を満たす</option><option value="any">いずれかの条件を満たす</option></select>
              <button id="applyFilter" class="btn sm primary">絞り込む</button>
              <button id="clearFilter" class="btn sm">条件をクリア</button>
            </div>
          </div>
          <div class="bar" id="dataBar"></div>
          <div class="grid-wrap" id="gridData"></div>
          <details id="sqlBox"><summary>実行した SQL</summary><pre id="genSql"></pre><button id="toSqlTab" class="btn sm">SQL タブで編集する</button></details>
        </div>
      </div>
      <div class="panel" id="p-cols" hidden>
        <div id="noTable2" class="placeholder">左の一覧からテーブルを選んでください。</div>
        <div class="grid-wrap" id="gridCols" hidden></div>
      </div>
      <div class="panel" id="p-sql" hidden>
        <div class="sql-wrap">
        <aside class="sql-side">
          <div class="ss-head"><span>最近実行した SQL</span><button id="clearHist" class="btn sm ghost" title="履歴をすべて消す">消去</button></div>
          <div id="histList" class="ss-list"></div>
          <div class="ss-head"><span>保存した SQL</span><button id="newFolder" class="btn sm ghost" title="新しいフォルダを作る">+ フォルダ</button></div>
          <div id="libTree" class="ss-list"></div>
        </aside>
        <div class="sql-main">
        <div class="sql-top"><textarea id="sqlText" class="txt" spellcheck="false" placeholder="SELECT * FROM 表名 WHERE ...&#10;&#10;Ctrl+Enter で実行します。実行できるのは SELECT と WITH で始まる1文だけです。"></textarea></div>
        <div class="bar" id="sqlBar"></div>
        <div class="grid-wrap" id="gridSql"><div class="empty">SQL を入力して「実行」を押してください。</div></div>
        </div>
        </div>
      </div>
    </div>
  </section>
  <section id="ended" hidden><h1>DB Viewer を終了しました</h1><p>このウィンドウを閉じてください。</p></section>
</main>
<div id="busy" hidden><div><span class="spin"></span><span id="busyText">実行中…</span></div></div>
<div id="toast" aria-live="polite"></div>
<script>
(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

/* ---------- 合言葉(トークン) ---------- */
// PowerShell が URL の # の後ろに付けた合言葉を、このタブの中だけに覚えて URL からは消す
let TOKEN = '';
try {
  const m = /[#&]t=([0-9a-f]+)/.exec(location.hash);
  if (m) { TOKEN = m[1]; sessionStorage.setItem('dbv-token', TOKEN); history.replaceState(null, '', location.pathname); }
  else TOKEN = sessionStorage.getItem('dbv-token') || '';
} catch { const m = /[#&]t=([0-9a-f]+)/.exec(location.hash); if (m) TOKEN = m[1]; }

/* ---------- 通知と実行中の表示 ---------- */
function toast(msg, err = false) {
  const d = el('div', err ? 'err' : '', msg); $('#toast').append(d);
  setTimeout(() => d.remove(), err ? 6000 : 2600);
}
let busyCount = 0, busyTimer = 0;
function busy(on, text) {
  busyCount += on ? 1 : -1;
  if (on && text) $('#busyText').textContent = text;
  clearTimeout(busyTimer);
  if (busyCount > 0) busyTimer = setTimeout(() => { $('#busy').hidden = false; }, 150);
  else { $('#busy').hidden = true; $('#busyText').textContent = '実行中…'; }
}

/* ---------- PowerShell への依頼 ---------- */
let ended = false;
async function api(action, body = {}, quiet = false) {
  if (ended) throw new Error('DB Viewer は終了しています。');
  if (!quiet) busy(true);
  try {
    let r;
    try {
      r = await fetch('/api/' + action, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-Token': TOKEN }, body: JSON.stringify(body) });
    } catch {
      throw new Error('DB Viewer(PowerShell)に接続できません。PowerShell の画面が閉じられていないか確認し、起動し直してください。');
    }
    if (r.status === 403) throw new Error('認証に失敗しました。PowerShell の画面に表示された URL から開き直してください。');
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '失敗しました。');
    return j;
  } finally { if (!quiet) busy(false); }
}

/* ---------- 結果の読み取り(sqlplus の CSV または HTML) ---------- */
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false, quoted = false;
  const push = () => { row.push(!quoted && /^-?\.\d/.test(f) ? f.replace('.', '0.') : f); f = ''; quoted = false; }; // sqlplus は 0.5 を .5 と書く
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') { q = true; quoted = true; }
    else if (c === ',') push();
    else if (c === '\r') { /* 行末の CR は無視する */ }
    else if (c === '\n') { push(); rows.push(row); row = []; }
    else f += c;
  }
  if (f !== '' || quoted || row.length) { push(); rows.push(row); }
  return rows;
}
function parseResult(format, data) {
  let header = null; const rows = [];
  if (format === 'html') {
    // DOMParser の文書は画面に表示されず、画像などの読み込みも起きない
    const doc = new DOMParser().parseFromString(data, 'text/html');
    for (const tr of doc.querySelectorAll('tr')) {
      const cells = [...tr.children].filter((c) => c.tagName === 'TH' || c.tagName === 'TD');
      if (!cells.length) continue;
      const vals = cells.map((c) => c.textContent.replace(/^\s+|\s+$/g, '').replace(/^(-?)\.(\d+)$/, '$10.$2'));
      if (cells[0].tagName === 'TH') { if (!header) header = vals; } else rows.push(vals);
    }
  } else {
    const all = parseCsv(data).filter((r) => !(r.length === 1 && r[0] === ''));
    if (all.length) {
      header = all[0]; const key = header.join('\u0001');
      for (const r of all.slice(1)) if (r.join('\u0001') !== key) rows.push(r); // 5万行ごとに繰り返される見出しを除く
    }
  }
  header = header || [];
  if (header[header.length - 1] === 'RN__') { header.pop(); rows.forEach((r) => r.pop()); }
  return { columns: header, rows };
}
const toObjects = (res) => res.rows.map((r) => Object.fromEntries(res.columns.map((c, i) => [c, r[i] ?? ''])));
async function run(sql, offset = 0, limit = 100) {
  const j = await api('run', { sql, offset, limit });
  return parseResult(j.format, j.data);
}

/* ---------- SQL の組み立て ---------- */
const qi = (s) => '"' + String(s).replace(/"/g, '""') + '"';
const ql = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const SHOWABLE = /^(VARCHAR2|NVARCHAR2|CHAR|NCHAR|NUMBER|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|DATE|TIMESTAMP.*|INTERVAL.*|CLOB|NCLOB|LONG|RAW|ROWID|UROWID)$/;
function kindOf(t) {
  if (/^(NUMBER|FLOAT|BINARY_FLOAT|BINARY_DOUBLE)$/.test(t)) return 'num';
  if (t === 'DATE') return 'date';
  if (/^TIMESTAMP/.test(t)) return 'ts';
  if (/^(CLOB|NCLOB)$/.test(t)) return 'lob';
  if (/^(VARCHAR2|NVARCHAR2|CHAR|NCHAR)$/.test(t)) return 'text';
  return 'other';
}
const sortable = (c) => c && ['num', 'date', 'ts', 'text'].includes(kindOf(c.type)) || (c && /^(RAW|ROWID|INTERVAL)/.test(c.type));
const OPS = {
  eq: '= 等しい', ne: '≠ 等しくない', gt: '> より大きい', ge: '≥ 以上', lt: '< より小さい', le: '≤ 以下',
  contains: '含む', notcontains: '含まない', starts: 'で始まる', ends: 'で終わる', null: '空(NULL)', notnull: '空でない',
  between: '範囲(以上〜以下)', ymd: '日付の範囲(yyyymmdd)',
};
const isRange = (op) => op === 'between' || op === 'ymd';
function opsFor(t) {
  const k = kindOf(t);
  if (k === 'text') return ['contains', 'eq', 'ne', 'starts', 'ends', 'notcontains', 'between', 'ymd', 'null', 'notnull'];
  if (k === 'lob') return ['contains', 'starts', 'ends', 'notcontains', 'null', 'notnull'];
  if (k === 'num') return ['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'between', 'ymd', 'null', 'notnull'];
  if (k === 'date' || k === 'ts') return ['eq', 'ge', 'le', 'gt', 'lt', 'ne', 'between', 'null', 'notnull'];
  return ['null', 'notnull'];
}
/** 表示できない型は、型名を示す文字に置き換えて取り出す */
function selectItem(c) {
  const n = qi(c.name);
  if (SHOWABLE.test(c.type)) return n;
  if (c.type === 'BLOB') return `CASE WHEN ${n} IS NULL THEN NULL ELSE '(BLOB ' || DBMS_LOB.GETLENGTH(${n}) || ' バイト)' END AS ${n}`;
  if (c.type === 'LONG RAW') return `'(LONG RAW)' AS ${n}`;
  return `CASE WHEN ${n} IS NULL THEN NULL ELSE ${ql('(' + c.type + ')')} END AS ${n}`;
}
/** 入力した値を、列の型に合った SQL の値にする。日付だけの入力なら dateOnly が真 */
function literalFor(v, col, k) {
  if (v.length > 1000) throw new Error(`「${col.name}」の条件の値が長すぎます。`);
  if (k === 'num') {
    if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(v)) throw new Error(`「${col.name}」には数値を入力してください。`);
    return { sql: v };
  }
  if (k === 'date' || k === 'ts') {
    const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
    if (!m) throw new Error(`「${col.name}」には日付を「2026-04-01」か「2026-04-01 09:30:00」の形で入力してください。`);
    const p2 = (x) => String(x || 0).padStart(2, '0');
    const s = `${m[1]}-${p2(m[2])}-${p2(m[3])} ${p2(m[4])}:${p2(m[5])}:${p2(m[6])}`;
    return { sql: `${k === 'ts' ? 'TO_TIMESTAMP' : 'TO_DATE'}('${s}', 'YYYY-MM-DD HH24:MI:SS')`, dateOnly: !m[4] };
  }
  return { sql: ql(v) };
}
/** yyyymmdd の形にそろえる。20260401、2026/4/1、2026-04-01 を受け付け、日付として正しいか確かめる */
function toYmd(v, name) {
  const t = v.trim(), m = /^(\d{4})[-/.]?(\d{1,2})[-/.]?(\d{1,2})$/.exec(t);
  const bad = () => new Error(`「${name}」の日付は「20260401」か「2026/4/1」の形で入力してください。`);
  if (!m || (/^\d+$/.test(t) && t.length !== 8)) throw bad();
  const y = +m[1], mo = +m[2], d = +m[3], dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) throw bad();
  return `${m[1]}${String(mo).padStart(2, '0')}${String(d).padStart(2, '0')}`;
}
function condSql(f, col) {
  const c = qi(col.name), k = kindOf(col.type);
  if (f.op === 'null') return `${c} IS NULL`;
  if (f.op === 'notnull') return `${c} IS NOT NULL`;
  if (isRange(f.op)) { // 範囲。片方だけなら「以上」か「以下」になる
    const from = (f.value || '').trim(), to = (f.value2 || '').trim();
    if (!from && !to) throw new Error(`「${col.name}」の範囲を入力してください。`);
    const side = (v, upper) => {
      // yyyymmdd は文字(または数値)のまま比べる。TO_DATE を使わないので、日付でない値が混ざっていてもエラーにならない
      if (f.op === 'ymd') { const y = toYmd(v, col.name); return `${c} ${upper ? '<=' : '>='} ${k === 'num' ? y : ql(y)}`; }
      const lit = literalFor(v, col, k);
      if (upper && lit.dateOnly) return `${c} < ${lit.sql} + 1`; // 日付だけなら、その日の終わりまで含める
      return `${c} ${upper ? '<=' : '>='} ${lit.sql}`;
    };
    return [from && side(from, false), to && side(to, true)].filter(Boolean).join(' AND ');
  }
  const v = f.value.trim();
  if (v === '') throw new Error(`「${col.name}」の条件の値を入力してください。`);
  if (v.length > 1000) throw new Error(`「${col.name}」の条件の値が長すぎます。`);
  const like = (pat, not) => not ? `(${c} NOT LIKE ${ql(pat)} ESCAPE '\\' OR ${c} IS NULL)` : `${c} LIKE ${ql(pat)} ESCAPE '\\'`;
  const e = v.replace(/[\\%_]/g, '\\$&');
  if (f.op === 'contains') return like(`%${e}%`);
  if (f.op === 'notcontains') return like(`%${e}%`, true);
  if (f.op === 'starts') return like(`${e}%`);
  if (f.op === 'ends') return like(`%${e}`);
  const lit = literalFor(v, col, k), val = lit.sql;
  if (lit.dateOnly && (f.op === 'eq' || f.op === 'ne')) { // 日付だけなら、その日の 0 時から 24 時までを指す
    const day = `${c} >= ${val} AND ${c} < ${val} + 1`;
    return f.op === 'eq' ? `(${day})` : `(NOT (${day}) OR ${c} IS NULL)`;
  }
  const sym = { eq: '=', gt: '>', ge: '>=', lt: '<', le: '<=' }[f.op];
  if (f.op === 'ne') return `(${c} <> ${val} OR ${c} IS NULL)`;
  if (sym) return `${c} ${sym} ${val}`;
  throw new Error('条件が正しくありません。');
}

/* ---------- 状態 ---------- */
const S = {
  user: '', schema: '', tables: [], table: null, cols: [], pk: [],
  filters: [], applied: [], match: 'all', sort: null, offset: 0, limit: 100, hasMore: false, result: null, count: null,
  sql: { text: '', run: '', offset: 0, limit: 100, hasMore: false, result: null },
};
function whereSql(filters, match) {
  const parts = filters.map((f) => '(' + condSql(f, S.cols.find((c) => c.name === f.col)) + ')');
  return parts.join(match === 'any' ? '\n   OR ' : '\n  AND ');
}
function fromWhere() {
  let s = `FROM ${qi(S.schema)}.${qi(S.table.name)}`;
  const w = whereSql(S.applied, S.match);
  if (w) s += `\nWHERE ${w}`;
  return s;
}
function browseSql() {
  let s = `SELECT ${S.cols.map(selectItem).join(',\n       ')}\n${fromWhere()}`;
  if (S.sort) s += `\nORDER BY ${qi(S.sort.col)} ${S.sort.dir === 'desc' ? 'DESC' : 'ASC'}`;
  else if (S.pk.length) s += `\nORDER BY ${S.pk.map(qi).join(', ')}`; // 並べ替えがなければ主キー順にして、ページ送りの結果を安定させる
  return s;
}

/* ---------- 表の描画 ---------- */
function renderGrid(box, res, o = {}) {
  box._res = res;
  if (!res.columns.length) { box.innerHTML = `<div class="empty">${esc(o.empty || '該当するデータはありません。')}</div>`; return; }
  const isNum = res.columns.map((_, j) => res.rows.length > 0 && res.rows.every((r) => r[j] === '' || /^[-+]?\d*\.?\d+([eE][-+]?\d+)?$/.test(r[j])));
  let h = '<table class="grid"><thead><tr><th class="rn">#</th>';
  res.columns.forEach((c, j) => {
    const can = o.sortCol && o.sortCol(c);
    const ar = o.sort && o.sort.col === c ? `<span class="ar">${o.sort.dir === 'desc' ? '▼' : '▲'}</span>` : '';
    const tip = o.titles && o.titles[c] ? ` title="${esc(o.titles[c])}"` : can ? ' title="クリックで並べ替え"' : '';
    h += `<th${can ? ` class="sortable" data-col="${esc(c)}"` : ''}${tip}>${esc(c)}${ar}</th>`;
  });
  h += '</tr></thead><tbody>';
  res.rows.forEach((r, i) => {
    h += `<tr data-r="${i}"><td class="rn">${(o.offset || 0) + i + 1}</td>`;
    res.columns.forEach((_, j) => {
      const v = r[j] ?? '';
      if (v === '') h += '<td class="null">NULL</td>';
      else h += `<td${isNum[j] ? ' class="num"' : ''}>${esc(v.length > 300 ? v.slice(0, 300) + '…' : v)}</td>`;
    });
    h += '</tr>';
  });
  if (!res.rows.length) h += `<tr><td class="rn"></td><td class="dim" colspan="${res.columns.length}">${esc(o.empty || '該当するデータはありません。')}</td></tr>`;
  box.innerHTML = h + '</tbody></table>';
}
// セルをダブルクリックすると、値の全体を表示する
function showCell(box, e) {
  const td = e.target.closest('td'), tr = td && td.parentElement;
  if (!td || !tr || tr.dataset.r == null || td.cellIndex < 1) return;
  const res = box._res, col = res.columns[td.cellIndex - 1], v = res.rows[+tr.dataset.r][td.cellIndex - 1] ?? '';
  const ov = el('div', 'overlay'), m = el('div', 'modal');
  const ta = el('textarea'); ta.readOnly = true; ta.value = v === '' ? '(NULL)' : v;
  const mb = el('div', 'mb'); mb.append(ta);
  const mf = el('div', 'mf');
  const copy = el('button', 'btn', 'コピー'); copy.onclick = async () => { try { await navigator.clipboard.writeText(v); toast('コピーしました'); } catch { ta.select(); document.execCommand('copy'); toast('コピーしました'); } };
  const close = el('button', 'btn primary', '閉じる'); const done = () => ov.remove(); close.onclick = done;
  mf.append(copy, close);
  m.append(el('h2', '', `${col}(${v.length} 文字)`), mb, mf); ov.append(m);
  ov.addEventListener('mousedown', (ev) => { if (ev.target === ov) done(); });
  ov.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') done(); });
  document.body.append(ov); close.focus();
}
['#gridData', '#gridSql', '#gridCols'].forEach((s) => $(s).addEventListener('dblclick', (e) => showCell($(s), e)));

/* ---------- ページ送りの帯 ---------- */
function bar(box, o) {
  box.replaceChildren();
  const prev = el('button', 'btn sm', '前へ'), next = el('button', 'btn sm', '次へ'), info = el('span', 'info');
  const size = el('select', 'sel'); size.title = '1ページの件数';
  for (const n of [50, 100, 500, 1000]) size.append(new Option(`${n} 件ずつ`, n));
  size.value = String(o.limit);
  prev.disabled = !o.ready || o.offset === 0; next.disabled = !o.ready || !o.hasMore;
  const shown = o.rows || 0;
  info.textContent = !o.ready ? '' : shown ? `${o.offset + 1} – ${o.offset + shown} 件目${o.total != null ? ` / 全 ${o.total} 件` : o.hasMore ? '' : ' (ここまで)'}` : '0 件';
  prev.onclick = () => o.go(Math.max(0, o.offset - o.limit)); next.onclick = () => o.go(o.offset + o.limit);
  size.onchange = () => o.size(+size.value);
  box.append(...(o.lead || []), prev, info, next, size, el('span', 'grow'), ...(o.tail || []));
}

/* ---------- 接続画面 ---------- */
let profiles = [];
function fillProfiles(sel) {
  const p = $('#profile'); p.replaceChildren(new Option('(新しい接続)', ''));
  for (const x of profiles) p.append(new Option(`${x.name}(${x.user}@${x.connect || '既定'})`, x.name));
  p.value = sel && profiles.some((x) => x.name === sel) ? sel : '';
  $('#delProfile').disabled = !p.value;
}
$('#profile').onchange = () => {
  const x = profiles.find((p) => p.name === $('#profile').value);
  $('#delProfile').disabled = !x;
  if (x) { $('#cUser').value = x.user; $('#cConn').value = x.connect; $('#cName').value = x.name; $('#cPass').value = ''; $('#cPass').focus(); }
};
$('#delProfile').onclick = async () => {
  const name = $('#profile').value; if (!name || !confirm(`保存した接続「${name}」を削除しますか?`)) return;
  try { profiles = (await api('deleteProfile', { name })).profiles || []; fillProfiles(''); toast('削除しました'); } catch (e) { toast(e.message, true); }
};
$('#cSave').onchange = () => { $('#cName').disabled = !$('#cSave').checked; };
async function connect() {
  $('#loginErr').hidden = true;
  const body = { user: $('#cUser').value.trim(), password: $('#cPass').value, connect: $('#cConn').value.trim(), save: $('#cSave').checked, name: $('#cName').value.trim() };
  if (body.save && !body.name) body.name = `${body.user}@${body.connect || '既定'}`;
  try {
    busy(true, '接続しています…');
    const j = await api('connect', body);
    $('#cPass').value = '';
    profiles = j.profiles || [];
    fillProfiles(body.save ? body.name : $('#profile').value); // 切断したときに、この接続を選んだ状態で戻れるように
    await enterApp({ user: j.user, connect: body.connect, name: body.name });
  } catch (e) { $('#loginErr').textContent = e.message; $('#loginErr').hidden = false; }
  finally { busy(false); }
}
$('#btnConnect').onclick = connect;
for (const id of ['#cUser', '#cPass', '#cConn', '#cName']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) connect(); });
function showLogin() {
  $('#app').hidden = true; $('#login').hidden = false; $('#btnDisconnect').hidden = true; $('#connInfo').textContent = '';
  fillProfiles($('#profile').value);
  setTimeout(() => ($('#profile').value ? $('#cPass') : $('#cUser')).focus(), 0);
}

/* ---------- クリップボード ---------- */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); } catch { // 使えないときは選択してコピーする
    const ta = el('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  toast(`${text} をコピーしました`);
}
const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';

/* ---------- テーブル一覧 ---------- */
async function enterApp(c) {
  S.user = c.user;
  $('#connInfo').innerHTML = `<b>${esc(c.user)}</b> @ ${esc(c.connect || '既定の接続先')}`;
  $('#login').hidden = true; $('#app').hidden = false; $('#btnDisconnect').hidden = false;
  resetTable();
  const res = await run("SELECT owner FROM all_tab_comments WHERE table_name NOT LIKE 'BIN$%' GROUP BY owner ORDER BY owner", 0, 100000);
  const owners = res.rows.map((r) => r[0]);
  if (!owners.includes(S.user)) owners.unshift(S.user);
  const sel = $('#schema'); sel.replaceChildren(...owners.map((o) => new Option(o === S.user ? `${o}(自分)` : o, o)));
  sel.value = S.user;
  await loadTables(S.user);
}
$('#schema').onchange = () => loadTables($('#schema').value).catch((e) => toast(e.message, true));
async function loadTables(owner) {
  S.schema = owner;
  const res = await run(`SELECT table_name, table_type, comments FROM all_tab_comments\nWHERE owner = ${ql(owner)} AND table_name NOT LIKE 'BIN$%'\nORDER BY table_name`, 0, 100000);
  S.tables = res.rows.map((r) => ({ name: r[0], type: r[1], comment: r[2] || '' }));
  renderTables();
}
function renderTables() {
  const q = $('#tableFilter').value.trim().toLowerCase(), box = $('#tableList');
  const list = S.tables.filter((t) => !q || t.name.toLowerCase().includes(q) || t.comment.toLowerCase().includes(q));
  box.replaceChildren();
  if (!list.length) box.append(el('div', 'side-empty', S.tables.length ? '該当するテーブルはありません。' : '参照できるテーブルがありません。'));
  for (const t of list.slice(0, 3000)) {
    const r = el('div', 'trow' + (S.table && S.table.name === t.name ? ' sel' : '')); r.dataset.name = t.name; r.title = t.comment ? `${t.name}\n${t.comment}` : t.name;
    const cp = el('button', 'tcopy'); cp.type = 'button'; cp.innerHTML = COPY_ICON; cp.title = `${t.name} をコピー`; cp.setAttribute('aria-label', `${t.name} をコピー`);
    cp.onclick = (e) => { e.stopPropagation(); copyText(t.name); }; // 行のクリック(テーブルを開く)とは別にする
    r.append(el('span', 'badge' + (t.type === 'VIEW' ? ' view' : ''), t.type === 'VIEW' ? 'VIEW' : 'TABLE'), el('span', 'tn', t.name), el('span', 'tc', t.comment), cp);
    r.onclick = () => selectTable(t).catch((e) => toast(e.message, true));
    box.append(r);
  }
  $('#tableCount').textContent = q ? `${list.length} / ${S.tables.length} 件` : `${S.tables.length} 件`;
}
$('#tableFilter').addEventListener('input', renderTables);
$('#copyName').onclick = () => S.table && copyText(S.table.name);
$('#copyFull').onclick = () => S.table && copyText(`${S.schema}.${S.table.name}`);

/* ---------- テーブルを開く ---------- */
function resetTable() {
  S.table = null; S.cols = []; S.pk = []; S.filters = []; S.applied = []; S.sort = null; S.offset = 0; S.count = null; S.result = null;
  $('#noTable').hidden = false; $('#dataArea').hidden = true; $('#noTable2').hidden = false; $('#gridCols').hidden = true; $('#objTitle').textContent = ''; $('#objCopy').hidden = true;
}
function typeText(c) {
  const t = c.DATA_TYPE;
  if (/^(VARCHAR2|NVARCHAR2|CHAR|NCHAR)$/.test(t)) return `${t}(${c.CHAR_LENGTH || c.DATA_LENGTH}${c.CHAR_USED === 'C' && t[0] !== 'N' ? ' CHAR' : ''})`;
  if (t === 'NUMBER') return c.DATA_PRECISION ? `NUMBER(${c.DATA_PRECISION}${c.DATA_SCALE && c.DATA_SCALE !== '0' ? ',' + c.DATA_SCALE : ''})` : c.DATA_SCALE === '0' ? 'NUMBER(*,0)' : 'NUMBER';
  if (t === 'RAW') return `RAW(${c.DATA_LENGTH})`;
  return t;
}
async function selectTable(t) {
  const res = await run(`SELECT c.column_id, c.column_name, c.data_type, c.data_length, c.data_precision, c.data_scale, c.char_length, c.char_used, c.nullable, m.comments,
       (SELECT k.position FROM all_cons_columns k JOIN all_constraints p ON p.owner = k.owner AND p.constraint_name = k.constraint_name
         WHERE p.constraint_type = 'P' AND k.owner = c.owner AND k.table_name = c.table_name AND k.column_name = c.column_name AND ROWNUM = 1) AS pk
FROM all_tab_columns c
LEFT JOIN all_col_comments m ON m.owner = c.owner AND m.table_name = c.table_name AND m.column_name = c.column_name
WHERE c.owner = ${ql(S.schema)} AND c.table_name = ${ql(t.name)}
ORDER BY c.column_id`, 0, 100000);
  const cols = toObjects(res);
  resetTable();
  S.table = t;
  S.cols = cols.map((c) => ({ name: c.COLUMN_NAME, type: c.DATA_TYPE, text: typeText(c), nullable: c.NULLABLE !== 'N', comment: c.COMMENTS || '', pk: c.PK ? +c.PK : 0 }));
  S.pk = S.cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  $$('.trow').forEach((r) => r.classList.toggle('sel', r.dataset.name === t.name));
  $('#objTitle').innerHTML = `<b>${esc(S.schema)}.${esc(t.name)}</b>${t.comment ? ' — ' + esc(t.comment) : ''}`;
  $('#objCopy').hidden = false;
  $('#noTable').hidden = true; $('#dataArea').hidden = false; $('#noTable2').hidden = true; $('#gridCols').hidden = false;
  renderCols(); renderFilters();
  await loadData();
}
function renderCols() {
  const res = { columns: ['列名', '型', 'NULL', '主キー', 'コメント'], rows: S.cols.map((c) => [c.name, c.text, c.nullable ? '可' : '不可', c.pk ? String(c.pk) : '-', c.comment || '-']) };
  renderGrid($('#gridCols'), res, { empty: '列がありません。' });
}

/* ---------- 絞り込み ---------- */
function renderFilters() {
  const box = $('#filterRows'); box.replaceChildren();
  S.filters.forEach((f, i) => {
    const row = el('div', 'frow');
    const col = el('select', 'sel col'); col.title = '列';
    for (const c of S.cols) col.append(new Option(c.comment ? `${c.name}(${c.comment})` : c.name, c.name));
    col.value = f.col;
    const op = el('select', 'sel op'); op.title = '条件';
    const ops = opsFor((S.cols.find((c) => c.name === f.col) || {}).type);
    for (const o of ops) op.append(new Option(OPS[o], o));
    if (!ops.includes(f.op)) f.op = ops[0];
    op.value = f.op;
    const k = kindOf((S.cols.find((c) => c.name === f.col) || {}).type), range = isRange(f.op);
    const input = (key, ph) => {
      const v = el('input', 'txt val'); v.value = f[key] || ''; v.spellcheck = false; v.placeholder = ph;
      v.oninput = () => { f[key] = v.value.replace(/[\r\n]+/g, ' '); };
      v.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) applyFilters(); };
      return v;
    };
    const ph = f.op === 'ymd' ? '20260401' : k === 'num' ? '数値' : k === 'date' || k === 'ts' ? '例: 2026-04-01' : '値';
    const val = input('value', range ? `${ph}(から)` : ph);
    val.hidden = f.op === 'null' || f.op === 'notnull';
    const x = el('button', 'btn x', '×'); x.title = 'この条件を削除';
    col.onchange = () => { f.col = col.value; f.op = ''; renderFilters(); };
    op.onchange = () => { f.op = op.value; renderFilters(); };
    x.onclick = () => { S.filters.splice(i, 1); renderFilters(); };
    row.append(col, op, val);
    if (range) row.append(el('span', 'tilde', '〜'), input('value2', `${ph}(まで)`)); // 片方だけでも絞り込める
    row.append(x); box.append(row);
  });
  $('#match').value = S.match;
  $('#match').hidden = S.filters.length < 2;
}
$('#addFilter').onclick = () => {
  const c = S.cols.find((x) => opsFor(x.type).length > 2) || S.cols[0]; if (!c) return;
  S.filters.push({ col: c.name, op: '', value: '' }); renderFilters();
  const vals = $$('#filterRows input.val'); if (vals.length) vals[vals.length - 1].focus();
};
$('#match').onchange = () => { S.match = $('#match').value; };
async function applyFilters() {
  try {
    S.filters.forEach((f) => condSql(f, S.cols.find((c) => c.name === f.col))); // 実行する前に入力を確かめる
    S.applied = S.filters.map((f) => ({ ...f })); S.offset = 0; S.count = null;
    await loadData();
  } catch (e) { toast(e.message, true); }
}
$('#applyFilter').onclick = applyFilters;
$('#clearFilter').onclick = () => { S.filters = []; renderFilters(); if (S.applied.length) applyFilters(); };

/* ---------- データの表示 ---------- */
async function loadData() {
  if (!S.table) return;
  const sql = browseSql();
  $('#genSql').textContent = sql;
  try {
    const res = await run(sql, S.offset, S.limit + 1);
    if (!res.columns.length) res.columns = S.cols.map((c) => c.name);
    S.hasMore = res.rows.length > S.limit; res.rows = res.rows.slice(0, S.limit);
    S.result = res;
  } catch (e) {
    S.result = null; $('#gridData').innerHTML = `<div class="empty"></div>`;
    const box = el('div', 'errbox', e.message); box.style.margin = '12px'; $('#gridData').replaceChildren(box);
    renderDataBar(); return;
  }
  renderDataBar();
  const titles = Object.fromEntries(S.cols.map((c) => [c.name, `${c.text}${c.comment ? '\n' + c.comment : ''}${sortable(c) ? '\nクリックで並べ替え' : ''}`]));
  renderGrid($('#gridData'), S.result, { offset: S.offset, sort: S.sort, titles, sortCol: (n) => sortable(S.cols.find((c) => c.name === n)), empty: S.applied.length ? '条件に合うデータはありません。' : 'データがありません。' });
}
function renderDataBar() {
  const count = el('button', 'btn sm', '件数を数える'); count.title = '条件に合う件数を数えます(大きな表では時間がかかります)';
  count.onclick = async () => {
    try { const r = await run(`SELECT COUNT(*) AS CNT\n${fromWhere()}`, 0, 1); S.count = +(r.rows[0] || [0])[0]; renderDataBar(); }
    catch (e) { toast(e.message, true); }
  };
  const csv = el('button', 'btn sm', 'CSV に保存'); csv.onclick = () => exportCsv(browseSql(), S.table.name);
  bar($('#dataBar'), {
    ready: !!S.result, offset: S.offset, limit: S.limit, hasMore: S.hasMore, rows: S.result ? S.result.rows.length : 0, total: S.count,
    go: (o) => { S.offset = o; loadData(); }, size: (n) => { S.limit = n; S.offset = 0; loadData(); },
    tail: [count, csv],
  });
}
$('#gridData').addEventListener('click', (e) => {
  const th = e.target.closest('th.sortable'); if (!th) return;
  const col = th.dataset.col;
  S.sort = !S.sort || S.sort.col !== col ? { col, dir: 'asc' } : S.sort.dir === 'asc' ? { col, dir: 'desc' } : null; // 昇順 → 降順 → 解除
  S.offset = 0; loadData();
});
$('#toSqlTab').onclick = () => { $('#sqlText').value = browseSql(); showTab('sql'); };

/* ---------- SQL タブ ---------- */
async function runSql(offset) {
  const text = $('#sqlText').value.trim();
  if (!text) { toast('SQL を入力してください', true); return; }
  if (offset == null) { S.sql.run = text; S.sql.offset = 0; } else S.sql.offset = offset;
  try {
    const res = await run(S.sql.run, S.sql.offset, S.sql.limit + 1);
    S.sql.hasMore = res.rows.length > S.sql.limit; res.rows = res.rows.slice(0, S.sql.limit);
    S.sql.result = res;
    renderGrid($('#gridSql'), res, { offset: S.sql.offset, empty: '結果は 0 件です。' });
    if (offset == null) addHistory(S.sql.run); // 実行に成功した SQL を履歴に残す(ページ送りは除く)
  } catch (e) {
    S.sql.result = null; const box = el('div', 'errbox', e.message); box.style.margin = '12px'; $('#gridSql').replaceChildren(box);
  }
  renderSqlBar();
}
function renderSqlBar() {
  const exec = el('button', 'btn sm primary', '実行'); exec.title = 'Ctrl+Enter'; exec.onclick = () => runSql();
  const hint = el('span', 'info'); hint.innerHTML = '<kbd>Ctrl</kbd>+<kbd>Enter</kbd>';
  const csv = el('button', 'btn sm', 'CSV に保存'); csv.disabled = !S.sql.result; csv.onclick = () => exportCsv(S.sql.run, 'query');
  bar($('#sqlBar'), {
    ready: !!S.sql.result, offset: S.sql.offset, limit: S.sql.limit, hasMore: S.sql.hasMore, rows: S.sql.result ? S.sql.result.rows.length : 0,
    go: (o) => runSql(o), size: (n) => { S.sql.limit = n; if (S.sql.result) runSql(0); else renderSqlBar(); },
    lead: [exec, hint, el('span', 'info', ' ')], tail: [csv],
  });
}
$('#sqlText').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runSql(); }
  else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); document.execCommand('insertText', false, '    '); }
});

/* ---------- 履歴と保存した SQL ---------- */
/* 保存先は PowerShell 側の設定ファイル。ブラウザの保存領域は起動ごとに変わるので使わない。
   履歴は実行に成功した SQL を新しい順に持つ。保存した SQL はフォルダで分けた木の形で持つ */
let sqlHistory = [], library = [];
const ICON = {
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  query: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/></svg>',
  save: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h11l3 3v15H5z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/></svg>',
};
const oneLine = (sql) => sql.replace(/\s+/g, ' ').trim();
/** エディタの SQL を置き換える。入力中の SQL が履歴にも保存した SQL にもなければ、確かめてから */
function allSql(list = library) { return list.flatMap((n) => (n.type === 'folder' ? allSql(n.children) : [n.sql])); }
function loadSql(sql) {
  const cur = $('#sqlText').value.trim();
  if (cur && cur !== sql && !sqlHistory.some((h) => h.sql === cur) && !allSql().includes(cur) && !confirm('入力中の SQL を置き換えますか?')) return false;
  $('#sqlText').value = sql; $('#sqlText').focus();
  return true;
}

/* 履歴 */
function renderHistory() {
  const box = $('#histList'); box.replaceChildren();
  $('#clearHist').disabled = !sqlHistory.length;
  if (!sqlHistory.length) { box.append(el('div', 'ss-empty', 'SQL を実行すると、ここに残ります。')); return; }
  sqlHistory.forEach((h, i) => {
    const r = el('div', 'hrow'); r.title = h.sql; r.dataset.i = i;
    const d = new Date(h.at), p = (x) => String(x).padStart(2, '0');
    const save = el('button', 'ib'); save.type = 'button'; save.innerHTML = ICON.save; save.title = 'この SQL を保存'; save.setAttribute('aria-label', 'この SQL を保存');
    const del = el('button', 'ib', '×'); del.type = 'button'; del.title = '履歴から消す'; del.setAttribute('aria-label', '履歴から消す');
    r.append(el('span', 'hs', oneLine(h.sql)), el('span', 'ht', isNaN(d) ? '' : `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`), save, del);
    r.onclick = (e) => { if (!e.target.closest('.ib')) loadSql(h.sql); };
    save.onclick = () => saveFromHistory(h);
    del.onclick = async () => { try { sqlHistory = (await api('removeHistory', { at: i }, true)).history || []; renderHistory(); } catch (er) { toast(er.message, true); } };
    box.append(r);
  });
}
$('#clearHist').onclick = async () => {
  if (!confirm('最近実行した SQL の履歴をすべて消しますか?(保存した SQL は消えません)')) return;
  try { sqlHistory = (await api('clearHistory', {}, true)).history || []; renderHistory(); } catch (e) { toast(e.message, true); }
};
async function addHistory(sql) {
  try { sqlHistory = (await api('addHistory', { sql }, true)).history || sqlHistory; renderHistory(); } catch { /* 履歴が残せなくても実行結果は見られる */ }
}

/* 保存した SQL の木 */
const folders = (list = library, depth = 0, out = []) => { for (const n of list) if (n.type === 'folder') { out.push({ n, depth }); folders(n.children, depth + 1, out); } return out; };
/** n を含むリスト(親の children か最上位)を返す */
function holderOf(target, list = library) {
  if (list.includes(target)) return list;
  for (const n of list) if (n.type === 'folder') { const h = holderOf(target, n.children); if (h) return h; }
  return null;
}
const contains = (folder, target) => folder.type === 'folder' && folder.children.some((c) => c === target || contains(c, target));
const depthOf = (target, list = library, d = 0) => { for (const n of list) { if (n === target) return d; if (n.type === 'folder') { const x = depthOf(target, n.children, d + 1); if (x >= 0) return x; } } return -1; };
const heightOf = (n) => (n.type === 'folder' ? 1 + Math.max(0, ...n.children.map(heightOf)) : 0);
const MAX_DEPTH = 8;
let selected = null; // エディタに開いている保存した SQL
async function persist() {
  try { library = (await api('saveLibrary', { library }, true)).library || library; } catch (e) { toast(e.message, true); }
  renderLibrary();
}
function renderLibrary() {
  const box = $('#libTree'); box.replaceChildren();
  if (!library.length) box.append(el('div', 'ss-empty', '履歴の「保存」から SQL を保存できます。'));
  const walk = (list, depth) => {
    for (const n of list) {
      const r = el('div', `lrow ${n.type}${n === selected ? ' sel' : ''}`); r.draggable = true; r.style.paddingLeft = `${8 + depth * 16}px`;
      r._node = n; r.title = n.type === 'query' ? n.sql : n.name;
      const tw = el('span', 'tw', n.type === 'folder' ? (n.open ? '▼' : '▶') : '');
      const ic = el('span', 'li'); ic.innerHTML = ICON[n.type];
      r.append(tw, ic, el('span', 'ln', n.name));
      r.onclick = () => {
        if (n.type === 'folder') { n.open = !n.open; persist(); return; }
        if (loadSql(n.sql)) { selected = n; renderLibrary(); }
      };
      box.append(r);
      if (n.type === 'folder' && n.open) walk(n.children, depth + 1);
    }
  };
  walk(library, 0);
}
/** 名前とフォルダを入れてもらう画面。folders を渡すとフォルダを選ぶ欄も出す。キャンセルなら null */
function askNode(title, value, withFolders, current) {
  return new Promise((resolve) => {
    const ov = el('div', 'overlay'), m = el('div', 'modal'), mb = el('div', 'mb'), mf = el('div', 'mf');
    const input = el('input', 'txt'); input.value = value || ''; input.maxLength = 100; input.placeholder = '名前';
    let sel = null;
    mb.append(el('label', 'ml', '名前'), input);
    if (withFolders) {
      sel = el('select', 'sel'); sel.append(new Option('(いちばん上)', ''));
      folders().forEach((f, i) => { if (f.depth < MAX_DEPTH) sel.append(new Option(`${'　'.repeat(f.depth)}${f.n.name}`, String(i))); });
      const at = folders().findIndex((f) => f.n === current); sel.value = at >= 0 ? String(at) : '';
      mb.append(el('label', 'ml', '保存先のフォルダ'), sel);
    }
    const no = el('button', 'btn', 'キャンセル'), yes = el('button', 'btn primary', withFolders ? '保存' : 'OK');
    const done = (v) => { ov.remove(); resolve(v); };
    no.onclick = () => done(null);
    yes.onclick = () => {
      if (!input.value.trim()) { input.focus(); return; }
      done({ name: input.value.trim(), folder: sel && sel.value !== '' ? folders()[+sel.value].n : null });
    };
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) yes.click(); };
    ov.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(null); });
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) done(null); });
    mf.append(no, yes); m.append(el('h2', '', title), mb, mf); ov.append(m);
    document.body.append(ov); input.focus(); input.select();
  });
}
let lastFolder = null; // 前回保存したフォルダを次も初めに選ぶ
async function saveFromHistory(h) {
  const r = await askNode('SQL を保存', oneLine(h.sql).slice(0, 40), true, holderOf(lastFolder) ? lastFolder : null);
  if (!r) return;
  const node = { type: 'query', name: r.name, sql: h.sql };
  if (r.folder) { r.folder.children.push(node); r.folder.open = true; } else library.push(node);
  lastFolder = r.folder; selected = node;
  await persist();
  toast(`「${r.name}」を保存しました`);
}
async function newFolder(parent) {
  if (parent && depthOf(parent) + 1 >= MAX_DEPTH) { toast(`フォルダは ${MAX_DEPTH} 階層までです`, true); return; }
  const r = await askNode('新しいフォルダ', '新しいフォルダ');
  if (!r) return;
  const node = { type: 'folder', name: r.name, open: true, children: [] };
  if (parent) { parent.children.push(node); parent.open = true; } else library.push(node);
  await persist();
}
async function renameNode(n) {
  const r = await askNode('名前の変更', n.name);
  if (!r || r.name === n.name) return;
  n.name = r.name; await persist();
}
async function removeNode(n) {
  const count = n.type === 'folder' ? allSql(n.children).length : 0;
  if (!confirm(n.type === 'folder' ? `フォルダ「${n.name}」${count ? `と、中の SQL ${count} 件` : ''}を削除しますか?` : `「${n.name}」を削除しますか?`)) return;
  const h = holderOf(n); h.splice(h.indexOf(n), 1);
  if (selected && (selected === n || contains(n, selected))) selected = null;
  await persist();
}
$('#newFolder').onclick = () => newFolder(null);

/* 右クリックメニュー */
function hideMenu() { const m = $('#ctx'); if (m) m.remove(); }
function showMenu(x, y, items) {
  hideMenu();
  const m = el('div'); m.id = 'ctx'; m.setAttribute('role', 'menu');
  for (const it of items) {
    if (it === '-') { m.append(el('hr')); continue; }
    const b = el('button', it.danger ? 'danger' : '', it.label); b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.onclick = () => { hideMenu(); it.run(); };
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, innerWidth - r.width - 6)}px`; m.style.top = `${Math.min(y, innerHeight - r.height - 6)}px`;
  m.querySelector('button').focus();
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctx')) hideMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });
$('#libTree').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const r = e.target.closest('.lrow'), n = r && r._node;
  if (!n) { showMenu(e.clientX, e.clientY, [{ label: '新しいフォルダ', run: () => newFolder(null) }]); return; }
  const items = n.type === 'folder'
    ? [{ label: 'この中に新しいフォルダ', run: () => newFolder(n) }, { label: n.open ? '閉じる' : '開く', run: () => { n.open = !n.open; persist(); } }]
    : [{ label: 'エディタで開く', run: () => { if (loadSql(n.sql)) { selected = n; renderLibrary(); } } }];
  items.push({ label: '名前の変更', run: () => renameNode(n) }, '-', { label: '削除', danger: true, run: () => removeNode(n) });
  showMenu(e.clientX, e.clientY, items);
});

/* ドラッグでフォルダへ移す。フォルダ以外の場所に落とすと、いちばん上に移す */
let dragging = null;
const tree = $('#libTree');
tree.addEventListener('dragstart', (e) => { const r = e.target.closest('.lrow'); if (!r) return; dragging = r._node; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragging.name); });
const dropOf = (e) => {
  if (!dragging) return null;
  const r = e.target.closest('.lrow'), n = r && r._node;
  const into = n && n.type === 'folder' ? n : null; // 項目の上なら、その項目と同じ場所
  const dest = into || (n ? (holderOf(n) === library ? null : folders().find((f) => f.n.children === holderOf(n)).n) : null);
  if (dest === dragging || (dest && contains(dragging, dest))) return null; // 自分の中には移せない
  if ((dest ? depthOf(dest) + 1 : 0) + heightOf(dragging) > MAX_DEPTH) return null;
  return { row: into ? r : null, dest };
};
tree.addEventListener('dragover', (e) => {
  const d = dropOf(e);
  tree.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop'));
  tree.classList.remove('drop-root');
  if (!d) return;
  e.preventDefault();
  if (d.row) d.row.classList.add('drop'); else if (!d.dest) tree.classList.add('drop-root');
});
tree.addEventListener('dragleave', () => { tree.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); tree.classList.remove('drop-root'); });
tree.addEventListener('drop', async (e) => {
  const d = dropOf(e), n = dragging;
  e.preventDefault(); dragging = null;
  tree.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); tree.classList.remove('drop-root');
  if (!d || holderOf(n) === (d.dest ? d.dest.children : library)) return;
  const h = holderOf(n); h.splice(h.indexOf(n), 1);
  if (d.dest) { d.dest.children.push(n); d.dest.open = true; } else library.push(n);
  await persist();
});
tree.addEventListener('dragend', () => { dragging = null; });

/* ---------- CSV に保存 ---------- */
async function exportCsv(sql, base) {
  const MAX = 100000;
  try {
    busy(true, 'CSV を作っています…');
    const r = await run(sql, 0, MAX);
    const cols = r.columns.length ? r.columns : (S.cols.map((c) => c.name));
    const line = (a) => a.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',');
    const text = '\ufeff' + [line(cols), ...r.rows.map(line)].join('\r\n') + '\r\n'; // Excel で文字化けしないよう BOM を付ける
    const d = new Date(), p = (x) => String(x).padStart(2, '0');
    const name = `${base}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.csv`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const a = el('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast(`${r.rows.length} 件を ${name} に保存しました${r.rows.length >= MAX ? `(上限の ${MAX} 件で打ち切りました)` : ''}`);
  } catch (e) { toast(e.message, true); }
  finally { busy(false); }
}

/* ---------- タブ・テーマ・終了 ---------- */
function showTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === name));
  $('#p-data').hidden = name !== 'data'; $('#p-cols').hidden = name !== 'cols'; $('#p-sql').hidden = name !== 'sql';
  if (name === 'sql') $('#sqlText').focus();
}
$$('.tab').forEach((t) => { t.onclick = () => showTab(t.dataset.tab); });
function setTheme(t, save) {
  document.documentElement.dataset.theme = t;
  if (save) api('settings', { theme: t }, true).catch(() => {});
}
$('#btnTheme').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
$('#btnDisconnect').onclick = async () => { try { await api('disconnect'); } catch { } resetTable(); showLogin(); };
$('#btnQuit').onclick = async () => {
  if (!confirm('DB Viewer を終了しますか?')) return;
  try { await api('quit'); } catch { }
  ended = true; clearInterval(pinger);
  $('#app').hidden = true; $('#login').hidden = true; $('#ended').hidden = false; $('#btnDisconnect').hidden = true; $('#connInfo').textContent = '';
  $$('header .btn').forEach((b) => { b.disabled = true; });
};
// 画面が開いていることを PowerShell に知らせる(画面を閉じて一定時間たつと PowerShell は自動で終了する)
const pinger = setInterval(() => { api('ping', {}, true).catch(() => {}); }, 20000);

/* ---------- 起動 ---------- */
async function boot() {
  setTheme(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  renderSqlBar();
  try {
    const st = await api('state');
    if (st.theme) setTheme(st.theme);
    profiles = st.profiles || [];
    sqlHistory = st.history || []; library = st.library || [];
    renderHistory(); renderLibrary();
    if (!st.sqlplus) { $('#sqlplusWarn').textContent = 'sqlplus.exe が見つかりません。Oracle Client がインストールされているか、PATH を確認してください。場所を指定するときは、-SqlPlus "C:\\oracle\\...\\sqlplus.exe" を付けて起動し直してください。'; $('#sqlplusWarn').hidden = false; }
    if (st.connected) { fillProfiles(st.connected.name); await enterApp({ user: st.connected.current || st.connected.user, connect: st.connected.connect }); }
    else { fillProfiles(profiles[0] ? profiles[0].name : ''); $('#profile').onchange(); showLogin(); }
  } catch (e) {
    $('#login').hidden = false; $('#loginErr').textContent = e.message; $('#loginErr').hidden = false;
  }
}
boot();
})();
</script>
</body>
</html>
'@
$script:HtmlBytes = [Text.Encoding]::UTF8.GetBytes($Html)

# ---------- 起動 ----------
Read-Config
$script:SqlPlusPath = Find-SqlPlus
$script:Token = New-RandomHex 32
$script:Conn = $null
$script:Running = $true
$script:PageSeen = $false
$script:LastSeen = [DateTime]::UtcNow

$listener = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, $Port)
try {
  $listener.Start()
} catch {
  Write-Host "ポート $Port で待ち受けられませんでした: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
$script:Port = $listener.LocalEndpoint.Port
$url = "http://127.0.0.1:$($script:Port)/#t=$($script:Token)"

try { $Host.UI.RawUI.WindowTitle = 'DB Viewer' } catch { }
Write-Host ''
Write-Host '  DB Viewer を起動しました' -ForegroundColor Cyan
Write-Host "  画面: $url"
if ($script:SqlPlusPath) { Write-Host "  sqlplus: $($script:SqlPlusPath)" } else { Write-Host '  sqlplus.exe が見つかりません(-SqlPlus で場所を指定できます)' -ForegroundColor Yellow }
Write-Host '  この PC の中(127.0.0.1)だけで待ち受けています。終了するには画面の「終了」か Ctrl+C を押します。'
Write-Host ''
if (-not $NoBrowser) { Open-Browser $url }

# 接続を受け付けて順に処理する。Chrome は先回りして空の接続を張ることがあるので、
# データが届いた接続から処理し、届かないまま時間がたった接続は閉じる
$pending = New-Object System.Collections.ArrayList
try {
  while ($script:Running) {
    while ($listener.Pending()) {
      [void]$pending.Add(@{ Client = $listener.AcceptTcpClient(); At = [DateTime]::UtcNow })
    }
    $handled = $false
    foreach ($e in @($pending)) {
      if ($e.Client.Available -gt 0) {
        $pending.Remove($e)
        try { Invoke-Client $e.Client } catch { Write-Warning $_.Exception.Message } finally { $e.Client.Close() }
        $handled = $true
        if (-not $script:Running) { break }
      } elseif (([DateTime]::UtcNow - $e.At).TotalSeconds -gt 15) {
        $pending.Remove($e)
        $e.Client.Close()
      }
    }
    if (-not $handled) {
      Start-Sleep -Milliseconds 30
      if ($script:PageSeen -and ([DateTime]::UtcNow - $script:LastSeen).TotalMinutes -ge 3) {
        Write-Host '画面が閉じられたため終了します。'
        break
      }
    }
  }
} finally {
  foreach ($e in @($pending)) { try { $e.Client.Close() } catch { } }
  $listener.Stop()
  if ($script:Conn) { $script:Conn.Password.Dispose() }
}
Write-Host 'DB Viewer を終了しました。'
