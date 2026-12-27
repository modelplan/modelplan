// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// ZCode sign-in journey: an invented 3.19+ store, sealed with an invented key that only the app's
// credential channel delivers, and invented answers. Selection, unsealing, consent, pacing, storage
// and parsing are the production reader's.

// zcodeJourneyKeychainValue is what ZCode would keep in the Keychain. The Go and the native journey
// tests answer the credential request with the same text; a wrong one opens nothing.
const zcodeJourneyKeychainValue = "bW9kZWxwbGFuLWpvdXJuZXktc3ludGhldGljLWtleTE"

type zcodeJourneyReply struct {
	account         string
	status          int
	session, weekly int // used percent
}

// zcodeJourneyReplies: what the vendor says at each step. The names are the registry's `answer`.
var zcodeJourneyReplies = map[string]zcodeJourneyReply{
	"":              {account: "journey-a", status: http.StatusOK, session: 37, weekly: 12},
	"unreachable":   {account: "journey-a", status: http.StatusServiceUnavailable},
	"sign-in-ended": {account: "journey-a", status: http.StatusUnauthorized},
	"recovered":     {account: "journey-a", status: http.StatusOK, session: 29, weekly: 13},
	"other-sign-in": {account: "journey-b", status: http.StatusOK, session: 72, weekly: 55},
}

func init() {
	if os.Getenv("MODELPLAN_TEST_READER_JOURNEY") != "zcode-signin" {
		return
	}
	answer := testenv.JourneyAnswer()
	reply, ok := zcodeJourneyReplies[answer]
	if !ok {
		panic("unknown ZCode journey answer")
	}
	writeZCodeJourneyLogin(reply.account)
	nativeClient = &http.Client{Transport: journeyZCodeTransport{reply, "Bearer " + zcodeJourneyToken(reply.account)}, Timeout: nativeTimeout}
}

func writeZCodeJourneyLogin(account string) {
	dir := ZCodeLoginDir(testenv.JourneyHome())
	if err := os.MkdirAll(dir, 0700); err != nil {
		panic("create ZCode fixture folder")
	}
	marker := filepath.Join(dir, "journey-account")
	if now, err := os.ReadFile(marker); err == nil && string(now) == account {
		return // the same sign-in: ZCode has not rewritten its files
	}
	key := zcodeKeychainKey([]byte(zcodeJourneyKeychainValue))
	store := map[string]string{
		"oauth:zai:user_info": sealZCodeJourney(fmt.Sprintf(`{"user_id":%q}`, account), key),
		"account-provider:coding-plan:account:zai-individual-coding-plan:account:" + account + ":api-key": sealZCodeJourney(zcodeJourneyToken(account), key),
	}
	credentials, err := json.Marshal(store)
	if err != nil {
		panic("encode ZCode fixture store")
	}
	for name, body := range map[string]string{
		"setting.json": fmt.Sprintf(`{"providerFamilyDomain":%[1]q,"providerFamilyConnectionSelections":{%[1]q:{"kind":"individual-coding-plan"}}}`, toolid.Zai),
		// The plaintext mirror is a wrong key: a read that used it is refused by the transport.
		"config.json":       `{"provider":{"builtin:zai-coding-plan":{"enabled":true,"options":{"apiKey":"synthetic-journey-mirror"}}}}`,
		"credential-source": "os\n",
		"credentials.json":  string(credentials),
		"journey-account":   account,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			panic("write ZCode fixture sign-in")
		}
	}
}

func zcodeJourneyToken(account string) string { return "synthetic-" + account }

// sealZCodeJourney writes ZCode 3.19's envelope. The nonce comes from the text, so the store is the
// same on every run; the key protects nothing.
func sealZCodeJourney(plain string, key []byte) string {
	block, err := aes.NewCipher(key)
	if err != nil {
		panic("ZCode fixture key")
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		panic("ZCode fixture cipher")
	}
	iv := []byte(zcodeKeyFingerprint([]byte(plain)))[:gcm.NonceSize()]
	sealed := gcm.Seal(nil, iv, []byte(plain), nil)
	cut := len(sealed) - gcm.Overhead()
	enc := base64.RawURLEncoding.EncodeToString
	return zcodeV2OSPrefix + zcodeKeyFingerprint(key) + ":" + enc(iv) + "." + enc(sealed[cut:]) + "." + enc(sealed[:cut])
}

type journeyZCodeTransport struct {
	reply         zcodeJourneyReply
	authorization string
}

func (journeyZCodeTransport) ReaderSingleAttempt() {}

func (t journeyZCodeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	testenv.RecordJourneyRequest()
	if r.Method != http.MethodGet || r.URL.Scheme != "https" || r.URL.Host != "api.z.ai" || r.URL.Path != "/api/monitor/usage/quota/limit" ||
		r.Header.Get("Authorization") != t.authorization {
		return nil, errors.New("unexpected fixture request")
	}
	body := `{}`
	if t.reply.status == http.StatusOK {
		now := time.Now()
		body = fmt.Sprintf(`{"code":200,"success":true,"data":{"limits":[`+
			`{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":%d,"nextResetTime":%d},`+
			`{"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":%d,"nextResetTime":%d}]}}`,
			t.reply.session, now.Add(4*time.Hour).UnixMilli(), t.reply.weekly, now.Add(96*time.Hour).UnixMilli())
	}
	return &http.Response{StatusCode: t.reply.status, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}
