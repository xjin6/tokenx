package proxyroute

import (
	"context"
	"errors"
	"net"
	"net/url"
	"syscall"
	"testing"
	"time"
)

func TestRefusedLocalProxyOnlyRetriesTheTLSRoute(t *testing.T) {
	const local = "127.0.0.1:7897"
	refusal := func(code syscall.Errno) error {
		return &net.OpError{Op: "dial", Net: "tcp", Addr: &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 7897}, Err: code}
	}
	for _, tc := range []struct {
		name, host               string
		cause                    error
		user, credentials, retry bool
	}{
		{"Windows closed local port", local, refusal(10061), true, false, true},
		{"connection refused", local, refusal(syscall.ECONNREFUSED), true, false, true},
		{"PAC or computer policy", local, refusal(10061), false, false, false},
		{"network proxy", "proxy.invalid:7897", refusal(10061), true, false, false},
		{"authentication", local, refusal(10061), true, true, false},
		{"unrelated endpoint", "127.0.0.1:8888", refusal(10061), true, false, false},
		{"TLS or CONNECT failure", local, errors.New("proxy CONNECT returned 403"), true, false, false},
		{"timeout", local, context.DeadlineExceeded, true, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u := &url.URL{Scheme: "http", Host: tc.host}
			if tc.credentials {
				u.User = url.User("fixture")
			}
			cc := Choice{URL: u, UserProxy: tc.user}
			var attempts int
			conn, err := cc.Dial(t.Context(), func(p *url.URL) (net.Conn, error) {
				attempts++
				if attempts == 1 && p == u {
					return nil, tc.cause
				}
				if !tc.retry || attempts != 2 || p != nil {
					t.Fatal("unexpected alternate route")
				}
				server, client := net.Pipe()
				server.Close()
				return client, nil
			})
			if tc.retry {
				if err != nil || conn == nil || attempts != 2 {
					t.Fatal("failed to recover", attempts, err)
				}
				conn.Close()
			} else if attempts != 1 || !errors.Is(err, tc.cause) {
				t.Fatal("unexpected retry", attempts, err)
			}
		})
	}
}

func TestRealClosedLocalPortRecoveryAndCancellation(t *testing.T) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := Choice{URL: &url.URL{Scheme: "http", Host: l.Addr().String()}, UserProxy: true}
	l.Close()
	for _, cancelled := range []bool{true, false} {
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		retried := false
		_, err := p.Dial(ctx, func(u *url.URL) (net.Conn, error) {
			if u == nil {
				retried = true
				return nil, errors.New("fixture direct unavailable")
			}
			_, err := (&net.Dialer{}).DialContext(ctx, "tcp", u.Host)
			if cancelled {
				cancel()
			}
			return nil, err
		})
		cancel()
		if err == nil || cancelled == retried || cancelled != errors.Is(err, context.Canceled) {
			t.Fatal(cancelled, retried, err)
		}
	}
}
