#!/usr/bin/env bash
# Records the README demo from `spark-dashboard --demo`.
#
#   ./dev/record-demo.sh                      # stamp from Cargo.toml's version
#   DEMO_VERSION=0.18.0 ./dev/record-demo.sh  # stamp for the release it ships in
#
# Builds the frontend and the backend, starts a demo server on 127.0.0.1:3001
# with a throwaway state dir, drives it with frontend/scripts/record-demo.mjs
# (Playwright), and turns its frames into
# docs/spark-dashboard-demo-X-Y-Z.{gif,mp4}. Older demo files in docs/ are
# deleted and the README's image link is pointed at the new GIF.
#
# Needs ffmpeg, Playwright's chromium (`cd frontend && npx playwright install
# chromium`), and internet access for the Hugging Face avatars and Google Fonts.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT=3001
URL="http://127.0.0.1:${PORT}"
FPS=15
GIF_BUDGET_BYTES=$((10 * 1024 * 1024))

step() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die() {
  printf '\nerror: %s\n' "$*" >&2
  exit 1
}

command -v ffmpeg >/dev/null 2>&1 || die "ffmpeg not found. Install it (macOS: brew install ffmpeg, Debian/Ubuntu: apt install ffmpeg) and re-run."
command -v node >/dev/null 2>&1 || die "node not found."
command -v npm >/dev/null 2>&1 || die "npm not found."
command -v cargo >/dev/null 2>&1 || die "cargo not found."
command -v curl >/dev/null 2>&1 || die "curl not found."

# Fail fast, before building anything: the README must have a link to rewrite.
grep -Eq '\./docs/spark-dashboard-demo-[0-9]+-[0-9]+-[0-9]+\.gif' "$ROOT/README.md" ||
  die "README.md has no ./docs/spark-dashboard-demo-X-Y-Z.gif image link to rewrite."

# A dev .env or shell must not leak simulated GPUs, a poll interval or a GPU
# pin into the recording; the demo has to look the same on every machine.
unset SPARK_DASHBOARD_SIMULATE_GPUS SPARK_DASHBOARD_POLL_INTERVAL SPARK_DASHBOARD_GPU_INDEX

# ── Version stamp ────────────────────────────────────────────────────────────
if [[ -n "${DEMO_VERSION:-}" ]]; then
  version="$DEMO_VERSION"
else
  version="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$ROOT/Cargo.toml" | head -n 1)"
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version '$version' is not X.Y.Z (set DEMO_VERSION to override)."
stamp="${version//./-}"
gif_rel="docs/spark-dashboard-demo-${stamp}.gif"
mp4_rel="docs/spark-dashboard-demo-${stamp}.mp4"

# Any HTTP answer at all (even a 404) means the port is taken.
if curl -sS -o /dev/null --max-time 2 "${URL}/healthz" 2>/dev/null; then
  die "something already answers on ${URL}; stop it first (the recorder needs port ${PORT})."
fi

