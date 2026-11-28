#!/usr/bin/env bash
# Installs an optional helper that gives Merge Ahead your `gh auth token`, so you don't have to paste it.
#
#   native-host/install.sh                install for the extension loaded from this repo's src/
#   native-host/install.sh <extension-id> install for a different extension ID (see chrome://extensions)
#   native-host/install.sh --uninstall    remove it
#
# Run it again if you move the repo: Chrome derives an unpacked extension's ID from its folder's path.
set -euo pipefail

HOST=merge_ahead.gh_token

case "$(uname)" in
  Darwin)
    hosts_dir="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
    helper_dir="$HOME/Library/Application Support/Merge Ahead"
    ;;
  Linux)
    hosts_dir="$HOME/.config/google-chrome/NativeMessagingHosts"
    helper_dir="${XDG_DATA_HOME:-$HOME/.local/share}/merge-ahead"
    ;;
  MINGW* | MSYS* | CYGWIN*)
    echo "On Windows, run this in PowerShell instead:" >&2
    echo "  powershell -ExecutionPolicy Bypass -File native-host\\install.ps1" >&2
    exit 1
    ;;
  *)
    echo "Only macOS, Linux and Windows (with install.ps1) are supported." >&2
    exit 1
    ;;
esac
manifest="$hosts_dir/$HOST.json"
helper="$helper_dir/gh-token"

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$manifest" "$helper"
  rmdir "$helper_dir" 2>/dev/null || true
  echo "Removed the Merge Ahead token helper."
  exit 0
fi

if [[ -n "${1:-}" ]]; then
  id="$1"
else
  src="$(cd "$(dirname "$0")/../src" && pwd -P)"
  # Chrome's ID for an unpacked extension: the first 32 hex digits of the SHA-256 of its path, mapped 0-f to a-p.
  id="$(printf %s "$src" | shasum -a 256 | head -c 32 | tr 0-9a-f a-p)"
fi
if [[ ! "$id" =~ ^[a-p]{32}$ ]]; then
  echo "Not an extension ID: $id" >&2
  exit 1
fi

# Chrome starts the helper without your shell's PATH, so it gets gh's full path.
gh="$(command -v gh)" || {
  echo "gh isn't installed: https://cli.github.com" >&2
  exit 1
}
printf -v gh_quoted %q "$gh"

mkdir -p "$hosts_dir" "$helper_dir"

cat >"$helper" <<EOF
#!/bin/bash
# Chrome native messaging host for Merge Ahead, written by native-host/install.sh.
# Replies to any message with {"token": "…"} from \`gh auth token\`, or {"error": "…"}.
export LC_ALL=C

# A message is its length as 4 bytes in native byte order (little-endian on Intel and Apple silicon), then JSON.
reply() {
  local n=\${#1}
  printf "\$(printf '\\\\%03o' \$((n & 255)) \$((n >> 8 & 255)) \$((n >> 16 & 255)) \$((n >> 24 & 255)))"
  printf %s "\$1"
}

if token="\$($gh_quoted auth token 2>/dev/null)" && [[ "\$token" =~ ^[A-Za-z0-9_]+\$ ]]; then
  reply "{\"token\":\"\$token\"}"
else
  reply '{"error":"gh auth token failed. Run gh auth login."}'
fi
EOF
chmod 700 "$helper"

cat >"$manifest" <<EOF
{
  "name": "$HOST",
  "description": "Gives Merge Ahead your GitHub CLI token",
  "path": "$helper",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$id/"]
}
EOF

echo "Installed the Merge Ahead token helper for extension $id."
echo "Check that the ID matches Merge Ahead's card in chrome://extensions, then reload the extension."
