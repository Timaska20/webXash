# Experimental WebXash LAN bridge

Prototype: WebXash signaling and WebRTC data channels to a loopback-only UDP game server. Default listener is loopback. Explicit `--listen` must specify a private IPv4 on the host; `--target` must be loopback; `--origin` is exact. Uses Pion WebRTC and Gorilla WebSocket. Per-player UDP sockets preserve player identity. This is experimental and provides no authentication; origin checks are not authentication. Signaling uses unencrypted WebSocket; use only a trusted LAN.

Voice is not forwarded. The stock browser requires microphone permission even if voice is unused. The two-client test uses synthetic Pion clients and UDP echo. The Windows binary, native game server compatibility, deployed page access to local IP, actual game controls, extended multiplayer, and firewall behavior require testing. No original game assets are in this directory.

WebXash protocol reference: https://github.com/x8BitRain/webxash3d-fwgs/tree/d05890150456f14e09eb41db06e52b117b8ee267/docker/cs-web-server
