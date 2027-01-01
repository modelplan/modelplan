// SPDX-License-Identifier: MIT
package appserver

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

const readerKeyFake = "fake-appserver-key-0005"

type ReaderKeyResult = wire.ReaderKeyResult

func callReaderKey(t *testing.T, h map[string]Handler, method, body string) (ReaderKeyResult, string, error) {
	t.Helper()
	reply, err := h[method].Handle(context.Background(), json.RawMessage(body), Stamp{})
	if err != nil {
		return ReaderKeyResult{}, "", err
	}
	out, _ := json.Marshal(reply.Data)
	return reply.Data.(ReaderKeyResult), string(out), nil
}

func TestReaderKeySetRemoveAndNeverEchoTheKey(t *testing.T) {
	dir := t.TempDir()
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	r, out, err := callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"china","key":"`+readerKeyFake+`"}`)
	if err != nil || r.Outcome != wire.ReaderKeySaved || !r.Present || r.Region != wire.ReaderKeyRegionChina || r.Provider != "zai" {
		t.Fatalf("set = %+v %v", r, err)
	}
	if strings.Contains(out, readerKeyFake) {
		t.Fatal("the result carries the key")
	}
	if fi, err := os.Stat(quota.ManualKeyPath(dir)); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v %v", fi, err)
	}
	r, _, _ = callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"global","key":"bad key"}`)
	if r.Outcome != wire.ReaderKeyNotAccepted || !r.Present {
		t.Fatalf("a rejected key must leave the stored one alone: %+v", r)
	}
	r, _, _ = callReaderKey(t, h, "readerkey/remove", `{"provider":"zai","region":"none","key":""}`)
	if r.Outcome != wire.ReaderKeyRemoved || r.Present {
		t.Fatalf("remove = %+v", r)
	}
	if _, err := os.Stat(quota.ManualKeyPath(dir)); !os.IsNotExist(err) {
		t.Fatal("file must be gone")
	}
}

func TestReaderKeyRejectsUnknownProviderAndFields(t *testing.T) {
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: t.TempDir()})
	for _, body := range []string{`{"provider":"cursor","region":"none","key":"x"}`, `{"provider":"zai","region":"none","key":"","url":"https://relay.example.test"}`, `null`} {
		_, _, err := callReaderKey(t, h, "readerkey/set", body)
		var pe ProtocolError
		if !errors.As(err, &pe) || pe.Code != wire.CodeInvalidParams {
			t.Fatalf("%s: err = %v", body, err)
		}
	}
}

func TestReaderKeyReadOnlyAndOffline(t *testing.T) {
	dir := t.TempDir()
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir, ReadOnly: true, Offline: true})
	if r, _, _ := callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"global","key":"`+readerKeyFake+`"}`); r.Present {
		t.Fatal("read-only must not write")
	}
	if r, _, _ := callReaderKey(t, h, "readerkey/test", `{"provider":"zai","region":"global","key":"`+readerKeyFake+`"}`); r.Outcome != wire.ReaderKeyUnreachable {
		t.Fatalf("offline test = %+v", r)
	}
}

func TestReaderKeyParamsRedactEverywhere(t *testing.T) {
	var p wire.ReaderKeyParams
	if err := json.Unmarshal([]byte(`{"provider":"zai","region":"global","key":"`+readerKeyFake+`"}`), &p); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	slog.New(slog.NewTextHandler(&buf, nil)).Info("call", "params", p)
	for _, s := range []string{fmt.Sprint(p), fmt.Sprintf("%+v", p), fmt.Sprintf("%#v", p), buf.String()} {
		if strings.Contains(s, readerKeyFake) {
			t.Fatalf("leak: %s", s)
		}
	}
}

func TestReaderKeyStatusReportsPresenceWithoutAKey(t *testing.T) {
	dir := t.TempDir()
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	r, _, err := callReaderKey(t, h, "readerkey/status", `{"provider":"zai","region":"none","key":""}`)
	if err != nil || r.Present || r.Region != wire.ReaderKeyRegionNone {
		t.Fatalf("empty status = %+v %v", r, err)
	}
	callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"china","key":"`+readerKeyFake+`"}`)
	r, out, _ := callReaderKey(t, h, "readerkey/status", `{"provider":"zai","region":"none","key":""}`)
	if !r.Present || r.Region != wire.ReaderKeyRegionChina || strings.Contains(out, readerKeyFake) {
		t.Fatalf("status = %+v", r)
	}
}

