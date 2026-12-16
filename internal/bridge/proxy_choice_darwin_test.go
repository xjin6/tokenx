package bridge

import "testing"

func TestMacProxyDecisionIsPerDestination(t *testing.T) {
	const fixture = "ExceptionsList : <array> {\n  0 : *.sample.invalid\n}\nHTTPSEnable : 1\nHTTPSProxy : proxy.invalid\nHTTPSPort : 8080"
	direct, err := macStaticProxy("api.sample.invalid:443", fixture)
	if err != nil || !direct.Direct || direct.URL != nil {
		t.Fatal("explicit exceptions must not use a cached proxy")
	}
	named, err := macStaticProxy("api.other.invalid:443", fixture)
	if err != nil || named.Direct || named.URL == nil || named.URL.Host != "proxy.invalid:8080" {
		t.Fatal("static proxy was lost")
	}
	unknown, err := macStaticProxy("api.other.invalid:443", "")
	if err != nil || unknown.Direct || unknown.URL != nil {
		t.Fatal("unspecified settings were not distinguished")
	}
}
