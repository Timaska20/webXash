#!/usr/bin/env bash
set -euo pipefail
# Read-only isolated syntax validation. Does not alter services or system config.
task_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/webxash-rooms-check.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
chmod 755 "$scratch"
printf '#!/bin/sh\nexit 0\n' > "$scratch/rooms-server"
chmod 755 "$scratch/rooms-server"
sed "s|/opt/webxash-rooms|$scratch|g" "$task_dir/webxash-rooms.service" > "$scratch/webxash-rooms.service"
systemd-analyze verify "$scratch/webxash-rooms.service"
cat > "$scratch/nginx.conf" <<EOF
error_log stderr notice;
pid $scratch/nginx.pid;
events {}
http {
    access_log off;
    server {
        listen 127.0.0.1:18081;
        server_name localhost;
        include $task_dir/nginx-location.conf;
    }
}
EOF
nginx -t -c "$scratch/nginx.conf" -p "$scratch"
printf '%s\n' 'Template syntax checks passed; full live configuration was not checked.'
