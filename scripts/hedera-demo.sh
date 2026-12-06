#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
umask 077
export PATH="$HOME/.cargo/bin:$PATH"

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    set +u
    . "$NVM_DIR/nvm.sh"
    set -u
  fi
fi
for tool in node npm cargo curl sqlite3; do
  command -v "$tool" >/dev/null || { printf 'Missing %s\n' "$tool" >&2; exit 1; }
done

mode="${1:-hedera}"
case "$mode" in
  hedera) gateway=serve ;;
  governed) gateway=serve-governed ;;
  *) printf 'Usage: %s [hedera|governed]\n' "$0" >&2; exit 1 ;;
esac
export LOOKER_PAYER_KEY_FILE="${LOOKER_PAYER_KEY_FILE:-state/hedera-faucet-buyer.pem}"
upstream_bind="${LOOKER_DEMO_UPSTREAM_BIND:-127.0.0.1:8081}"
gateway_bind="${LOOKER_DEMO_GATEWAY_BIND:-127.0.0.1:8080}"
upstream_origin="http://$upstream_bind"
gateway_origin="http://$gateway_bind"
mkdir -p state/live-demo
testnet=state/live-demo

if [[ ! -d adapters/node_modules/@x402/hedera ]]; then
  npm install --prefix adapters
fi
accounts="$(node adapters/hedera-live.mjs accounts)"
printf 'Hedera accounts: %s\n' "$accounts"
seller="$(printf '%s' "$accounts" | node -pe 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).seller')"
export LOOKER_RECIPIENT="$seller"
cargo build --bin looker
binary="${CARGO_TARGET_DIR:-target}/debug/looker"
if [[ ! -s "$testnet/hedera.sqlite" ]]; then
  cat examples/hedera/schema.sql examples/hedera/fixture.sql | sqlite3 -bail "$testnet/hedera.sqlite"
fi
"$binary" import examples/hedera/openapi.json "$upstream_origin" \
  /hedera/transfer-summary transfer-summary 100000 0.0.0 "$seller" > "$testnet/route.json"
if [[ "$gateway" == serve-governed ]]; then
  printf 'Route digest: '
  "$binary" route-digest "$testnet/route.json"
fi

pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
wait_for() {
  local pid="$1" url="$2" log="$3"
  for ((attempt=0; attempt<40; attempt++)); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if curl -fsS --max-time 1 "$url" >/dev/null 2>&1; then return; fi
    sleep 0.25
  done
  printf 'Service unavailable at %s\n' "$url" >&2
  cat "$log" >&2
  return 1
}
"$binary" hedera-example "$upstream_bind" "$testnet/hedera.sqlite" > "$testnet/upstream.log" 2>&1 &
pids+=("$!")
wait_for "$!" "$upstream_origin/openapi.json" "$testnet/upstream.log"
"$binary" "$gateway" "$testnet/route.json" "$gateway_origin" "$gateway_bind" \
  "$testnet/gateway-state" > "$testnet/gateway.log" 2>&1 &
pids+=("$!")
wait_for "$!" "$gateway_origin/routes" "$testnet/gateway.log"
node adapters/hedera-live.mjs pay "$gateway_origin" "${LOOKER_DEMO_PAYMENT_FILE:-$testnet/payment.json}"