// Owner decision 2026-11-14 / macrevd-795-1: set and status answer for the key saved now. With a detected
// key's reference from the latest reading, saving a different key reports otherKeyFound in the set reply
// itself; saving the detected key or removing reports false. No key is in any result.
func TestReaderKeySetReportsAnotherDetectedKeyForTheKeyJustSaved(t *testing.T) {
	t.Setenv("MODELPLAN_IDENTITY", "")
	dir := t.TempDir()
	const detected = "fake-detected-key-0006"
	// The identity map as a reading leaves it: an installation key and the detected key's keyed hash -> ref.
	if err := os.MkdirAll(dir+"/observed", 0o700); err != nil {
		t.Fatal(err)
	}
	installKey := bytes.Repeat([]byte{7}, 32)
	mac := hmac.New(sha256.New, installKey)
	mac.Write([]byte("api-key:zai\x00" + detected))
	const ref = "0123456789abcdef"
	ids := fmt.Sprintf(`{"schemaVersion":1,"key":"%s","refs":{"%s":{"ref":"%s","basis":"api-key:zai","lastAt":"2026-11-14T00:00:00Z"}}}`,
		hex.EncodeToString(installKey), hex.EncodeToString(mac.Sum(nil)), ref)
	if err := os.WriteFile(dir+"/observed/subscriptions.json", []byte(ids), 0o600); err != nil {
		t.Fatal(err)
	}
	snap := `{"schemaVersion":1,"providers":[{"provider":"zai","status":"ok","detectedKeyRef":"` + ref + `","observedAt":"2026-11-14T00:00:00Z"}]}`
	if err := os.WriteFile(dir+"/observed/native.json", []byte(snap), 0o600); err != nil {
		t.Fatal(err)
	}
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	r, out, _ := callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"china","key":"`+readerKeyFake+`"}`)
	if !r.OtherKeyFound || strings.Contains(out, readerKeyFake) {
		t.Fatalf("set A while B is detected = %s", out)
	}
	if r, _, _ := callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"china","key":"`+detected+`"}`); r.OtherKeyFound {
		t.Fatal("the detected key itself: no line")
	}
	callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"china","key":"`+readerKeyFake+`"}`)
	if r, _, _ := callReaderKey(t, h, "readerkey/remove", `{"provider":"zai","region":"none","key":""}`); r.OtherKeyFound {
		t.Fatal("removed: no line")
	}
	if r, _, _ := callReaderKey(t, h, "readerkey/status", `{"provider":"opencodego","region":"none","key":""}`); r.OtherKeyFound {
		t.Fatal("another provider is not flagged")
	}
}

func TestReaderKeySetAndRemoveRefuseAnUnsafeKeyFile(t *testing.T) {
	dir := t.TempDir()
	if err := quota.SetManualKey(dir, "opencodego", "fake-other-provider-key-1", ""); err != nil {
		t.Fatal(err)
	}
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	path := quota.ManualKeyPath(dir)
	for _, mode := range []string{"loose", "garbage"} {
		if mode == "loose" {
			if err := os.Chmod(path, 0o644); err != nil {
				t.Fatal(err)
			}
		} else {
			if err := os.Chmod(path, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("not json"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		before, _ := os.ReadFile(path)
		set, setJSON, err := callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"global","key":"`+readerKeyFake+`"}`)
		if err != nil || set.Outcome != wire.ReaderKeyFileUnsafe {
			t.Fatalf("%s set = %v %v", mode, set.Outcome, err)
		}
		rem, _, err := callReaderKey(t, h, "readerkey/remove", `{"provider":"opencodego","region":"none","key":""}`)
		if err != nil || rem.Outcome != wire.ReaderKeyFileUnsafe {
			t.Fatalf("%s remove = %v %v", mode, rem.Outcome, err)
		}
		after, _ := os.ReadFile(path)
		if !bytes.Equal(before, after) {
			t.Fatalf("%s: the unsafe file was rewritten", mode)
		}
		if strings.Contains(setJSON, readerKeyFake) {
			t.Fatal("key echoed")
		}
	}
}

