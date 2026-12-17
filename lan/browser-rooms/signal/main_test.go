package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const testOrigin = "https://timaska20.github.io"

func setup(t *testing.T) (*registry, string) {
	t.Helper()
	r := newRegistry(testOrigin)
	s := httptest.NewServer(http.HandlerFunc(r.serve))
	t.Cleanup(s.Close)
	return r, "ws" + strings.TrimPrefix(s.URL, "http")
}
func dial(t *testing.T, url, origin string) *websocket.Conn {
	t.Helper()
	h := http.Header{"Origin": []string{origin}}
	c, _, err := websocket.DefaultDialer.Dial(url, h)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
	return c
}
func send(t *testing.T, c *websocket.Conn, m message) {
	t.Helper()
	if err := c.WriteJSON(m); err != nil {
		t.Fatal(err)
	}
}
func recv(t *testing.T, c *websocket.Conn) message {
	t.Helper()
	var m message
	if err := c.ReadJSON(&m); err != nil {
		t.Fatal(err)
	}
	return m
}
func TestRoomSignalingAndCleanup(t *testing.T) {
	r, url := setup(t)
	host := dial(t, url, testOrigin)
	send(t, host, message{Type: "create"})
	created := recv(t, host)
	if created.Type != "created" || len(created.Room) != 32 {
		t.Fatalf("bad room: %+v", created)
	}
	guest := dial(t, url, testOrigin)
	send(t, guest, message{Type: "join", Room: created.Room})
	joined := recv(t, guest)
	notice := recv(t, host)
	if joined.Type != "joined" || notice.Type != "peer-joined" || joined.Peer != notice.Peer {
		t.Fatalf("bad join: %+v %+v", joined, notice)
	}
	payload := json.RawMessage(`{"type":"offer","sdp":"test"}`)
	send(t, host, message{Type: "offer", Peer: joined.Peer, Payload: payload})
	offer := recv(t, guest)
	if offer.Type != "offer" || string(offer.Payload) != string(payload) {
		t.Fatalf("bad offer: %+v", offer)
	}
	send(t, guest, message{Type: "answer", Payload: json.RawMessage(`{"type":"answer"}`)})
	answer := recv(t, host)
	if answer.Type != "answer" || answer.Peer != joined.Peer {
		t.Fatalf("bad answer: %+v", answer)
	}
	send(t, guest, message{Type: "candidate", Payload: json.RawMessage(`{"candidate":"abc"}`)})
	if m := recv(t, host); m.Type != "candidate" {
		t.Fatal(m)
	}
	_ = guest.Close()
	if m := recv(t, host); m.Type != "peer-left" || m.Peer != joined.Peer {
		t.Fatalf("bad leave: %+v", m)
	}
	_ = host.Close()
	for i := 0; i < 100; i++ {
		r.mu.Lock()
		count := len(r.rooms)
		r.mu.Unlock()
		if count == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("room not cleaned up")
}
func TestOriginAndRoomRejection(t *testing.T) {
	_, url := setup(t)
	h := http.Header{"Origin": []string{"https://evil.example"}}
	c, resp, err := websocket.DefaultDialer.Dial(url, h)
	if c != nil {
		c.Close()
	}
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("unexpected origin response: %v %v", resp, err)
	}
	c = dial(t, url, testOrigin)
	send(t, c, message{Type: "join", Room: strings.Repeat("a", 32)})
	if m := recv(t, c); m.Type != "unavailable" {
		t.Fatal(m)
	}
}
func TestRejectsNonSignalingAndDoesNotLeakToOtherGuest(t *testing.T) {
	_, url := setup(t)
	host := dial(t, url, testOrigin)
	send(t, host, message{Type: "create"})
	id := recv(t, host).Room
	one := dial(t, url, testOrigin)
	send(t, one, message{Type: "join", Room: id})
	p1 := recv(t, one).Peer
	_ = recv(t, host)
	two := dial(t, url, testOrigin)
	send(t, two, message{Type: "join", Room: id})
	p2 := recv(t, two).Peer
	_ = recv(t, host)
	send(t, host, message{Type: "offer", Peer: p2, Payload: json.RawMessage(`{"sdp":"two"}`)})
	if m := recv(t, two); m.Peer != p2 {
		t.Fatal(m)
	}
	send(t, one, message{Type: "answer", Peer: p2, Payload: json.RawMessage(`{"sdp":"one"}`)})
	if m := recv(t, host); m.Peer != p1 {
		t.Fatalf("guest spoofed identity: %+v", m)
	}
	send(t, one, message{Type: "game-data", Payload: json.RawMessage(`{"bytes":"not signaling"}`)})
	if _, _, err := one.ReadMessage(); err == nil {
		t.Fatal("game data should close connection")
	}
}

