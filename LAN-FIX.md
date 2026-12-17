Experimental local-network fix: the WebXash wrapper was trying to use an unexported ccall function and returning the errno value where the network code needs its address. The patched wrapper calls the already-exported ___errno_location directly. Original upstream files remain for cached clients. Runtime and real Windows LAN testing are incomplete. No game files are included in this change.

Microphone permission is optional for LAN play: if unavailable or denied, the WebRTC connection continues without voice. Tested locally with permission explicitly denied; this LAN gateway does not carry voice audio.

Select the correct CS/HL browser client and menu modules. Skip the three native client binaries on import, and accept ZIP archives with valve/ and cstrike/ under one wrapper directory.

Experimental browser-hosted rooms: the public list and WebRTC signaling are prepared for deployment. Each player supplies their own game resources locally. Direct gameplay between two browser-hosted WASM engines still requires testing on actual PCs; service unavailability must not prevent single-player use.
