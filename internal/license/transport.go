package license

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/xjin6/tokenx/internal/proxyroute"
)

// Both activation and inference resolve the same per-destination proxy policy.
type ProxyResolver func(context.Context, string) (proxyroute.Choice, error)

// Select and authenticate a TLS route before net/http writes a single byte of
// the device proof. A failed HTTP exchange is never replayed onto another route.
func newServiceHTTPClient(resolve ProxyResolver) *http.Client {
	return &http.Client{Timeout: 40 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true, ForceAttemptHTTP2: false,
			DialTLSContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				direct := func() (net.Conn, error) {
					directCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
					defer cancel()
					return (&tls.Dialer{NetDialer: &net.Dialer{Timeout: 8 * time.Second}, Config: &tls.Config{MinVersion: tls.VersionTLS12}}).DialContext(directCtx, network, address)
				}
				if resolve != nil {
					choice, err := resolve(ctx, address)
					if err != nil {
						return nil, err
					}
					if choice.URL != nil || choice.Direct {
						return choice.Dial(ctx, func(proxy *url.URL) (net.Conn, error) {
							if proxy == nil {
								return direct()
							}
							proxyCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
							defer cancel()
							if proxy.Scheme == "http" && proxy.Port() == "" {
								// Match WinHTTP and the bridge's HTTP CONNECT default.
								configured := *proxy
								configured.Host = net.JoinHostPort(proxy.Hostname(), "80")
								proxy = &configured
							}
							return dialProxyTLS(proxyCtx, address, proxy)
						})
					}
				}
				conn, directErr := direct()
				if directErr == nil {
					return conn, directErr
				}
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				for _, proxy := range serviceProxyURLs(ctx) {
					proxyCtx, stop := context.WithTimeout(ctx, 8*time.Second)
					conn, err := dialProxyTLS(proxyCtx, address, proxy)
					stop()
					if err == nil {
						return conn, nil
					}
					if ctx.Err() != nil {
						return nil, ctx.Err()
					}
				}
				return nil, directErr
			}}}
}
func serviceProxyURLs(ctx context.Context) []*url.URL {
	values := []string{os.Getenv("HTTPS_PROXY"), os.Getenv("https_proxy"), os.Getenv("ALL_PROXY"), os.Getenv("all_proxy"), os.Getenv("HTTP_PROXY"), os.Getenv("http_proxy")}
	probeCtx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	if runtime.GOOS == "darwin" {
		b, err := exec.CommandContext(probeCtx, "/usr/sbin/scutil", "--proxy").Output()
		if err == nil {
			fields := map[string]string{}
			for _, line := range strings.Split(string(b), "\n") {
				p := strings.SplitN(strings.TrimSpace(line), " : ", 2)
				if len(p) == 2 {
					fields[p[0]] = p[1]
				}
			}
			for _, kind := range []string{"HTTPS", "HTTP", "SOCKS"} {
				if fields[kind+"Enable"] == "1" && fields[kind+"Proxy"] != "" && fields[kind+"Port"] != "" {
					scheme := "http"
					if kind == "SOCKS" {
						scheme = "socks5"
					}
					values = append(values, scheme+"://"+net.JoinHostPort(fields[kind+"Proxy"], fields[kind+"Port"]))
				}
			}
		}
	}
	result := []*url.URL{}
	seen := map[string]bool{}
	for _, raw := range values {
		if raw == "" {
			continue
		}
		if !strings.Contains(raw, "://") {
			raw = "http://" + raw
		}
		u, e := url.Parse(raw)
		if e != nil || u.Hostname() == "" || u.RawQuery != "" || u.Fragment != "" || u.Scheme != "http" && u.Scheme != "https" && u.Scheme != "socks5" && u.Scheme != "socks5h" || seen[u.String()] {
			continue
		}
		seen[u.String()] = true
		result = append(result, u)
		if len(result) == 2 {
			break
		}
	}
	return result
}
func dialProxyTLS(ctx context.Context, target string, proxy *url.URL) (net.Conn, error) {
	port := proxy.Port()
	if port == "" {
		port = "8080"
		if proxy.Scheme == "https" {
			port = "443"
		}
		if strings.HasPrefix(proxy.Scheme, "socks") {
			port = "1080"
		}
	}
	address := net.JoinHostPort(proxy.Hostname(), port)
	raw, err := (&net.Dialer{Timeout: 8 * time.Second}).DialContext(ctx, "tcp", address)
	if err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = raw.Close()
		}
	}()
	if deadline, exists := ctx.Deadline(); exists {
		_ = raw.SetDeadline(deadline)
	}
	if proxy.Scheme == "https" {
		secured := tls.Client(raw, &tls.Config{ServerName: proxy.Hostname(), MinVersion: tls.VersionTLS12})
		if err = secured.HandshakeContext(ctx); err != nil {
			return nil, err
		}
		raw = secured
	}
	if strings.HasPrefix(proxy.Scheme, "socks") {
		if err = socksConnect(raw, target, proxy.User); err != nil {
			return nil, err
		}
	} else {
		request := &http.Request{Method: "CONNECT", URL: &url.URL{Opaque: target}, Host: target, Header: make(http.Header)}
		if proxy.User != nil {
			password, _ := proxy.User.Password()
			request.Header.Set("Proxy-Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(proxy.User.Username()+":"+password)))
		}
		if err = request.Write(raw); err != nil {
			return nil, err
		}
		response, err := http.ReadResponse(bufio.NewReader(raw), request)
		if err != nil {
			return nil, err
		}
		if response.StatusCode != 200 {
			_ = response.Body.Close()
			return nil, errors.New("proxy_connect_failed")
		}
	}
	host, _, err := net.SplitHostPort(target)
	if err != nil {
		return nil, err
	}
	secured := tls.Client(raw, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	if err = secured.HandshakeContext(ctx); err != nil {
		return nil, err
	}
	_ = secured.SetDeadline(time.Time{})
	ok = true
	return secured, nil
}
func socksConnect(conn net.Conn, target string, user *url.Userinfo) error {
	methods := []byte{5, 1, 0}
	if user != nil {
		methods = []byte{5, 2, 0, 2}
	}
	if _, err := conn.Write(methods); err != nil {
		return err
	}
	reply := make([]byte, 2)
	if _, err := io.ReadFull(conn, reply); err != nil {
		return err
	}
	if reply[0] != 5 {
		return errors.New("proxy_protocol")
	}
	if reply[1] == 2 {
		if user == nil {
			return errors.New("proxy_auth_required")
		}
		password, _ := user.Password()
		username := user.Username()
		if len(username) > 255 || len(password) > 255 {
			return errors.New("proxy_auth_invalid")
		}
		auth := append([]byte{1, byte(len(username))}, []byte(username)...)
		auth = append(auth, byte(len(password)))
		auth = append(auth, []byte(password)...)
		if _, err := conn.Write(auth); err != nil {
			return err
		}
		if _, err := io.ReadFull(conn, reply); err != nil {
			return err
		}
		if reply[1] != 0 {
			return errors.New("proxy_auth_failed")
		}
	} else if reply[1] != 0 {
		return errors.New("proxy_auth_unsupported")
	}
	host, portText, err := net.SplitHostPort(target)
	if err != nil {
		return err
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 || len(host) > 255 {
		return errors.New("proxy_target_invalid")
	}
	packet := append([]byte{5, 1, 0, 3, byte(len(host))}, []byte(host)...)
	packet = append(packet, byte(port>>8), byte(port))
	if _, err = conn.Write(packet); err != nil {
		return err
	}
	head := make([]byte, 4)
	if _, err = io.ReadFull(conn, head); err != nil {
		return err
	}
	if head[0] != 5 || head[1] != 0 {
		return fmt.Errorf("proxy_connect_failed_%d", head[1])
	}
	length := 0
	switch head[3] {
	case 1:
		length = 4
	case 4:
		length = 16
	case 3:
		var one [1]byte
		if _, err = io.ReadFull(conn, one[:]); err != nil {
			return err
		}
		length = int(one[0])
	default:
		return errors.New("proxy_protocol")
	}
	tail := make([]byte, length+2)
	_, err = io.ReadFull(conn, tail)
	if err != nil {
		return err
	}
	_ = binary.BigEndian.Uint16(tail[len(tail)-2:])
	return nil
}