func TestGroupedListIsolationAndPresence(t *testing.T) {
	_, url := setup(t)
	group := strings.Repeat("a", 32)
	otherGroup := strings.Repeat("b", 32)
	host := dial(t, url, testOrigin)
	send(t, host, message{Type: "create", Group: group, Name: "Игра друзей"})
	room := recv(t, host).Room
	list := func(g string) message {
		c := dial(t, url, testOrigin)
		send(t, c, message{Type: "list", Group: g})
		return recv(t, c)
	}
	if m := list(group); m.Type != "rooms" || len(m.Rooms) != 1 || m.Rooms[0].Room != room || m.Rooms[0].Players != 1 {
		t.Fatalf("bad list: %+v", m)
	}
	if m := list(otherGroup); m.Type != "rooms" || len(m.Rooms) != 0 {
		t.Fatalf("group leaked: %+v", m)
	}
	guest := dial(t, url, testOrigin)
	send(t, guest, message{Type: "join", Room: room})
	recv(t, guest)
	recv(t, host)
	if m := list(group); len(m.Rooms) != 1 || m.Rooms[0].Players != 2 {
		t.Fatalf("presence: %+v", m)
	}
	guest.Close()
	recv(t, host)
	host.Close()
	for i := 0; i < 100; i++ {
		if m := list(group); len(m.Rooms) == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("closed room still listed")
}
func TestInvalidGroupAndRoomNameRejected(t *testing.T) {
	_, url := setup(t)
	for _, m := range []message{{Type: "list", Group: "short"}, {Type: "create", Group: "short", Name: "a"}, {Type: "create", Group: strings.Repeat("a", 32), Name: "bad\nname"}, {Type: "create", Name: "unscoped"}} {
		c := dial(t, url, testOrigin)
		send(t, c, m)
		if got := recv(t, c); got.Type != "unavailable" {
			t.Fatalf("accepted invalid: %+v", m)
		}
	}
}

func TestRoomNameUnicodeLimits(t *testing.T) {
	for _, tc := range []struct {
		name string
		ok   bool
	}{
		{strings.Repeat("я", 64), true},
		{strings.Repeat("я", 65), false},
		{strings.Repeat("😀", 64), true},
		{strings.Repeat("😀", 65), false},
		{"Комната друзей", true},
		{"", false},
		{"имя\nкомнаты", false},
		{"имя\u007fкомнаты", false},
		{string([]byte{0xff}), false},
	} {
		if got := validName(tc.name); got != tc.ok {
			t.Errorf("validName(%q) = %t, want %t", tc.name, got, tc.ok)
		}
	}
}

func TestRoomCapacityCountsHost(t *testing.T) {
	_, url := setup(t)
	group := strings.Repeat("c", 32)
	host := dial(t, url, testOrigin)
	send(t, host, message{Type: "create", Group: group, Name: "Test"})
	room := recv(t, host).Room
	for i := 0; i < 3; i++ {
		g := dial(t, url, testOrigin)
		send(t, g, message{Type: "join", Room: room})
		if m := recv(t, g); m.Type != "joined" {
			t.Fatal(m)
		}
		recv(t, host)
	}
	list := dial(t, url, testOrigin)
	send(t, list, message{Type: "list", Group: group})
	m := recv(t, list)
	if len(m.Rooms) != 1 || m.Rooms[0].Players != 4 || m.Rooms[0].MaxPlayers != 4 {
		t.Fatalf("bad advertised capacity: %+v", m)
	}
	extra := dial(t, url, testOrigin)
	send(t, extra, message{Type: "join", Room: room})
	if m := recv(t, extra); m.Type != "unavailable" {
		t.Fatalf("over capacity: %+v", m)
	}
}
