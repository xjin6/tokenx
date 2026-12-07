//go:build windows

package desktop

import (
	"context"
	"errors"
	"testing"

	"github.com/xjin6/tokenx/internal/license"
)

// Native UI tests own an empty in-memory device store; no installed device
// helper, account, system credential or remote service is touched.
type uiTestDevice struct{}

func (uiTestDevice) Identity(context.Context, bool) (map[string]any, error) {
	return nil, errors.New("UI fixture cannot activate")
}
func (uiTestDevice) Sign(context.Context, string) (string, error) {
	return "", errors.New("UI fixture cannot sign")
}
func (uiTestDevice) ReadSession(context.Context) (*license.Session, error) { return nil, nil }
func (uiTestDevice) WriteSession(context.Context, *license.Session) error {
	return errors.New("UI fixture cannot save an activation")
}
func (uiTestDevice) DeleteSession(context.Context) error { return nil }
func uiTestLicense(t testing.TB, home string) *license.Client {
	t.Helper()
	client, err := license.New(license.Options{Home: home, Device: uiTestDevice{}})
	if err != nil {
		t.Fatal(err)
	}
	return client
}
