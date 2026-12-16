package license

import (
	"context"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/xjin6/tokenx/internal/proxyroute"
)

func TestLicenseTLSRouteHonorsExplicitProxyAndDirect(t *testing.T) {
	var directAttempts, proxyAttempts atomic.Int32
	target := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("a device proof reached an untrusted endpoint")
	}))
	target.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateNew {
			directAttempts.Add(1)
		}
	}
	target.StartTLS()
	defer target.Close()
	address := target.Listener.Addr().String()
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		proxyAttempts.Add(1)
		if req.Method != http.MethodConnect || req.Host != address || req.ContentLength > 0 || req.Header.Get("Authorization") != "" {
			t.Error("device proof or incorrect target reached the proxy")
		}
		w.WriteHeader(http.StatusForbidden)
	}))
	defer proxy.Close()
	proxyURL, _ := url.Parse(proxy.URL)
	t.Setenv("HTTPS_PROXY", proxy.URL)
	for _, tc := range []struct {
		name                  string
		proxy                 *url.URL
		wantDirect, wantProxy int32
	}{
		{"PAC proxy", proxyURL, 0, 1},
		{"PAC direct", nil, 1, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			directAttempts.Store(0)
			proxyAttempts.Store(0)
			var resolutions atomic.Int32
			client := newServiceHTTPClient(func(_ context.Context, dest string) (proxyroute.Choice, error) {
				resolutions.Add(1)
				if dest != address {
					t.Error("policy evaluated for wrong host or port")
				}
				return proxyroute.Choice{URL: tc.proxy, Direct: tc.proxy == nil}, nil
			})
			_, err := client.Post(target.URL+"/v1/activate", "application/json", strings.NewReader("synthetic-device-proof"))
			if err == nil || resolutions.Load() != 1 || directAttempts.Load() != tc.wantDirect || proxyAttempts.Load() != tc.wantProxy {
				t.Fatalf("wrong route or HTTP replay, lookups=%d direct=%d proxy=%d err=%v", resolutions.Load(), directAttempts.Load(), proxyAttempts.Load(), err)
			}
			var certErr x509.UnknownAuthorityError
			if tc.proxy == nil && !errors.As(err, &certErr) {
				t.Fatal("direct route did not verify the server certificate", err)
			}
		})
	}
}

func TestLicenseProxyDiscoveryCannotReplayOrOverrideInjectedHTTPClient(t *testing.T) {
	var calls atomic.Int32
	resolve := func(ctx context.Context, address string) (proxyroute.Choice, error) {
		calls.Add(1)
		return proxyroute.Choice{}, context.Canceled
	}
	c, err := New(Options{Home: t.TempDir(), ServiceURL: "https://127.0.0.1:1", ResolveProxy: resolve})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := c.request(t.Context(), "/v1/challenge", nil); err == nil || calls.Load() != 1 {
		t.Fatalf("failed discovery did not stop activation, calls=%d err=%v", calls.Load(), err)
	}
	transport := &http.Client{}
	c, err = New(Options{Home: t.TempDir(), HTTPClient: transport, ResolveProxy: resolve})
	if err != nil || c.http != transport {
		t.Fatal("injected client was replaced", err)
	}
}
