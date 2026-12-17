WebXash rooms beta: visitors connect to a Python signaling service on a private-network Windows computer. The service supplies a shared room list and WebRTC setup; the host browser runs the game server. The site is still available without the room service. Original game data is not included.

The archive webxash-lan-rooms.zip contains the local signaling script and Windows launcher. WebSocket signaling is unencrypted on the LAN and has no room authentication: use a trusted network. Browser local-network permissions and a real multi-PC match still need verification.

Existing fixes include the exported errno location in the wrapper and correct CS/HL browser module selection when importing game archives. Microphone permission is optional.
