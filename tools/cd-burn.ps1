<#
  ============================================================
   CDダビング工房 — Windows用 音楽CD書き込みツール (cd-burn.ps1) v1.1.3
  ------------------------------------------------------------
   ・Windows標準の書き込み機能（IMAPI2）だけで動作します（追加インストール不要）
   ・フォルダ内の WAV（44.1kHz / 16bit / ステレオ）をファイル名順に
     「音楽CD（CD-DA）」として空のCD-Rへ書き込みます
   ・WAVはアプリの「書き込み用データ（WAV）を作る」で作成してください
   ・使い方: cd-burn.bat をダブルクリック
       または  powershell -ExecutionPolicy Bypass -File cd-burn.ps1 -Folder "C:\...\WAV" -Copies 2
   ※ 私的利用の範囲でご利用ください。コピーガード付きCDの複製には使えません。
  ============================================================
#>
param(
  [string]$Folder = '',
  [int]$Copies = 0
)

$ErrorActionPreference = 'Stop'
$Host.UI.RawUI.WindowTitle = 'CDダビング工房 - 音楽CD書き込み'
Add-Type -AssemblyName System.Windows.Forms

# --- ファイルから IStream を作る（IMAPI2 AddAudioTrack 用） ---
if (-not ('CddStream' -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class CddStream {
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  private static extern void SHCreateStreamOnFileEx(string pszFile, uint grfMode, uint dwAttributes,
      [MarshalAs(UnmanagedType.Bool)] bool fCreate, IStream pstmTemplate, out IStream ppstm);
  public static IStream Open(string path) {
    IStream s;
    // STGM_READ(0) | STGM_SHARE_DENY_WRITE(0x20)
    SHCreateStreamOnFileEx(path, 0x20, 0x80, false, null, out s);
    return s;
  }
}
"@
}

$SECTOR = 2352          # 音楽CDの1セクタ（1/75秒）
$MIN_SECTORS = 300      # 1曲の最短 4秒

function Say($msg, $color = 'White') { Write-Host $msg -ForegroundColor $color }

function Pause-Exit($code) {
  Write-Host ''
  Read-Host 'Enterキーで終了します' | Out-Null
  exit $code
}

# --- WAV → 生PCM（ヘッダ除去・セクタ境界に合わせて無音で埋める） ---
function Convert-WavToRaw([string]$src, [string]$dst) {
  $fs = [IO.File]::OpenRead($src)
  $br = New-Object IO.BinaryReader($fs)
  $out = $null
  try {
    $ascii = [Text.Encoding]::ASCII
    if ($ascii.GetString($br.ReadBytes(4)) -ne 'RIFF') { throw "WAVファイルではありません：$([IO.Path]::GetFileName($src))" }
    [void]$br.ReadUInt32()
    if ($ascii.GetString($br.ReadBytes(4)) -ne 'WAVE') { throw "WAVファイルではありません：$([IO.Path]::GetFileName($src))" }
    $fmtOk = $false; $dataLen = -1
    while ($fs.Position + 8 -le $fs.Length) {
      $id = $ascii.GetString($br.ReadBytes(4))
      $len = [int64]$br.ReadUInt32()
      if ($id -eq 'fmt ') {
        $tag = $br.ReadUInt16(); $ch = $br.ReadUInt16(); $rate = $br.ReadUInt32()
        [void]$br.ReadUInt32(); [void]$br.ReadUInt16(); $bits = $br.ReadUInt16()
        if ($len -gt 16) { [void]$fs.Seek($len - 16 + ($len % 2), 'Current') }
        $isPcm = ($tag -eq 1) -or ($tag -eq 0xFFFE)
        if (-not $isPcm -or $ch -ne 2 -or $rate -ne 44100 -or $bits -ne 16) {
          throw "「$([IO.Path]::GetFileName($src))」は CD規格（44.1kHz/16bit/ステレオ）ではありません（${rate}Hz/${bits}bit/${ch}ch）。`nアプリの「書き込み用データ（WAV）を作る」で変換してください。"
        }
        $fmtOk = $true
      } elseif ($id -eq 'data') {
        $dataLen = [Math]::Min($len, $fs.Length - $fs.Position)
        break
      } else {
        [void]$fs.Seek($len + ($len % 2), 'Current')
      }
    }
    if (-not $fmtOk -or $dataLen -lt 0) { throw "WAVの形式を読み取れませんでした：$([IO.Path]::GetFileName($src))" }
    $dataLen -= ($dataLen % 4)

    $out = [IO.File]::Create($dst)
    $buf = New-Object byte[] 1048576
    $remain = $dataLen
    while ($remain -gt 0) {
      $n = $fs.Read($buf, 0, [int][Math]::Min($buf.Length, $remain))
      if ($n -le 0) { break }
      $out.Write($buf, 0, $n)
      $remain -= $n
    }
    $written = $dataLen - $remain
    $sectors = [Math]::Ceiling($written / $SECTOR)
    if ($sectors -lt $MIN_SECTORS) { $sectors = $MIN_SECTORS }
    $pad = $sectors * $SECTOR - $written
    if ($pad -gt 0) { $out.Write((New-Object byte[] $pad), 0, $pad) }
    return [int64]$sectors
  } finally {
    if ($out) { $out.Close() }
    $br.Close()
  }
}

function Format-Time([int64]$sectors) {
  $sec = [Math]::Round($sectors / 75)
  return ('{0}:{1:00}' -f [Math]::Floor($sec / 60), ($sec % 60))
}

# --- 書き込み可能なドライブを探す ---
function Get-Recorder {
  $master = New-Object -ComObject IMAPI2.MsftDiscMaster2
  if (-not $master.IsSupportedEnvironment -or $master.Count -eq 0) { throw 'CDドライブが見つかりません。' }
  $list = @()
  foreach ($uid in $master) {
    $rec = New-Object -ComObject IMAPI2.MsftDiscRecorder2
    $rec.InitializeDiscRecorder($uid)
    $fmt = New-Object -ComObject IMAPI2.MsftDiscFormat2TrackAtOnce
    if ($fmt.IsRecorderSupported($rec)) {
      $letters = ($rec.VolumePathNames | ForEach-Object { $_.TrimEnd('\') }) -join ','
      $list += [pscustomobject]@{ Recorder = $rec; Name = "$($rec.VendorId.Trim()) $($rec.ProductId.Trim()) [$letters]" }
    }
  }
  if ($list.Count -eq 0) { throw '音楽CDを書き込めるドライブが見つかりません（読み込み専用ドライブの可能性があります）。' }
  if ($list.Count -eq 1) { return $list[0] }
  Say '書き込みに使うドライブを選んでください：' 'Cyan'
  for ($i = 0; $i -lt $list.Count; $i++) { Say ("  {0}: {1}" -f ($i + 1), $list[$i].Name) }
  $sel = [int](Read-Host '番号')
  return $list[[Math]::Max(0, [Math]::Min($list.Count - 1, $sel - 1))]
}

# --- 空のCD-Rが入るまで待つ ---
function Wait-BlankMedia($rec, [int]$no, [int]$total) {
  while ($true) {
    $fmt = New-Object -ComObject IMAPI2.MsftDiscFormat2TrackAtOnce
    $fmt.Recorder = $rec
    $fmt.ClientName = 'CDDubbingKobo'
    $ready = $false
    try { $ready = $fmt.IsCurrentMediaSupported($rec) -and $fmt.MediaPhysicallyBlank } catch { $ready = $false }
    if ($ready) { return $fmt }
    Say ''
    Say ("[{0}/{1}枚目] 空のCD-R（未使用）をドライブに入れて、Enterキーを押してください。（やめる場合は q）" -f $no, $total) 'Yellow'
    $ans = Read-Host
    if ($ans -eq 'q') { return $null }
    Start-Sleep -Seconds 3
  }
}

# ============================================================
Clear-Host
Say '============================================' 'Cyan'
Say '  💿 CDダビング工房 - 音楽CD書き込みツール' 'Cyan'
Say '============================================' 'Cyan'
Say '※ 私的利用の範囲でご利用ください。' 'DarkGray'
Say ''

# フォルダ選択
if (-not $Folder) {
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = '書き込み用WAV（01 曲名.wav …）が入ったフォルダを選んでください'
  $dlg.ShowNewFolderButton = $false
  if ($dlg.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { Say 'キャンセルしました。'; Pause-Exit 0 }
  $Folder = $dlg.SelectedPath
}
if (-not (Test-Path -LiteralPath $Folder -PathType Container)) { Say "フォルダが見つかりません：$Folder" 'Red'; Pause-Exit 1 }

$wavs = Get-ChildItem -LiteralPath $Folder -File | Where-Object { $_.Extension -match '^\.(wav|wave)$' } | Sort-Object Name
if ($wavs.Count -eq 0) { Say 'WAVファイルがありません。アプリの「書き込み用データ（WAV）を作る」で作成してください。' 'Red'; Pause-Exit 1 }
if ($wavs.Count -gt 99) { Say '音楽CDは99曲までです。' 'Red'; Pause-Exit 1 }

# 同じ曲番号のファイルが混ざっていないか（例：「05 トラック 5.wav」と「05 トラック5.wav」）
$dups = $wavs | Where-Object { $_.BaseName -match '^\s*(\d{1,3})' } |
  Group-Object { [int]([regex]::Match($_.BaseName, '^\s*(\d{1,3})').Groups[1].Value) } |
  Where-Object { $_.Count -gt 1 }
if ($dups) {
  Say '⚠️ 同じ曲番号のファイルが複数あります（取り込み元のWAVと書き込み用WAVが混ざっている可能性があります）：' 'Red'
  foreach ($g in $dups) { Say ("  {0:00}番：{1}" -f [int]$g.Name, (($g.Group | ForEach-Object { $_.Name }) -join ' ／ ')) 'Red' }
  Say ''
  Say 'アプリの「書き込み用データ（WAV）を作る」では、新しい空のフォルダを保存先に選んでください。' 'DarkYellow'
  Say 'そのフォルダには、書き込みたい曲だけを入れてください。' 'DarkYellow'
  Pause-Exit 1
}

# 枚数
if ($Copies -le 0) {
  $c = Read-Host '何枚作りますか？（そのままEnterで1枚）'
  $Copies = if ($c -match '^\d+$' -and [int]$c -gt 0) { [int]$c } else { 1 }
}

# 変換（一時フォルダ）
$tmp = Join-Path $env:TEMP ('cdd_burn_' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$tracks = @()
try {
  Say ''
  Say "曲を確認しています…（$($wavs.Count)曲）" 'Cyan'
  $i = 0; $totalSectors = 0
  foreach ($w in $wavs) {
    $i++
    $raw = Join-Path $tmp ('{0:00}.pcm' -f $i)
    $sec = Convert-WavToRaw $w.FullName $raw
    $totalSectors += $sec
    $tracks += [pscustomobject]@{ No = $i; Name = $w.BaseName; Raw = $raw; Sectors = $sec }
    Say ("  {0,2}. {1}  ({2})" -f $i, $w.BaseName, (Format-Time $sec))
  }
  Say ("合計：{0}（{1}曲）" -f (Format-Time ($totalSectors + 150 * $tracks.Count)), $tracks.Count) 'Green'
  if (($totalSectors + 150 * $tracks.Count) -gt 360000) {
    Say '⚠️ 合計が80分を超えているため、1枚のCD-Rに入りません。曲を減らしてください。' 'Red'
    Pause-Exit 1
  }

  $r = Get-Recorder
  $rec = $r.Recorder
  Say "使用するドライブ：$($r.Name)" 'Cyan'

  $failed = $false
  $done = 0
  for ($copy = 1; $copy -le $Copies; $copy++) {
    $fmt = Wait-BlankMedia $rec $copy $Copies
    if (-not $fmt) { Say '中止しました。'; $failed = $true; break }

    $need = $totalSectors + 150 * $tracks.Count   # 曲間（2秒）を含めた概算

    Say ''
    Say ("[{0}/{1}枚目] 書き込みの準備をしています…" -f $copy, $Copies) 'Yellow'
    # ※ 排他アクセスは IMAPI2 が内部で取得するため、ここでは取得しない（二重取得で失敗するため）
    $prepared = $false
    try {
      # ※ DoNotFinalizeMedia は既定で False（=ファイナライズする）。設定すると 0xC0AA0502 になるため触らない
      $tries = 0
      while (-not $prepared) {
        try { $fmt.PrepareMedia(); $prepared = $true }
        catch {
          $tries++
          if ($tries -ge 3) { throw }
          Say ("  ドライブの準備を待っています…（{0}/3）" -f $tries) 'DarkYellow'
          Start-Sleep -Seconds 5
          $fmt = New-Object -ComObject IMAPI2.MsftDiscFormat2TrackAtOnce
          $fmt.Recorder = $rec
          $fmt.ClientName = 'CDDubbingKobo'
        }
      }
      # ※ 空き容量は PrepareMedia の後でないと正しく取得できない

      $free = 0
      try { $free = [int64]$fmt.FreeSectorsOnMedia } catch { $free = 0 }
      if ($free -gt 0) {
        Say ("  CD-Rの空き：{0}　必要：{1}" -f (Format-Time $free), (Format-Time $need))
        if ($need -gt $free) {
          try { $fmt.ReleaseMedia() } catch {}
          $prepared = $false
          Say ("容量が足りません（必要 {0} / 空き {1}）。曲を減らすか、80分のCD-Rをお使いください。" -f (Format-Time $need), (Format-Time $free)) 'Red'
          $failed = $true
          break
        }
      } else {
        Say '  （空き容量を取得できなかったため、確認を省略して書き込みます）' 'DarkYellow'
      }

      Say '  書き込みを開始します。終わるまでドライブに触れないでください…' 'Yellow'
      foreach ($t in $tracks) {
        Write-Host ("  書き込み中 {0,2}/{1}：{2} …" -f $t.No, $tracks.Count, $t.Name) -NoNewline
        $stream = [CddStream]::Open($t.Raw)
        try { $fmt.AddAudioTrack($stream) }
        finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($stream) }
        Write-Host ' OK' -ForegroundColor Green
      }
      Write-Host '  仕上げ処理（ファイナライズ）中 …' -NoNewline
      $fmt.ReleaseMedia()
      $prepared = $false
      Write-Host ' OK' -ForegroundColor Green
    } catch {
      $orig = $_          # ← 後片付けのエラーで元のエラーが上書きされないよう保存
      if ($prepared) { try { $fmt.ReleaseMedia() } catch {} }
      throw $orig
    }
    $done++
    Say ("✅ {0}/{1}枚目が完成しました！" -f $copy, $Copies) 'Green'
    try { $rec.EjectMedia() } catch {}
  }
  Say ''
  if ($failed -or $done -lt $Copies) {
    Say ("{0}枚中 {1}枚を作成しました。" -f $Copies, $done) 'Yellow'
    try { $rec.EjectMedia() } catch {}
    Pause-Exit 1
  }
  Say ("すべて終わりました（{0}枚）。CDプレーヤーで再生を確認してください。" -f $done) 'Cyan'
  Pause-Exit 0
} catch {
  $ex = $_.Exception
  while ($ex.InnerException) { $ex = $ex.InnerException }
  $hr = '0x{0:X8}' -f $ex.HResult
  Say ''
  Say ('エラー：' + $ex.Message + "（コード $hr）") 'Red'
  $hint = if ($ex.Message -match 'ロック|使用中|排他|busy|lock|exclusive') {
    'ドライブが他のアプリに使われています。Windows Media Player やエクスプローラーのCD画面を閉じてから、もう一度お試しください。'
  } elseif ($ex.Message -match 'メディアがありません|no media|挿入|互換性|incompatible|サポートされていない') {
    '未使用のCD-R（CD-RWやDVDは不可）を入れ直してください。'
  } else {
    'Windows Media Player などCDを使うアプリをすべて閉じ、未使用のCD-Rを入れ直してから、もう一度お試しください。'
  }
  Say ('ヒント：' + $hint) 'DarkYellow'
  Say ("※ 解決しない場合は、この画面の写真（エラーコード $hr）を送ってください。") 'DarkGray'
  Pause-Exit 1
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
