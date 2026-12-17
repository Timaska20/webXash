// Browser Rooms is an experimental signaling-only rendezvous service.
package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gorilla/websocket"
)

const maxMessage = 64 << 10

// Match the initial WebXash listen server: four slots include the host.
const maxGuests = 3
const roomLifetime = 4 * time.Hour
const initTimeout = 10 * time.Second

type message struct {
	Type    string          `json:"type"`
	Room    string          `json:"room,omitempty"`
	Peer    string          `json:"peer,omitempty"`
	Payload json.RawMessage `json:"payload,omitempty"`
	Group   string          `json:"group,omitempty"`
	Name    string          `json:"name,omitempty"`
	Rooms   []roomSummary   `json:"rooms,omitempty"`
}
type roomSummary struct {
	Room       string `json:"room"`
	Name       string `json:"name"`
	Players    int    `json:"players"`
	MaxPlayers int    `json:"maxPlayers"`
}
type client struct {
	conn *websocket.Conn
	mu   sync.Mutex
}

func (c *client) send(v message) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return c.conn.WriteJSON(v)
}
func (c *client) close() { _ = c.conn.Close() }
func (c *client) sendRoomList(rooms []roomSummary) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return c.conn.WriteJSON(struct {
		Type  string        `json:"type"`
		Rooms []roomSummary `json:"rooms"`
	}{"rooms", rooms})
}

type room struct {
	host   *client
	guests map[string]*client
	timer  *time.Timer
	group  string
	name   string
}
type registry struct {
	mu          sync.Mutex
	rooms       map[string]*room
	upgrader    websocket.Upgrader
	maxRooms    int
	origin      string
	connections chan struct{}
}

