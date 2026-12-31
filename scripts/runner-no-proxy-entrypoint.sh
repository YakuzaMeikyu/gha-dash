#!/usr/bin/env bash
set -euo pipefail

DOH_ENABLED="${GHA_DASH_DOH_ENABLED:-true}"
DOH_URL="${GHA_DASH_DOH_URL:-https://dns.alidns.com/resolve}"
DEFAULT_DOH_HOSTS="github.com api.github.com codeload.github.com ssh.github.com tokenghub.actions.githubusercontent.com broker.actions.githubusercontent.com results-receiver.actions.githubusercontent.com"
DOH_HOSTS="${GHA_DASH_DOH_HOSTS-$DEFAULT_DOH_HOSTS}"
DOH_FALLBACK="${GHA_DASH_DOH_FALLBACK_IPS:-}"
DOH_INTERVAL="${GHA_DASH_DOH_INTERVAL:-45}"
DOH_PROBE_TIMEOUT="${GHA_DASH_DOH_PROBE_TIMEOUT:-3}"
DOH_PROBE_PORT="${GHA_DASH_DOH_PROBE_PORT:-443}"
DOH_HOSTS_FILE="${GHA_DASH_DOH_HOSTS_FILE:-/etc/hosts}"
DOH_MARKER="${GHA_DASH_DOH_MARKER:-# actions-runner-doh}"
DOH_WATCHDOG="${GHA_DASH_DOH_WATCHDOG:-true}"
SSH_OVER_443="${GHA_DASH_GIT_SSH_OVER_443:-false}"
ONCE="false"

if [[ "${1:-}" == "--once" ]]; then
  ONCE="true"
  shift
fi

declare -A selected=()

host_list() {
  printf '%s' "$DOH_HOSTS" | tr ', ' '\n\n' | sed '/^$/d'
}

resolve_ipv4() {
  local host="$1" body
  body="$(curl -fsS --max-time "$DOH_PROBE_TIMEOUT" -H 'accept: application/dns-json' "$DOH_URL?name=$host&type=A" 2>/dev/null)" || return 0
  printf '%s' "$body" | grep -oE '"data"[[:space:]]*:[[:space:]]*"[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+"' | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' || true
}

fallback_candidates() {
  local host="$1" token
  for token in $DOH_FALLBACK; do
    if [[ "$token" == *=* ]]; then
      if [[ "${token%%=*}" == "$host" ]]; then
        printf '%s\n' "${token#*=}" | tr '|' '\n'
      fi
    else
      printf '%s\n' "$token"
    fi
  done
}

probe_ip() {
  local ip="$1"
  timeout "$DOH_PROBE_TIMEOUT" bash -c "exec 3<>/dev/tcp/$ip/$DOH_PROBE_PORT" >/dev/null 2>&1
}

pinned_ip() {
  local host="$1" line body ip name
  [[ -f "$DOH_HOSTS_FILE" ]] || return 0
  while IFS= read -r line; do
    [[ "$line" == *"$DOH_MARKER" ]] || continue
    body="${line%%"$DOH_MARKER"*}"
    read -r ip name _ <<< "$body" || true
    if [[ "$name" == "$host" ]]; then
      printf '%s\n' "$ip"
      return 0
    fi
  done < "$DOH_HOSTS_FILE"
}

