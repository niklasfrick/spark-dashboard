#!/usr/bin/env bash
# Gives the Claude credential to OpenShell, which keeps it out of the sandboxes
# and out of the factory. Run it again to replace the credential.
#
#   factory/openshell/setup.sh subscription    asks for a token from `claude setup-token`
#   factory/openshell/setup.sh api-key         asks for a key from the Claude Console
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
provider=${FACTORY_CLAUDE_PROVIDER:-spark-dashboard-claude}

case "${1:-}" in
  subscription) variable=CLAUDE_CODE_OAUTH_TOKEN ;;
  api-key) variable=ANTHROPIC_API_KEY ;;
  *)
    echo "Usage: $0 subscription|api-key" >&2
    exit 2
    ;;
esac
profile=spark-dashboard-claude-$1

openshell status >/dev/null || {
  echo "The OpenShell gateway does not answer. factory/README.md says how to install it." >&2
  exit 1
}

# Read from the terminal or a pipe, so that it is not in the shell's history.
read -rsp "Paste the credential: " "${variable?}"
echo
[ -n "${!variable}" ] || { echo "Nothing was pasted." >&2; exit 1; }
export "${variable?}"

openshell provider delete "$provider" >/dev/null 2>&1 || true
openshell profile delete "$profile" >/dev/null 2>&1 || true
openshell profile import -f "$here/claude-$1.yaml"
# Only the variable's name is on the command line. OpenShell reads the value itself.
openshell provider create --name "$provider" --type "$profile" --credential "$variable"
echo "OpenShell has the credential as \"$provider\"."