func newRegistry(origin string) *registry {
	return &registry{rooms: make(map[string]*room), maxRooms: 100, origin: origin, connections: make(chan struct{}, 256), upgrader: websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == origin }}}
}
func randomID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
func validID(s string) bool {
	if len(s) != 32 {
		return false
	}
	_, e := hex.DecodeString(s)
	return e == nil
}
func validName(s string) bool {
	if len(s) < 1 || len(s) > 256 || !utf8.ValidString(s) || utf8.RuneCountInString(s) > 64 {
		return false
	}
	for _, c := range s {
		if unicode.IsControl(c) {
			return false
		}
	}
	return true
}
func (r *registry) create(c *client, group, name string) (string, error) {
	if group != "" && (!validID(group) || !validName(name)) {
		return "", errors.New("invalid group or name")
	}
	if group == "" && name != "" {
		return "", errors.New("name requires group")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.rooms) >= r.maxRooms {
		return "", errors.New("server full")
	}
	for i := 0; i < 3; i++ {
		id, err := randomID()
		if err != nil {
			return "", err
		}
		if _, exists := r.rooms[id]; exists {
			continue
		}
		rm := &room{host: c, guests: make(map[string]*client), group: group, name: name}
		r.rooms[id] = rm
		rm.timer = time.AfterFunc(roomLifetime, func() { r.destroy(id, rm) })
		return id, nil
	}
	return "", errors.New("id generation failed")
}
func (r *registry) list(group string) ([]roomSummary, error) {
	if !validID(group) {
		return nil, errors.New("invalid group")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rooms := make([]roomSummary, 0)
	for id, rm := range r.rooms {
		if rm.group == group {
			rooms = append(rooms, roomSummary{Room: id, Name: rm.name, Players: 1 + len(rm.guests), MaxPlayers: 1 + maxGuests})
		}
	}
	return rooms, nil
}
func (r *registry) destroy(id string, expected *room) {
	r.mu.Lock()
	rm := r.rooms[id]
	if rm == nil || (expected != nil && rm != expected) {
		r.mu.Unlock()
		return
	}
	delete(r.rooms, id)
	rm.timer.Stop()
	guests := make([]*client, 0, len(rm.guests))
	for _, c := range rm.guests {
		guests = append(guests, c)
	}
	r.mu.Unlock()
	rm.host.close()
	for _, c := range guests {
		c.close()
	}
}
func (r *registry) join(id string, c *client) (string, *room, error) {
	if len(id) != 32 {
		return "", nil, errors.New("room not found")
	}
	if _, e := hex.DecodeString(id); e != nil {
		return "", nil, errors.New("room not found")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm := r.rooms[id]
	if rm == nil {
		return "", nil, errors.New("room not found")
	}
	if len(rm.guests) >= maxGuests {
		return "", nil, errors.New("room full")
	}
	for i := 0; i < 3; i++ {
		peer, e := randomID()
		if e != nil {
			return "", nil, e
		}
		if _, exists := rm.guests[peer]; exists {
			continue
		}
		rm.guests[peer] = c
		return peer, rm, nil
	}
	return "", nil, errors.New("id generation failed")
}
func (r *registry) leave(id, peer string, c *client) {
	r.mu.Lock()
	rm := r.rooms[id]
	if rm == nil || rm.guests[peer] != c {
		r.mu.Unlock()
		return
	}
	delete(rm.guests, peer)
	host := rm.host
	r.mu.Unlock()
	_ = host.send(message{Type: "peer-left", Peer: peer})
}
func (r *registry) destination(id, peer string, sender *client) *client {
	r.mu.Lock()
	defer r.mu.Unlock()
	rm := r.rooms[id]
	if rm == nil {
		return nil
	}
	if sender == rm.host {
		return rm.guests[peer]
	}
	if rm.guests[peer] == sender {
		return rm.host
	}
	return nil
}
func (r *registry) serve(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet || req.Header.Get("Origin") != r.origin {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	select {
	case r.connections <- struct{}{}:
	default:
		http.Error(w, "busy", http.StatusServiceUnavailable)
		return
	}
	defer func() { <-r.connections }()
	ws, err := r.upgrader.Upgrade(w, req, nil)
	if err != nil {
		return
	}
	c := &client{conn: ws}
	defer c.close()
	ws.SetReadLimit(maxMessage)
	_ = ws.SetReadDeadline(time.Now().Add(initTimeout))
	var init message
	if ws.ReadJSON(&init) != nil {
		return
	}
	// Browsers answer protocol-level pings automatically. Keep signaling alive
	// behind ordinary idle-timeout reverse proxies; dead peers are cleaned up.
	_ = ws.SetReadDeadline(time.Now().Add(75 * time.Second))
	ws.SetPongHandler(func(string) error { return ws.SetReadDeadline(time.Now().Add(75 * time.Second)) })
	done := make(chan struct{})
	defer close(done)
	go func() {
		ticker := time.NewTicker(20 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				if ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
					return
				}
			}
		}
	}()
	var id, peer string
	var rm *room
	switch init.Type {
	case "list":
		rooms, e := r.list(init.Group)
		if e != nil {
			_ = c.send(message{Type: "unavailable"})
			return
		}
		if rooms == nil {
			rooms = []roomSummary{}
		}
		// An empty array must still be present even though message.Rooms is omitempty.
		_ = c.sendRoomList(rooms)
		return
	case "create":
		id, err = r.create(c, init.Group, init.Name)
		if err != nil {
			_ = c.send(message{Type: "unavailable"})
			return
		}
		defer r.destroy(id, nil)
		if c.send(message{Type: "created", Room: id}) != nil {
			return
		}
	case "join":
		id = init.Room
		peer, rm, err = r.join(id, c)
		if err != nil {
			_ = c.send(message{Type: "unavailable"})
			return
		}
		defer r.leave(id, peer, c)
		if c.send(message{Type: "joined", Peer: peer}) != nil {
			return
		}
		if rm.host.send(message{Type: "peer-joined", Peer: peer}) != nil {
			return
		}
	default:
		return
	}
	// A bounded token bucket prevents a peer from flooding other connections.
	tokens := 80.0
	last := time.Now()
	for {
		var m message
		if ws.ReadJSON(&m) != nil {
			return
		}
		now := time.Now()
		tokens += (now.Sub(last).Seconds() * 40)
		if tokens > 80 {
			tokens = 80
		}
		last = now
		if tokens < 1 {
			return
		}
		tokens--
		if m.Type != "offer" && m.Type != "answer" && m.Type != "candidate" {
			return
		}
		if len(m.Payload) == 0 || !json.Valid(m.Payload) || string(m.Payload) == "null" {
			return
		}
		var object map[string]json.RawMessage
		if json.Unmarshal(m.Payload, &object) != nil || object == nil {
			return
		}
		to := m.Peer
		if peer != "" {
			to = peer
		}
		dst := r.destination(id, to, c)
		if dst == nil {
			return
		}
		if err = dst.send(message{Type: m.Type, Peer: to, Payload: m.Payload}); err != nil {
			return
		}
	}
}

var rOrigin = "https://timaska20.github.io"

func main() {
	listen := flag.String("listen", "127.0.0.1:27100", "HTTP listen address, use TLS reverse proxy for deployment")
	flag.Parse()
	r := newRegistry(rOrigin)
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", r.serve)
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("ok\n"))
	})
	s := &http.Server{Addr: *listen, Handler: mux, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 8192}
	log.Printf("browser rooms (experimental) listening on %s", strconv.Quote(*listen))
	if err := s.ListenAndServe(); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}
