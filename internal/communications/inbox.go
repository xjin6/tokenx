package communications

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"sync"
	"time"
)

type Identity struct {
	LicenseID, Session string
	Generation         uint64
}

func sameIdentity(a, b Identity) bool {
	return a.LicenseID == b.LicenseID && a.Generation == b.Generation
}

type InboxOptions struct {
	Identity func() Identity
	Sign     func(context.Context, string) (string, error)
	Request  func(context.Context, string, any) (map[string]any, error)
	Clock    func() int64
}
type Inbox struct {
	opts           InboxOptions
	mu, operations sync.Mutex
	identity       Identity
	messages       map[int64]map[string]any
	unread         int64
	before         *int64
	loading        bool
	failure        string
	next           int64
}

func NewInbox(opts InboxOptions) *Inbox {
	if opts.Clock == nil {
		opts.Clock = func() int64 { return time.Now().Unix() }
	}
	return &Inbox{opts: opts, messages: map[int64]map[string]any{}}
}
func uuid() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 15) | 64
	b[8] = (b[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func number(v any) (int64, bool) {
	f, ok := v.(float64)
	if !ok {
		switch n := v.(type) {
		case int64:
			return n, n >= 0
		case int:
			return int64(n), n >= 0
		case json.Number:
			i, e := n.Int64()
			return i, e == nil && i >= 0
		}
	}
	return int64(f), ok && f >= 0 && f <= 9007199254740991 && f == math.Trunc(f)
}
func optional(s string) any {
	if s == "" {
		return nil
	}
	return s
}
func (i *Inbox) syncLocked() {
	id := i.opts.Identity()
	if !sameIdentity(id, i.identity) {
		i.identity = id
		i.messages = map[int64]map[string]any{}
		i.unread = 0
		i.before = nil
		i.failure = ""
		i.loading = false
		i.next = 0
	}
	i.identity = id
}
func (i *Inbox) statusLocked(full bool) map[string]any {
	i.syncLocked()
	v := map[string]any{"licenseId": optional(i.identity.LicenseID), "unreadCount": i.unread, "loading": i.loading, "error": optional(i.failure)}
	if full {
		rows := []map[string]any{}
		for _, r := range i.messages {
			c := map[string]any{}
			for k, v := range r {
				c[k] = v
			}
			rows = append(rows, c)
		}
		sort.Slice(rows, func(a, b int) bool { x, _ := number(rows[a]["id"]); y, _ := number(rows[b]["id"]); return x > y })
		v["messages"] = rows
		v["nextBefore"] = i.before
	}
	return v
}
func (i *Inbox) Status() map[string]any {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.statusLocked(false)
}
func (i *Inbox) Snapshot() map[string]any {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.statusLocked(true)
}
func (i *Inbox) request(ctx context.Context, id Identity, action string, fields map[string]any) (map[string]any, error) {
	if id.LicenseID == "" || id.Session == "" {
		return nil, errors.New("not_activated")
	}
	b := map[string]any{"domain": "tokenx-client-inbox-v1", "session": id.Session, "action": action, "sentAt": i.opts.Clock(), "requestId": uuid()}
	for k, v := range fields {
		b[k] = v
	}
	raw, _ := json.Marshal(b)
	sig, err := i.opts.Sign(ctx, string(raw))
	if err != nil {
		return nil, err
	}
	if !sameIdentity(i.opts.Identity(), id) {
		return nil, errors.New("operation_cancelled")
	}
	r, err := i.opts.Request(ctx, "/v1/inbox", map[string]any{"message": string(raw), "signature": sig})
	if !sameIdentity(i.opts.Identity(), id) {
		return nil, errors.New("operation_cancelled")
	}
	if err != nil {
		return nil, err
	}
	_, u := number(r["unreadCount"])
	_, s := number(r["serverTime"])
	if r["licenseId"] != id.LicenseID || !u || !s {
		return nil, errors.New("invalid_service_response")
	}
	return r, nil
}

var ticketPattern = regexp.MustCompile(`^TXS-[a-f0-9-]{36}$`)

func (i *Inbox) Refresh(ctx context.Context, before *int64) (map[string]any, error) {
	i.operations.Lock()
	defer i.operations.Unlock()
	if before != nil && *before <= 0 {
		return nil, errors.New("invalid_request")
	}
	i.mu.Lock()
	i.syncLocked()
	id := i.identity
	if id.LicenseID == "" {
		r := i.statusLocked(true)
		i.mu.Unlock()
		return r, nil
	}
	i.loading = true
	i.mu.Unlock()
	r, err := i.request(ctx, id, "list", map[string]any{"before": before})
	rows := []any{}
	var next *int64
	if err == nil {
		var ok bool
		rows, ok = r["messages"].([]any)
		if !ok || len(rows) > 50 {
			err = errors.New("invalid_service_response")
		}
		if r["nextBefore"] != nil {
			n, ok := number(r["nextBefore"])
			if !ok || n == 0 {
				err = errors.New("invalid_service_response")
			} else {
				next = &n
			}
		}
		seen := map[int64]bool{}
		for _, v := range rows {
			row, ok := v.(map[string]any)
			if !ok {
				err = errors.New("invalid_service_response")
				break
			}
			n, valid := number(row["id"])
			title, tok := row["title"].(string)
			body, bok := row["body"].(string)
			ticket, _ := row["ticketId"].(string)
			_, created := number(row["createdAt"])
			_, read := number(row["readAt"])
			if !valid || n == 0 || seen[n] || !tok || len([]rune(title)) > 160 || !bok || len([]rune(body)) > 4000 || !ticketPattern.MatchString(ticket) || !created || (row["readAt"] != nil && !read) || (before != nil && n >= *before) {
				err = errors.New("invalid_service_response")
				break
			}
			seen[n] = true
		}
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	i.syncLocked()
	if !sameIdentity(i.identity, id) {
		return i.statusLocked(true), errors.New("operation_cancelled")
	}
	i.loading = false
	i.next = i.opts.Clock() + 60
	if err != nil {
		i.failure = safeInboxError(err)
		if i.failure == "retry_later" {
			i.next += 60
		}
		if terminalInbox(i.failure) {
			i.messages = map[int64]map[string]any{}
			i.unread = 0
			i.before = nil
		}
		return i.statusLocked(true), err
	}
	for _, v := range rows {
		row := v.(map[string]any)
		n, _ := number(row["id"])
		old, _ := number(i.messages[n]["readAt"])
		read, _ := number(row["readAt"])
		if old > read {
			row["readAt"] = old
		}
		i.messages[n] = row
	}
	if len(i.messages) > 250 {
		ids := []int64{}
		for id := range i.messages {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(a, b int) bool { return ids[a] > ids[b] })
		for _, id := range ids[250:] {
			delete(i.messages, id)
		}
	}
	i.unread, _ = number(r["unreadCount"])
	i.before = next
	i.failure = ""
	return i.statusLocked(true), nil
}
func (i *Inbox) Read(ctx context.Context, ids []int64) (map[string]any, error) {
	i.operations.Lock()
	defer i.operations.Unlock()
	if len(ids) == 0 || len(ids) > 50 {
		return nil, errors.New("invalid_request")
	}
	for _, id := range ids {
		if id <= 0 {
			return nil, errors.New("invalid_request")
		}
	}
	unique := make([]int64, 0, len(ids))
	seen := map[int64]bool{}
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			unique = append(unique, id)
		}
	}
	ids = unique
	i.mu.Lock()
	i.syncLocked()
	id := i.identity
	i.mu.Unlock()
	r, err := i.request(ctx, id, "read", map[string]any{"ids": ids})
	i.mu.Lock()
	defer i.mu.Unlock()
	i.syncLocked()
	if !sameIdentity(id, i.identity) {
		return i.statusLocked(true), errors.New("operation_cancelled")
	}
	if err != nil {
		i.failure = safeInboxError(err)
		return nil, err
	}
	for _, id := range ids {
		if row := i.messages[id]; row != nil {
			row["readAt"] = r["serverTime"]
		}
	}
	i.unread, _ = number(r["unreadCount"])
	i.failure = ""
	return i.statusLocked(true), nil
}
func (i *Inbox) Tick(ctx context.Context) {
	i.mu.Lock()
	i.syncLocked()
	due := i.identity.LicenseID != "" && !i.loading && i.opts.Clock() >= i.next
	i.mu.Unlock()
	if due {
		_, _ = i.Refresh(ctx, nil)
	}
}
func terminalInbox(code string) bool {
	switch code {
	case "invalid_session", "invalid_code", "authorization_changed", "device_mismatch", "invalid_device_proof":
		return true
	}
	return false
}
func safeInboxError(err error) string {
	c := err.Error()
	switch c {
	case "not_activated", "invalid_session", "invalid_code", "authorization_changed", "device_mismatch", "invalid_device_proof", "retry_later", "invalid_service_response", "invalid_request":
		return c
	}
	return "inbox_unavailable"
}
