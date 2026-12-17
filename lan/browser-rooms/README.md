# Experimental browser rooms

This branch contains a work-in-progress for hosting a Counter-Strike room inside a WebXash browser tab. It is not integrated into the published page, is not deployed, and has not been validated as a complete match between two browser engines. It does not discover ordinary native UDP LAN servers.

- `signal/`: room registry and WebRTC signaling. It never needs game assets and does not forward gameplay packets.
- `transport/`: virtual-address and socket routing over WebRTC data channels.
- `site/`: experimental public-room screen and a reproducible staging script; opening the configured page requests the public room list.
- `deploy/`: generic configuration examples; these do not install or start anything.

Validated independently: signaling Go tests, UI and socket-routing tests, a browser WebRTC data-channel exchange, one real WASM host answering an OOB game query, and one real WASM guest connecting through this transport to a native test server. These checks do not establish a match between two WASM engines, actual gameplay, or reliable reconnects.

Original game files and proprietary assets are not included.
