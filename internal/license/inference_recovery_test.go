package license

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

type renewalTransport func(*http.Request) (*http.Response, error)

func (f renewalTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCanceledLicenseWorkDoesNotPoisonNextRequest(t *testing.T) {
	for _, stage := range []string{"renew", "preflight", "credit"} {
		t.Run(stage, func(t *testing.T) {
			f := fixture(t)
			f.mode = "credits"
			c := f.client(t, &memoryDevice{}, t.TempDir())
			activate(t, c)
			regular := c.http.Transport
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			c.http.Transport = renewalTransport(func(r *http.Request) (*http.Response, error) {
				cancel()
				return nil, r.Context().Err()
			})
			var err error
			switch stage {
			case "renew":
				err = c.Renew(ctx, false)
			case "preflight":
				err = c.BeforeInference(ctx, "gpt-6-astra", "codex")
			case "credit":
				err = c.RecordUsage(ctx, UsageRecord{Model: "gpt-6-astra", CompletedAt: c.ServerNow(), InputTokens: Count(5), OutputTokens: Count(5)})
			}
			if Code(err) != "operation_cancelled" {
				t.Fatalf("unexpected cancellation: %v", err)
			}
			c.http.Transport = regular
			s := c.Snapshot()
			if s["authError"] == "operation_cancelled" || obj(s["aiCreditDiagnostics"])["lastError"] == "operation_cancelled" || !c.nextRetry.IsZero() {
				t.Fatal("a single canceled operation was cached as an account-wide failure")
			}
			if stage == "credit" {
				if c.Authorized() || num(obj(s["aiCreditDiagnostics"])["pendingRequests"]) != 1 {
					t.Fatal("lost pending batch")
				}
				f.now = f.now.Add(6 * time.Second)
				if err = c.FlushCredits(t.Context(), false); err != nil || len(f.batches) != 1 {
					t.Fatal("a canceled send did not retry promptly", err)
				}
			}
			if err = c.Renew(t.Context(), false); err != nil {
				t.Fatal("healthy renewal rejected", err)
			}
			if err = c.BeforeInference(t.Context(), "gpt-6-astra", "codex"); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestVerificationDeadlineAndCanceledWaiter(t *testing.T) {
	f := fixture(t)
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	rc := c.http.Transport
	var hits atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	c.http.Transport = renewalTransport(func(r *http.Request) (*http.Response, error) {
		if hits.Add(1) == 1 {
			close(started)
			<-release
		}
		return rc.RoundTrip(r)
	})
	done := make(chan error, 1)
	go func() { done <- c.BeforeInference(t.Context(), "gpt-6-astra", "codex") }()
	<-started
	wait, stop := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer stop()
	waiting := make(chan error, 1)
	go func() { _, err := c.Token(wait, "codex", false); waiting <- err }()
	select {
	case err := <-waiting:
		if Code(err) != "verification_timeout" {
			t.Error("queue deadline misreported", err)
		}
	case <-time.After(time.Second):
		t.Error("canceled waiter stuck behind unrelated preflight")
	}
	close(release)
	if err := <-done; err != nil || hits.Load() != 1 {
		t.Fatal(err, hits.Load())
	}
	c.http.Transport = renewalTransport(func(r *http.Request) (*http.Response, error) {
		<-r.Context().Done()
		return nil, r.Context().Err()
	})
	bounded, cancel := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer cancel()
	if err := c.Renew(bounded, false); Code(err) != "verification_timeout" || !errors.Is(bounded.Err(), context.DeadlineExceeded) {
		t.Fatal("deadline classified as user cancellation", err)
	}
}

func TestInferenceRefreshesOverdueRunningTimeLeaseOnly(t *testing.T) {
	f := fixture(t)
	f.mode = "time"
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	if err := c.UpdateActive(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	id := c.run.ID
	f.now = f.now.Add(61 * time.Second)
	if c.Authorized() {
		t.Fatal("expired lease accepted")
	}
	before := len(f.requests)
	if _, err := c.Token(t.Context(), "codex", false); err != nil {
		t.Fatal(err)
	}
	if !c.Authorized() || c.run.ID != id || f.sequence[id] != 2 || len(f.requests) != before+1 || f.requests[before] != "/v1/usage" {
		t.Fatal("time lease was renewed through the wrong API", f.requests[before:])
	}
	if err := c.StopUsage(t.Context()); err != nil {
		t.Fatal(err)
	}
	before = len(f.requests)
	if _, err := c.Token(t.Context(), "codex", false); err == nil || c.Authorized() || len(f.requests) != before {
		t.Fatal("paused timer was restarted or account unnecessarily renewed")
	}
}

func TestUnchangedCreditQueueDoesNotRewriteOnInference(t *testing.T) {
	f := fixture(t)
	f.mode = "credits"
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	if e := c.RecordUsage(t.Context(), UsageRecord{Model: "gpt-6-astra", CompletedAt: c.ServerNow(), InputTokens: Count(5), OutputTokens: Count(5)}); e != nil {
		t.Fatal(e)
	}
	file := filepath.Join(c.QueueDirectory(), queueKey(c.Capture())+".json")
	before, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if err = c.BeforeInference(t.Context(), "gpt-6-astra", "codex"); err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(file)
	if err != nil || !os.SameFile(before, after) {
		t.Fatal("an empty, unchanged queue was fsynced and replaced")
	}
}

func TestExpiredTimerCannotResumeWithoutSignedHeartbeat(t *testing.T) {
	f := fixture(t)
	f.mode = "time"
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	if err := c.UpdateActive(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	runID := c.run.ID
	f.mu.Lock()
	f.now = f.now.Add(61 * time.Second)
	f.mu.Unlock()
	regular := c.http.Transport
	c.http.Transport = renewalTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/v1/usage" {
			t.Fatal("unexpected renewal endpoint", r.URL.Path)
		}
		return nil, errors.New("simulated heartbeat failure")
	})
	if _, err := c.Token(t.Context(), "codex", false); err == nil || c.Authorized() {
		t.Fatal("failed heartbeat extended the lease")
	}
	c.http.Transport = regular
	if _, err := c.Token(t.Context(), "codex", false); err == nil || c.Authorized() {
		t.Fatal("backoff bypassed")
	}
	f.mu.Lock()
	f.now = f.now.Add(6 * time.Second)
	f.mu.Unlock()
	if _, err := c.Token(t.Context(), "codex", false); err != nil || c.run.ID != runID || f.sequence[runID] != 2 {
		t.Fatal("retry did not resume the original running timer", err)
	}
}

func TestActiveAccountSwitchToTimeRefreshesBeforeDispatch(t *testing.T) {
	f := fixture(t)
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	if err := c.UpdateActive(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	f.mode = "time"
	f.settings++
	f.mu.Unlock()
	if err := c.BeforeInference(t.Context(), "gpt-6-astra", "codex"); err != nil {
		t.Fatal(err)
	}
	if !c.Authorized() || c.run.Sequence != 2 || c.nextUsage.After(c.usageDeadline.Add(-20*time.Second)) {
		t.Fatal("old reporting interval was retained after the time limit became active")
	}
}

func TestDirtyEmptyQueueIsRetriedAfterDiskFailure(t *testing.T) {
	f := fixture(t)
	f.mode = "credits"
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	id := c.Capture()
	q := c.queueLocked(id)
	if err := os.MkdirAll(filepath.Dir(c.QueueDirectory()), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(c.QueueDirectory(), []byte("invalid queue directory"), 0600); err != nil {
		t.Fatal(err)
	}
	if c.persistLocked(q) == nil || c.Authorized() {
		t.Fatal("missing queue durability was ignored")
	}
	if err := os.Remove(c.QueueDirectory()); err != nil {
		t.Fatal(err)
	}
	if err := c.FlushCredits(t.Context(), true); err != nil || !c.Authorized() {
		t.Fatal("empty queue write not retried", err)
	}
	if _, err := os.Stat(filepath.Join(c.QueueDirectory(), queueKey(id)+".json")); err != nil {
		t.Fatal(err)
	}
}