# ── Cleanup: only the server this script started, and its temp dir ─────────
tmp_root="${TMPDIR:-/tmp}"
work_dir="$(mktemp -d "${tmp_root%/}/spark-demo.XXXXXX")"
server_pid=""
cleanup() {
  if [[ -n "$server_pid" ]] && kill -0 "$server_pid" 2>/dev/null; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf "$work_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

printf 'Recording the demo for %s -> %s\n' "$version" "$gif_rel"

# ── Build ────────────────────────────────────────────────────────────────────
step "Building the frontend"
(cd "$ROOT/frontend" && { [[ -d node_modules ]] || npm ci; } && npm run build) >"$work_dir/frontend-build.log" 2>&1 ||
  { cat "$work_dir/frontend-build.log" 2>/dev/null >&2 || true; die "frontend build failed."; }

step "Building the backend (release)"
(cd "$ROOT" && cargo build --release --locked) >"$work_dir/backend-build.log" 2>&1 ||
  { tail -n 40 "$work_dir/backend-build.log" 2>/dev/null >&2 || true; die "backend build failed."; }

# ── Server ───────────────────────────────────────────────────────────────────
step "Starting the demo server on ${URL}"
"${CARGO_TARGET_DIR:-$ROOT/target}/release/spark-dashboard" --demo --bind 127.0.0.1 --port "$PORT" \
  --state-dir "$work_dir/state" >"$work_dir/server.log" 2>&1 &
server_pid=$!
# The recorder starts capturing a fixed time after this, so the charts (about
# a minute of history) open on real waveforms and every run frames the same data.
server_started="$(date +%s)"
info "pid ${server_pid}, log ${work_dir}/server.log"

for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null --max-time 1 "${URL}/healthz" 2>/dev/null; then
    break
  fi
  kill -0 "$server_pid" 2>/dev/null || { cat "$work_dir/server.log" >&2; die "the demo server exited."; }
  sleep 0.5
done
curl -fsS -o /dev/null --max-time 1 "${URL}/healthz" || { cat "$work_dir/server.log" >&2; die "the demo server never became healthy."; }
info "healthy"

# ── Record ───────────────────────────────────────────────────────────────────
# The recorder only starts capturing once the page has loaded, the avatars and
# fonts are in and the server has been up for 70 s — the clip opens on scene 1.
step "Recording (about two minutes)"
SPARK_DEMO_SERVER_START="$server_started" node "$ROOT/frontend/scripts/record-demo.mjs" "${URL}/" "$work_dir/out" ||
  { tail -n 40 "$work_dir/server.log" >&2; die "the recorder failed."; }

kill "$server_pid" 2>/dev/null || true
wait "$server_pid" 2>/dev/null || true
server_pid=""

# ── Convert ──────────────────────────────────────────────────────────────────
# frames.txt is an ffmpeg concat list of lossless PNGs with their real
# durations; both outputs resample it to a constant ${FPS} fps.
frames=(-f concat -i "$work_dir/out/frames.txt")
filters="fps=${FPS}"

step "Encoding ${mp4_rel}"
ffmpeg -hide_banner -loglevel error -y "${frames[@]}" \
  -vf "$filters" -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart -an \
  "$work_dir/demo.mp4"

# Two passes: one palette for the whole clip, weighted towards what moves,
# then a stable ordered dither so unchanged pixels stay unchanged between
# frames and only the changed rectangle is stored.
step "Encoding ${gif_rel} (two-pass palette)"
ffmpeg -hide_banner -loglevel error -y "${frames[@]}" \
  -vf "${filters},palettegen=max_colors=256:stats_mode=diff" "$work_dir/palette.png"
ffmpeg -hide_banner -loglevel error -y "${frames[@]}" -i "$work_dir/palette.png" \
  -lavfi "${filters}[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" \
  "$work_dir/demo.gif"

gif_bytes="$(wc -c <"$work_dir/demo.gif" | tr -d ' ')"
if ((gif_bytes > GIF_BUDGET_BYTES)); then
  die "the GIF is $((gif_bytes / 1024)) KiB, over the $((GIF_BUDGET_BYTES / 1024)) KiB budget; nothing in docs/ was changed."
fi

# ── Publish into the repo ────────────────────────────────────────────────────
step "Replacing the demo files in docs/"
for old in "$ROOT"/docs/spark-dashboard-demo-*.gif "$ROOT"/docs/spark-dashboard-demo-*.mp4; do
  [[ -e "$old" ]] || continue
  rm -f "$old"
  # A re-recording of the same version is a replacement, not a removal.
  [[ "$old" == "$ROOT/$gif_rel" || "$old" == "$ROOT/$mp4_rel" ]] && continue
  info "removed ${old#"$ROOT"/}"
done
mv "$work_dir/demo.gif" "$ROOT/$gif_rel"
mv "$work_dir/demo.mp4" "$ROOT/$mp4_rel"

step "Pointing README.md at the new GIF"
sed -i.bak -E "s#\./docs/spark-dashboard-demo-[0-9]+-[0-9]+-[0-9]+\.gif#./${gif_rel}#" "$ROOT/README.md"
rm -f "$ROOT/README.md.bak"
grep -q "(./${gif_rel})" "$ROOT/README.md" || die "the README.md link was not rewritten."

duration() { ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$1" 2>/dev/null || echo '?'; }
size_kib() { echo "$(($(wc -c <"$1" | tr -d ' ') / 1024)) KiB"; }

step "Done"
info "${gif_rel}  $(size_kib "$ROOT/$gif_rel"), $(duration "$ROOT/$gif_rel") s"
info "${mp4_rel}  $(size_kib "$ROOT/$mp4_rel"), $(duration "$ROOT/$mp4_rel") s"
