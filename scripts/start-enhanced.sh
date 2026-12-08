#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export DSH_HOME="${DSH_ENHANCED_HOME:-$PWD/.local/enhanced-home}"
source scripts/enhanced-node.sh
patches=(--patch apps/cli/config/examples/ztt/cordis.yml)
case "${DSH_ENHANCED_WORKFLOW_ENGINE:-typescript}" in
  typescript) ;;
  flowable) patches+=(--patch apps/cli/config/examples/ztt-flowable-legacy/cordis.yml) ;;
  *) printf '%s\n' 'DSH_ENHANCED_WORKFLOW_ENGINE must be typescript or flowable' >&2; exit 2 ;;
esac
exec "$enhanced_node" --import tsx/esm apps/cli/src/bin.ts --profile enhanced "${patches[@]}" --host 127.0.0.1 --port "${DSH_ENHANCED_PORT:-3001}" --no-open "$@"
