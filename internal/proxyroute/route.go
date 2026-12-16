// Package proxyroute makes the TLS route choice before sending application data.
package proxyroute

import (
	"context"
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"
	"syscall"
)

// An empty choice means the system did not specify a route. DIRECT, PAC and
// machine proxy choices take precedence over any cached or discovered route.
type Choice struct {
	URL       *url.URL
	Direct    bool
	UserProxy bool
}

func (c Choice) staleLocalDial(err error) bool {
	if !c.UserProxy || c.Direct || c.URL == nil || c.URL.User != nil || c.URL.Port() == "" {
		return false
	}
	host := c.URL.Hostname()
	if !strings.EqualFold(host, "localhost") && !net.ParseIP(host).IsLoopback() {
		return false
	}
	var op *net.OpError
	if !errors.As(err, &op) || op.Op != "dial" || !strings.HasPrefix(op.Net, "tcp") {
		return false
	}
	endpoint, ok := op.Addr.(*net.TCPAddr)
	if !ok || !endpoint.IP.IsLoopback() || strconv.Itoa(endpoint.Port) != c.URL.Port() {
		return false
	}
	// Winsock WSAECONNREFUSED is 10061, distinct from POSIX ECONNREFUSED.
	return errors.Is(op, syscall.ECONNREFUSED) || errors.Is(op, syscall.Errno(10061))
}

// Dial tries direct TLS once if a user's local proxy exited. Never replay a
// POST or fall back on CONNECT denial, TLS failure, timeout or cancellation.
func (c Choice) Dial(ctx context.Context, dial func(*url.URL) (net.Conn, error)) (net.Conn, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	conn, err := dial(c.URL)
	if err == nil || !c.staleLocalDial(err) {
		return conn, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	conn, err = dial(nil)
	if err != nil {
		return nil, &localProxyError{err}
	}
	return conn, nil
}

type localProxyError struct{ cause error }

func (e *localProxyError) Error() string {
	return "The configured local proxy refused the connection and direct TLS failed. Restart the proxy or check your system proxy settings."
}
func (e *localProxyError) Unwrap() error { return e.cause }
