# Signaling deployment templates (experimental)

These files are examples and do not install or run anything. The browser game is not integrated or verified, and no public deployment is configured.

Build and test the server in `../signal` with Go. Run it behind a trusted HTTPS reverse proxy with WebSocket upgrade support; the service should listen only on loopback. The unit uses a dedicated `webxash-rooms` account and installs the executable under `/opt/webxash-rooms`. Review and adapt the unit, server Origin allowlist, limits and proxy configuration to the target system before use.

Use a dedicated WebSocket route; preserve existing web services, back up configuration, validate with `nginx -t` before reloading, and keep a tested rollback. Group codes and room identifiers are credentials: do not put them into URLs, request logs or source control. An Origin check is not authentication. No original game data belongs on the signaling service.

`bash check-templates.sh` checks template syntax in an isolated temporary configuration; it does not verify the actual host configuration or deploy a service.
