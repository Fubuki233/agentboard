#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

readonly ENV_FILE="${AGENTBOARD_ENV_FILE:-${HOME}/.config/agentboard/agentboard.env}"

[[ -f "${ENV_FILE}" ]] || {
  echo "Agentboard environment file is missing: ${ENV_FILE}" >&2
  exit 1
}

set_env_value() {
  local key="$1"
  local value="$2"
  local temporary_file
  temporary_file="$(mktemp "${ENV_FILE}.XXXXXX")"
  awk -v key="${key}" -v value="${value}" '
    BEGIN { found = 0 }
    index($0, key "=") == 1 {
      if (!found) print key "=" value
      found = 1
      next
    }
    { print }
    END { if (!found) print key "=" value }
  ' "${ENV_FILE}" >"${temporary_file}"
  chmod 600 "${temporary_file}"
  mv "${temporary_file}" "${ENV_FILE}"
}

set_env_value AGENTBOARD_SERVER_URLS \
  'https://agentboard.zyh111.icu:8443,https://www.zyh111.icu:8443/agentboard'
set_env_value AGENTBOARD_ALLOWED_HOSTS \
  'agentboard.zyh111.icu,www.zyh111.icu,oversea.zyh111.icu,192.168.100.121,192.168.100.123,WIN-99IUJVKN3H3'
set_env_value AGENTBOARD_ALLOWED_ORIGINS \
  'https://agentboard.zyh111.icu,https://agentboard.zyh111.icu:8443,https://www.zyh111.icu,https://www.zyh111.icu:8443,https://oversea.zyh111.icu,https://oversea.zyh111.icu:8443'
set_env_value AGENTBOARD_PORT_PROXY_DOMAINS \
  'agentboard.zyh111.icu=p.zyh111.icu,www.zyh111.icu=p.zyh111.icu,oversea.zyh111.icu=oversea.zyh111.icu,p.zyh111.icu'

echo "Agentboard gateway origins are configured."
