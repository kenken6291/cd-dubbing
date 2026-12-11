#!/bin/bash
# ============================================================
#  CDダビング工房 — Mac用 CDコピー／書き込みツール (cd-burn.command) v1.1.0
#  ・macOS標準の drutil だけで動作（追加インストール不要）
#  ・1: 音楽CD → 空のCD-R へ直接コピー（CD内のAIFFを一時保存して書き込み）
#  ・2: 書き込み用WAVフォルダ → 空のCD-R へ書き込み
#  使い方: ターミナルで  bash ~/Downloads/cd-burn.command
#  ※ 私的利用の範囲でご利用ください。コピーガード付きCDの複製には使えません。
# ============================================================
set -u

say() { printf "%s\n" "$*"; }
pause_exit() { echo; read -r -p "Enterキーで終了します" _; exit "${1:-0}"; }

clean_path() {
  local p="$1"
  p="${p%"${p##*[![:space:]]}"}"   # 末尾の空白
  p="${p#\'}"; p="${p%\'}"; p="${p#\"}"; p="${p%\"}"
  p="${p//\\ / }"                    # ドラッグ時の "\ " を空白に
  printf "%s" "$p"
}

find_audio_cd() {
  local v
  for v in /Volumes/*; do
    [ -d "$v" ] || continue
    if ls "$v"/*.aiff >/dev/null 2>&1 || ls "$v"/*.aif >/dev/null 2>&1; then
      printf "%s" "$v"; return 0
    fi
  done
  return 1
}

wait_blank() {
  local no="$1" total="$2"
  while true; do
    echo
    read -r -p "[$no/$total枚目] 空のCD-R（未使用）を入れて、Enterキーを押してください（やめる場合は q）: " ans
    [ "$ans" = "q" ] && return 1
    sleep 3
    if drutil status 2>/dev/null | grep -qi "blank"; then return 0; fi
    say "⚠️ 空のCD-Rが見つかりません。もう一度お試しください。"
  done
}

burn_folder() {
  local dir="$1" copies="$2" i
  for ((i = 1; i <= copies; i++)); do
    wait_blank "$i" "$copies" || { say "中止しました。"; return; }
    say "[$i/$copies枚目] 書き込み中です…終わるまでお待ちください。"
    if drutil burn -audio "$dir"; then
      say "✅ $i/$copies 枚目が完成しました！"
      drutil eject >/dev/null 2>&1
    else
      say "❌ 書き込みに失敗しました。CD-Rやドライブを確認してください。"
      return 1
    fi
  done
}

clear
say "============================================"
say "  💿 CDダビング工房 - Mac用 CDコピーツール"
say "============================================"
say "※ 私的利用の範囲でご利用ください。"
echo
say "  1: 音楽CD から 空のCD-R へコピー（CD→CD）"
say "  2: 書き込み用WAVフォルダ から 書き込み"
read -r -p "番号を入力してください: " mode

read -r -p "何枚作りますか？（そのままEnterで1枚）: " copies
[[ "$copies" =~ ^[0-9]+$ ]] && [ "$copies" -gt 0 ] || copies=1

if [ "$mode" = "1" ]; then
  echo
  read -r -p "コピーしたい音楽CDを入れて、デスクトップにCDが表示されたらEnterキーを押してください: " _
  src="$(find_audio_cd)" || { say "音楽CDが見つかりません（データCDやコピーガード付きCDは使えません）。"; pause_exit 1; }
  tmp="$(mktemp -d /tmp/cdd_copy.XXXXXX)"
  trap 'rm -rf "$tmp"' EXIT
  say "「$(basename "$src")」を読み込んでいます…（数分かかります）"
  n=0
  while IFS= read -r f; do
    n=$((n + 1))
    printf -v name "%02d %s" "$n" "$(basename "$f")"
    printf "  %s …" "$name"
    if cp "$f" "$tmp/$name"; then echo " OK"; else echo " 失敗"; say "読み込みに失敗しました。CDの傷や汚れを確認してください。"; pause_exit 1; fi
  done < <(ls "$src"/*.aif* | sort -V)
  say "✅ ${n}曲を読み込みました。元のCDを取り出します。"
  drutil eject >/dev/null 2>&1
  burn_folder "$tmp" "$copies"
elif [ "$mode" = "2" ]; then
  echo
  read -r -p "書き込み用WAVのフォルダを、この画面にドラッグ＆ドロップしてEnter: " dir
  dir="$(clean_path "$dir")"
  [ -d "$dir" ] || { say "フォルダが見つかりません：$dir"; pause_exit 1; }
  cnt=$(ls "$dir"/*.wav 2>/dev/null | wc -l | tr -d ' ')
  [ "$cnt" -gt 0 ] || { say "WAVファイルがありません。"; pause_exit 1; }
  say "${cnt}曲を書き込みます（ファイル名の順）。"
  burn_folder "$dir" "$copies"
else
  say "1 か 2 を入力してください。"; pause_exit 1
fi

echo
say "すべて終わりました。CDプレーヤーで再生を確認してください。"
pause_exit 0
