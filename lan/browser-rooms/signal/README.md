# Browser rooms — isolated signaling prototype

**Preparation only. WebXash does not yet use this service.** This does not create a game server, discover native LAN games, forward game data, provide TURN, or prove that WebRTC clients can play together. Game assets do not enter this directory. Nothing has been deployed.

Go 1.25+ and the cached module `github.com/gorilla/websocket` are required. Run only on loopback for development:

```bash
go test ./...
go run . -listen 127.0.0.1:27100
```

`GET /health` returns `ok`; `/ws` upgrades requests whose exact `Origin` is `https://timaska20.github.io`. JSON messages must be text, max 64 KiB. The first message must arrive within 10 seconds:

1. Host: `{"type":"create","name":"Комната"}`. Response: `{"type":"created","room":"<128-bit hex token>"}`. This is a public room discoverable by anyone who can use the service; an unnamed legacy `create` is accepted with name `Комната`.
2. Guest: `{"type":"join","room":"<token>"}`. Guest receives `joined` with its unique `peer`; host receives `peer-joined` with the same peer.
3. Exchange `offer`, `answer`, or `candidate` with `payload` containing the SDP/ICE JSON object. Host supplies `peer`; guest's peer identity is assigned by the server and cannot be changed by the guest. The server relays signaling only and refuses other message types.
4. A departing guest triggers `peer-left`; closing the host disconnects everyone. A room expires after 4 hours and supports up to 3 guests and one host, matching the initial four-player game server. At most 100 rooms and 256 signaling connections are accepted. Each established connection is limited to a burst of 80 signaling messages and 40 messages/s sustained.

### Public room list

- Create a public room: `{"type":"create","name":"Комната"}` with the `group` field omitted or empty. Names are 1–64 Unicode code points, at most 256 UTF-8 bytes, and cannot contain control characters. An unnamed public create gets the default name `Комната`. Display names as text, never HTML.
- On a separate WebSocket, `{"type":"list"}` returns `{"type":"rooms","rooms":[{"room":"<token>","name":"Комната","players":1,"maxPlayers":4}]}` and closes. An empty list has `rooms:[]`. Poll only while the view is open, with a reasonable interval.
- Anyone able to use the service can discover the room identifier and join a public room. Public does not mean same LAN: visibility is global to this service. Neither this service nor the list checks that players share a physical network.

### Optional private group room list

A host may still send a 128-bit random `group` value (32 hexadecimal characters) along with `create`. Such a room is excluded from the public list. Only a `list` request with that exact group returns it. Each participant knowing the group learns the room token and can join; group codes must be generated with `crypto.getRandomValues` and shared privately. Never use guessable words or put secrets in URL query strings. Existing host and guest signaling stays unchanged.

Signaling sends WebSocket ping every 20 seconds and drops peers that do not respond for 75 seconds. Place a trusted TLS reverse proxy in front and configure it for WebSocket upgrades before any deployment.

The service caps concurrent WebSockets to 16 per normalized source IP and room creation to a burst of 6 with one token replenished every 15 seconds. At most 4096 source-IP entries are tracked; inactive entries expire after 10 minutes on subsequent activity. It does not log IP addresses. By default, proxy headers are ignored. With `-trust-loopback-proxy`, `X-Real-IP` is trusted only on loopback TCP connections and must be present and valid; the trusted reverse proxy must overwrite the header, not append or forward a user-supplied value. These limits are abuse mitigations, not authentication.

The prototype uses an Origin check, which is **not authentication**: non-browser clients can forge Origin. A public room token is intentionally visible in the public list and is not an access credential. Group room tokens and group codes should not be recorded in logs. There is no cross-network isolation or guarantee a WebRTC connection stays on the LAN; real browser tests must inspect the selected ICE candidate pair. For real deployment a WSS reverse proxy with a trusted certificate, network restrictions, explicit access controls and further abuse testing are required. No deployment is configured here.

`chromium_signaling_bridge_nomedia.py` and `chromium_signaling_bridge_fake_media.py` are synthetic integration checks. In one isolated test container on a temporary ordinary Docker bridge network without published ports, each test used one Chromium with two browser contexts and exchanged binary messages in both directions. The selected ICE pair was host/host over UDP in both runs. The first run used no media permission; the second requested fake audio once and stopped its tracks. The service connected to loopback and the page used a self-signed test TLS certificate. No game resources were loaded, and these results do not prove WebXash gameplay or connectivity on a physical LAN.

Earlier `--internal` Docker-network runs yielded no ICE candidates without a media permission. On an ordinary bridge network this was not reproduced. ICE behavior on user PCs, Wi-Fi client isolation, routing, and browsers remain to be verified. The tests use certificate bypass and other local diagnostics settings, which are not production configuration.

Inspired by the signaling/registration code in `webxash-engine/packages/webxash3d-mserver` (MIT). Original upstream is https://github.com/x8BitRain/webxash3d-fwgs . This prototype is separate and is not an official release.
