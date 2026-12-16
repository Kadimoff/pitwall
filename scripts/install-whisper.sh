#!/usr/bin/env bash
# Local speech recognition for Pitwall's microphone button (T-106): builds
# whisper.cpp's `whisper-cli` and downloads a Whisper model, where
# `pitwall serve` looks for them:
#
#   ${PITWALL_WHISPER_DIR:-~/.local/share/pitwall/whisper}/whisper-cli
#   ${PITWALL_WHISPER_DIR:-~/.local/share/pitwall/whisper}/ggml-<model>.bin
#
# Usage: scripts/install-whisper.sh [model]     (default: small)
#   small  ~470 MB, good for Azerbaijani      base  ~140 MB, faster, more mistakes
#   medium ~1.5 GB, better still and slower   tiny  ~75 MB, for a quick try
#
# Needs git, cmake, a C++ compiler and curl; ffmpeg turns the browser's audio
# into what whisper reads. Nothing outside the folder above is written, apart
# from a temporary build folder that is removed at the end.

set -euo pipefail

model="${1:-small}"
case "$model" in
  tiny | base | small | medium | large-v3 | large-v3-turbo) ;;
  *) echo "unknown model '$model': tiny, base, small, medium, large-v3, large-v3-turbo" >&2; exit 2 ;;
esac

dir="${PITWALL_WHISPER_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pitwall/whisper}"
repo="${WHISPER_REPO:-https://github.com/ggml-org/whisper.cpp}"
ref="${WHISPER_REF:-}"

for tool in git cmake curl; do
  command -v "$tool" >/dev/null || { echo "$tool is missing: install it first" >&2; exit 1; }
done
command -v c++ >/dev/null || command -v g++ >/dev/null || command -v clang++ >/dev/null || {
  echo "no C++ compiler (g++ or clang++): install one first" >&2
  exit 1
}
command -v ffmpeg >/dev/null || echo "note: ffmpeg is missing; pitwall needs it to read the browser's audio" >&2

mkdir -p "$dir"
work="$(mktemp -d "$dir/build.XXXXXX")"
trap 'rm -rf "$work"' EXIT

if [ -x "$dir/whisper-cli" ]; then
  echo "whisper-cli is already in $dir"
else
  echo "building whisper-cli from $repo${ref:+ ($ref)} …"
  git clone --quiet --depth 1 ${ref:+--branch "$ref"} "$repo" "$work/src"
  cmake -S "$work/src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF >/dev/null
  cmake --build "$work/build" --target whisper-cli -j "$(nproc 2>/dev/null || echo 2)" >/dev/null
  install -m 755 "$work/build/bin/whisper-cli" "$dir/whisper-cli"
  echo "whisper-cli → $dir/whisper-cli"
fi

file="$dir/ggml-$model.bin"
if [ -s "$file" ]; then
  echo "the $model model is already in $dir"
else
  echo "downloading the $model model …"
  # A bar on a terminal; quiet (errors only) in a log.
  if [ -t 2 ]; then progress=(--progress-bar); else progress=(--silent --show-error); fi
  curl --fail --location "${progress[@]}" -o "$work/model.bin" \
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$model.bin"
  mv "$work/model.bin" "$file"
  echo "model → $file"
fi

echo "done. Restart \`pitwall serve\`: the microphone uses Whisper where the browser cannot listen."