refresh_hosts() {
  local host current candidate ip candidates tmp
  local -a hosts=()
  selected=()
  mapfile -t hosts < <(host_list)
  for host in "${hosts[@]}"; do
    current="$(pinned_ip "$host" || true)"
    if [[ -n "$current" ]] && probe_ip "$current"; then
      selected["$host"]="$current"
      continue
    fi
    ip=""
    candidates="$(resolve_ipv4 "$host")"
    if [[ -n "$(fallback_candidates "$host")" ]]; then
      candidates+=$'\n'"$(fallback_candidates "$host")"
    fi
    while IFS= read -r candidate; do
      [[ -n "$candidate" ]] || continue
      [[ "$candidate" == "$current" ]] && continue
      if probe_ip "$candidate"; then
        ip="$candidate"
        break
      fi
    done <<< "$candidates"
    if [[ -z "$ip" ]]; then
      ip="$current"
    fi
    if [[ -n "$ip" ]]; then
      selected["$host"]="$ip"
    else
      printf 'runner-no-proxy-entrypoint: no reachable address for %s\n' "$host" >&2
    fi
  done
  tmp="$(mktemp "${TMPDIR:-/tmp}/gha-dash-hosts.XXXXXX")"
  if [[ -f "$DOH_HOSTS_FILE" ]]; then
    grep -vF -- "$DOH_MARKER" "$DOH_HOSTS_FILE" > "$tmp" || true
  fi
  for host in "${hosts[@]}"; do
    ip="${selected["$host"]:-}"
    if [[ -n "$ip" ]]; then
      printf '%s %s %s\n' "$ip" "$host" "$DOH_MARKER" >> "$tmp"
    fi
  done
  cat "$tmp" > "$DOH_HOSTS_FILE"
  rm -f "$tmp"
}

runner_home() {
  local home="${GHA_DASH_RUNNER_HOME:-}"
  if [[ -n "$home" ]]; then
    printf '%s\n' "$home"
    return 0
  fi
  if [[ -d /home/runner ]]; then
    printf '%s\n' /home/runner
  else
    printf '%s\n' "${HOME:-/root}"
  fi
}

setup_git_ssh() {
  local home ssh_dir known_hosts gitconfig owner
  home="$(runner_home)"
  ssh_dir="${GHA_DASH_SSH_CONFIG_DIR:-/etc/ssh/ssh_config.d}"
  known_hosts="${GHA_DASH_SSH_KNOWN_HOSTS:-/etc/ssh/ssh_known_hosts}"
  gitconfig="${GHA_DASH_GITCONFIG:-$home/.gitconfig}"
  mkdir -p "$ssh_dir"
  cat > "$ssh_dir/gha-dash-github.conf" <<'EOF'
Host github.com
  HostName ssh.github.com
  Port 443
  User git
  ConnectTimeout 15
  ServerAliveInterval 10
  ServerAliveCountMax 3
EOF
  mkdir -p "$(dirname "$gitconfig")"
  touch "$gitconfig"
  if command -v git >/dev/null 2>&1; then
    git config --file "$gitconfig" 'url.git@github.com:.insteadOf' 'https://github.com/'
    git config --file "$gitconfig" 'safe.directory' '*'
  else
    printf '\n[url "git@github.com:"]\n\tinsteadOf = https://github.com/\n[safe]\n\tdirectory = *\n' >> "$gitconfig"
  fi
  if command -v ssh-keyscan >/dev/null 2>&1; then
    mkdir -p "$(dirname "$known_hosts")"
    touch "$known_hosts"
    if ! grep -qF '[ssh.github.com]:443' "$known_hosts"; then
      ssh-keyscan -p 443 ssh.github.com >> "$known_hosts" 2>/dev/null || true
    fi
  fi
  if [[ "$gitconfig" == "$home/.gitconfig" ]] && [[ -d "$home" ]]; then
    owner="$(stat -c '%u:%g' "$home" 2>/dev/null || true)"
    if [[ -n "$owner" ]]; then
      chown "$owner" "$gitconfig" 2>/dev/null || true
    fi
  fi
}

if [[ "$DOH_ENABLED" == "true" ]]; then
  refresh_hosts || printf 'runner-no-proxy-entrypoint: hosts refresh failed\n' >&2
fi
if [[ "$SSH_OVER_443" == "true" ]]; then
  setup_git_ssh || printf 'runner-no-proxy-entrypoint: ssh setup failed\n' >&2
fi

if [[ "$ONCE" == "true" ]]; then
  exit 0
fi

if [[ "$DOH_ENABLED" == "true" ]] && [[ "$DOH_WATCHDOG" == "true" ]] && [[ "$DOH_INTERVAL" =~ ^[0-9]+$ ]] && [[ "$DOH_INTERVAL" -gt 0 ]]; then
  (
    while true; do
      sleep "$DOH_INTERVAL"
      refresh_hosts >/dev/null 2>&1 || true
    done
  ) &
  disown || true
fi

if [[ $# -gt 0 ]]; then
  exec "$@"
fi