// Each mode refuses on its own (the app-server passes them independently): no write, no delete, no outbound request.
func TestReaderKeyEachModeRefusesWithoutAnyEffect(t *testing.T) {
	for _, cfg := range []ReaderKeyConfig{{ReadOnly: true}, {Offline: true}} {
		dir := t.TempDir()
		requests := 0
		cfg.Dir = dir
		cfg.Client = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) { requests++; return nil, errors.New("no network") })}
		h := ReaderKeyHandlers(cfg)
		if r, _, _ := callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"global","key":"`+readerKeyFake+`"}`); r.Outcome != wire.ReaderKeyFailed || r.Present {
			t.Fatalf("%+v set = %+v", cfg, r)
		}
		if _, err := os.Stat(quota.ManualKeyPath(dir)); err == nil {
			t.Fatalf("%+v: set wrote the file", cfg)
		}
		if err := quota.SetManualKey(dir, "zai", readerKeyFake, "global"); err != nil {
			t.Fatal(err)
		}
		if r, _, _ := callReaderKey(t, h, "readerkey/remove", `{"provider":"zai","region":"none","key":""}`); r.Outcome != wire.ReaderKeyFailed || !r.Present {
			t.Fatalf("%+v remove = %+v", cfg, r)
		}
		if r, _, _ := callReaderKey(t, h, "readerkey/test", `{"provider":"zai","region":"global","key":"`+readerKeyFake+`"}`); r.Outcome != wire.ReaderKeyUnreachable {
			t.Fatalf("%+v test = %+v", cfg, r)
		}
		if r, _, _ := callReaderKey(t, h, "readerkey/test", `{"provider":"zai","region":"none","key":""}`); r.Outcome != wire.ReaderKeyUnreachable {
			t.Fatalf("%+v stored test = %+v", cfg, r)
		}
		if requests != 0 {
			t.Fatalf("%+v: %d outbound requests", cfg, requests)
		}
	}
}

// Two providers saved at the same time both survive (the whole read-modify-replace is one transaction).
func TestReaderKeyConcurrentSavesKeepEveryProvider(t *testing.T) {
	for i := 0; i < 30; i++ {
		dir := t.TempDir()
		h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
		var wg sync.WaitGroup
		for _, body := range []string{`{"provider":"zai","region":"global","key":"` + readerKeyFake + `"}`, `{"provider":"opencodego","region":"none","key":"` + readerKeyFake + `2"}`} {
			wg.Add(1)
			go func(body string) {
				defer wg.Done()
				method := "readerkey/set"
				h[method].Handle(context.Background(), json.RawMessage(body), Stamp{})
			}(body)
		}
		wg.Wait()
		if !quota.ManualKeyPresent(dir, "zai") || !quota.ManualKeyPresent(dir, "opencodego") {
			t.Fatalf("iteration %d: a concurrent save was lost (zai=%v opencodego=%v)", i, quota.ManualKeyPresent(dir, "zai"), quota.ManualKeyPresent(dir, "opencodego"))
		}
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// #2986: status says that the provider refused the key saved now, and stops saying it once the key is replaced or removed.
func TestReaderKeyStatusNamesARefusedSavedKey(t *testing.T) {
	dir := t.TempDir()
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	status := func() (bool, string) {
		r, out, _ := callReaderKey(t, h, "readerkey/status", `{"provider":"zai","region":"none","key":""}`)
		return r.Refused, out
	}
	callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"global","key":"`+readerKeyFake+`"}`)
	if refused, out := status(); refused || strings.Contains(out, "refused") {
		t.Fatalf("an unread key is not refused: %s", out)
	}
	if err := os.MkdirAll(dir+"/observed", 0o700); err != nil {
		t.Fatal(err)
	}
	verdict := `{"schemaVersion":1,"routes":{"zai.manual_key":{"revision":"generation:1","code":"http_401","at":"2026-12-24T00:00:00Z"}}}`
	if err := os.WriteFile(dir+"/observed/zai-refused-keys.json", []byte(verdict), 0o600); err != nil {
		t.Fatal(err)
	}
	// The provider answered for this key, so it is a key that was sent and no unusable entry (#4291).
	if refused, out := status(); !refused || strings.Contains(out, readerKeyFake) || strings.Contains(out, "unusable") {
		t.Fatalf("the refused key is not named: %s", out)
	}
	if r, out, _ := callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"global","key":"`+readerKeyFake+`-2"}`); r.Refused {
		t.Fatalf("a replaced key is not refused: %s", out)
	}
	if r, out, _ := callReaderKey(t, h, "readerkey/remove", `{"provider":"zai","region":"none","key":""}`); r.Refused || r.Present {
		t.Fatalf("a removed key is not refused: %s", out)
	}
}

// #3135: DeepSeek takes a pasted key like GLM, has no region, and its Keychain item is asked under its own scope.
func TestReaderKeyDeepSeekSetStatusRemoveAndScope(t *testing.T) {
	dir := t.TempDir()
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	r, out, err := callReaderKey(t, h, "readerkey/set", `{"provider":"deepseek","region":"none","key":"`+readerKeyFake+`"}`)
	if err != nil || r.Outcome != wire.ReaderKeySaved || !r.Present || r.Refused || r.Region != wire.ReaderKeyRegionNone || r.Provider != "deepseek" {
		t.Fatalf("set = %+v %v", r, err)
	}
	if strings.Contains(out, readerKeyFake) {
		t.Fatal("the result carries the key")
	}
	r, out, _ = callReaderKey(t, h, "readerkey/remove", `{"provider":"deepseek","region":"none","key":""}`)
	if r.Outcome != wire.ReaderKeyRemoved || r.Present || strings.Contains(out, readerKeyFake) {
		t.Fatalf("remove = %+v", r)
	}
	if !ownKeyNeed(CredentialNeed{Provider: "deepseek", Scope: consent.ScopeDeepSeekAccountUsageAPIKey}) ||
		ownKeyNeed(CredentialNeed{Provider: "deepseek", Scope: consent.ScopeZaiAccountUsageAPIKey}) {
		t.Fatal("the DeepSeek Keychain item is not bound to its own scope")
	}
}
