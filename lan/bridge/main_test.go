package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

func onlyLoopback(name string) bool {
	iface, err := net.InterfaceByName(name)
	return err == nil && iface.Flags&net.FlagLoopback != 0
}

func TestWebRTCGatewayTwoClients(t *testing.T) {
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	var mu sync.Mutex
	peers := map[string]bool{}
	go func() {
		b := make([]byte, 8192)
		for {
			n, a, e := udp.ReadFromUDP(b)
			if e != nil {
				return
			}
			mu.Lock()
			peers[a.String()] = true
			mu.Unlock()
			_, _ = udp.WriteToUDP(b[:n], a)
		}
	}()
	iceSocket, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	mux := ice.NewUDPMuxDefault(ice.UDPMuxParams{UDPConn: iceSocket})
	defer mux.Close()
	se := webrtc.SettingEngine{}
	se.SetICEUDPMux(mux)
	se.SetIncludeLoopbackCandidate(true)
	se.SetInterfaceFilter(onlyLoopback)
	se.SetNAT1To1IPs([]string{"127.0.0.1"}, webrtc.ICECandidateTypeHost)
	g := &gateway{api: webrtc.NewAPI(webrtc.WithSettingEngine(se)), target: udp.LocalAddr().(*net.UDPAddr), origin: "http://localhost", slots: make(chan struct{}, 8), upgrader: websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == "http://localhost" }}}
	srv := httptest.NewServer(http.HandlerFunc(g.handle))
	defer srv.Close()
	endpoint := "ws" + strings.TrimPrefix(srv.URL, "http")
	header := http.Header{"Origin": []string{"http://wrong"}}
	if c, resp, e := websocket.DefaultDialer.Dial(endpoint, header); e == nil {
		c.Close()
		t.Fatal("unexpectedly accepted wrong origin")
	} else if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("wrong origin response: %v %v", resp, e)
	}
	var wg sync.WaitGroup
	failures := make(chan error, 2)
	for i := 1; i <= 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if e := runTestPeer(endpoint, fmt.Sprintf("client-%d", i)); e != nil {
				failures <- e
			}
		}(i)
	}
	wg.Wait()
	close(failures)
	for e := range failures {
		t.Error(e)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(peers) != 2 {
		t.Fatalf("expected 2 distinct UDP peers, got %d", len(peers))
	}
}

func runTestPeer(endpoint, payload string) error {
	ws, _, err := websocket.DefaultDialer.Dial(endpoint, http.Header{"Origin": []string{"http://localhost"}})
	if err != nil {
		return err
	}
	defer ws.Close()
	writer := &signalWriter{ws: ws}
	se := webrtc.SettingEngine{}
	se.SetIncludeLoopbackCandidate(true)
	se.SetInterfaceFilter(onlyLoopback)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	pc, err := webrtc.NewAPI(webrtc.WithSettingEngine(se)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return err
	}
	defer pc.Close()
	replies := make(chan string, 1)
	errs := make(chan error, 4)
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil {
			if e := writer.send("candidate", c.ToJSON()); e != nil {
				select {
				case errs <- e:
				default:
				}
			}
		}
	})
	pc.OnDataChannel(func(d *webrtc.DataChannel) {
		switch d.Label() {
		case "write":
			d.OnMessage(func(m webrtc.DataChannelMessage) {
				select {
				case replies <- string(m.Data):
				default:
				}
			})
		case "read":
			d.OnOpen(func() {
				if e := d.Send([]byte(payload)); e != nil {
					select {
					case errs <- e:
					default:
					}
				}
			})
		}
	})
	go func() {
		for {
			var m signal
			if e := ws.ReadJSON(&m); e != nil {
				return
			}
			switch m.Event {
			case "offer":
				var offer webrtc.SessionDescription
				if e := json.Unmarshal(m.Data, &offer); e != nil {
					errs <- e
					return
				}
				if e := pc.SetRemoteDescription(offer); e != nil {
					errs <- e
					return
				}
				answer, e := pc.CreateAnswer(nil)
				if e != nil {
					errs <- e
					return
				}
				if e = pc.SetLocalDescription(answer); e != nil {
					errs <- e
					return
				}
				if e = writer.send("answer", answer); e != nil {
					errs <- e
					return
				}
			case "candidate":
				var c webrtc.ICECandidateInit
				if e := json.Unmarshal(m.Data, &c); e != nil {
					errs <- e
					return
				}
				if e := pc.AddICECandidate(c); e != nil {
					errs <- e
					return
				}
			}
		}
	}()
	select {
	case got := <-replies:
		if got != payload {
			return fmt.Errorf("got %q, expected %q", got, payload)
		}
		return nil
	case e := <-errs:
		return e
	case <-time.After(20 * time.Second):
		return fmt.Errorf("timed out: %s", payload)
	}
}
