// Experimental WebXash WebRTC-to-UDP bridge. Not a production service.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

type signal struct {
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}
type signalWriter struct {
	mu sync.Mutex
	ws *websocket.Conn
}

func (w *signalWriter) send(event string, data any) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.ws.WriteJSON(struct {
		Event string `json:"event"`
		Data  any    `json:"data"`
	}{event, data})
}

type gateway struct {
	api      *webrtc.API
	target   *net.UDPAddr
	origin   string
	slots    chan struct{}
	upgrader websocket.Upgrader
}

func private(ip net.IP) bool {
	return ip != nil && (ip.IsLoopback() || ip.IsPrivate()) && ip.To4() != nil
}

func (g *gateway) handle(w http.ResponseWriter, r *http.Request) {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || !private(net.ParseIP(host)) || r.Header.Get("Origin") != g.origin {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	select {
	case g.slots <- struct{}{}:
	default:
		http.Error(w, "busy", http.StatusServiceUnavailable)
		return
	}
	defer func() { <-g.slots }()
	ws, err := g.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(1 << 20)
	sw := &signalWriter{ws: ws}
	pc, err := g.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		log.Printf("peer: %v", err)
		return
	}
	defer pc.Close()
	udp, err := net.DialUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)}, g.target)
	if err != nil {
		log.Printf("udp: %v", err)
		return
	}
	defer udp.Close()
	if _, err = pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		log.Printf("audio: %v", err)
		return
	}
	// Chrome sends a microphone track upstream; consume its RTP even though the
	// experimental gateway does not implement voice forwarding.
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		buf := make([]byte, 2048)
		for {
			if _, _, e := track.Read(buf); e != nil {
				return
			}
		}
	})
	unordered := false
	retransmits := uint16(0)
	write, err := pc.CreateDataChannel("write", &webrtc.DataChannelInit{Ordered: &unordered, MaxRetransmits: &retransmits})
	if err != nil {
		return
	}
	write.OnOpen(func() {
		go func() {
			buf := make([]byte, 8192)
			for {
				n, e := udp.Read(buf)
				if e != nil {
					return
				}
				if e = write.Send(buf[:n]); e != nil {
					return
				}
			}
		}()
		read, e := pc.CreateDataChannel("read", &webrtc.DataChannelInit{Ordered: &unordered, MaxRetransmits: &retransmits})
		if e != nil {
			log.Printf("read channel: %v", e)
			return
		}
		read.OnMessage(func(m webrtc.DataChannelMessage) {
			if !m.IsString && len(m.Data) <= 8192 {
				if _, e := udp.Write(m.Data); e != nil {
					log.Printf("udp write: %v", e)
				}
			}
		})
	})
	var candidateMu sync.Mutex
	var pending []webrtc.ICECandidateInit
	answered := false
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			return
		}
		candidateMu.Lock()
		defer candidateMu.Unlock()
		if !answered {
			pending = append(pending, c.ToJSON())
			return
		}
		_ = sw.send("candidate", c.ToJSON())
	})
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		return
	}
	if err = pc.SetLocalDescription(offer); err != nil {
		return
	}
	if err = sw.send("offer", offer); err != nil {
		return
	}
	var inboundPending []webrtc.ICECandidateInit
	remoteReady := false
	for {
		var msg signal
		if err = ws.ReadJSON(&msg); err != nil {
			return
		}
		switch msg.Event {
		case "answer":
			var answer webrtc.SessionDescription
			if json.Unmarshal(msg.Data, &answer) != nil {
				return
			}
			if err = pc.SetRemoteDescription(answer); err != nil {
				log.Printf("answer: %v", err)
				return
			}
			remoteReady = true
			for _, candidate := range inboundPending {
				if err = pc.AddICECandidate(candidate); err != nil {
					log.Printf("queued candidate: %v", err)
				}
			}
			inboundPending = nil
			candidateMu.Lock()
			answered = true
			for _, c := range pending {
				_ = sw.send("candidate", c)
			}
			pending = nil
			candidateMu.Unlock()
		case "candidate":
			var candidate webrtc.ICECandidateInit
			if json.Unmarshal(msg.Data, &candidate) != nil {
				return
			}
			if !remoteReady {
				if len(inboundPending) >= 64 {
					return
				}
				inboundPending = append(inboundPending, candidate)
				continue
			}
			if err = pc.AddICECandidate(candidate); err != nil {
				log.Printf("candidate: %v", err)
			}
		default:
			return
		}
	}
}

func run() error {
	listen := flag.String("listen", "127.0.0.1:27016", "private IPv4 and TCP signaling port")
	icePort := flag.Int("ice-port", 27018, "WebRTC UDP port")
	origin := flag.String("origin", "https://timaska20.github.io", "exact allowed browser Origin")
	target := flag.String("target", "127.0.0.1:27015", "local game server UDP")
	flag.Parse()
	addr, err := net.ResolveTCPAddr("tcp4", *listen)
	if err != nil || addr == nil || !private(addr.IP) || addr.Port == 0 {
		return errors.New("listen must be a specific private or loopback IPv4 and nonzero port")
	}
	dst, err := net.ResolveUDPAddr("udp4", *target)
	if err != nil || dst == nil || !dst.IP.IsLoopback() || dst.Port == 0 {
		return errors.New("target must be a loopback IPv4 address and nonzero port")
	}
	if *icePort < 1 || *icePort > 65535 {
		return errors.New("invalid ICE port")
	}
	// Open only the explicitly selected interface; never bind 0.0.0.0.
	uc, err := net.ListenUDP("udp4", &net.UDPAddr{IP: addr.IP, Port: *icePort})
	if err != nil {
		return err
	}
	defer uc.Close()
	mux := ice.NewUDPMuxDefault(ice.UDPMuxParams{UDPConn: uc})
	defer mux.Close()
	se := webrtc.SettingEngine{}
	se.SetICEUDPMux(mux)
	se.SetNAT1To1IPs([]string{addr.IP.String()}, webrtc.ICECandidateTypeHost)
	se.SetIncludeLoopbackCandidate(true)
	api := webrtc.NewAPI(webrtc.WithSettingEngine(se))
	g := &gateway{api: api, target: dst, origin: *origin, slots: make(chan struct{}, 8), upgrader: websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == *origin }}}
	m := http.NewServeMux()
	m.HandleFunc("/websocket", g.handle)
	srv := &http.Server{Addr: *listen, Handler: m, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 8192}
	ln, err := net.Listen("tcp4", *listen)
	if err != nil {
		return err
	}
	defer ln.Close()
	fmt.Printf("Experimental bridge signaling=%s ICE=%s game=%s origin=%s\n", *listen, net.JoinHostPort(addr.IP.String(), strconv.Itoa(*icePort)), *target, *origin)
	return srv.Serve(ln)
}
func main() {
	if err := run(); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}
