// SPDX-License-Identifier: MIT
package testenv

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// Keep this positive vocabulary independent of the production normalizer: an
// accidental identity implementation of ReaderErrorCode must not weaken tests.
func ReaderReasonCode(value string) bool {
	switch value {
	case "policy_pending", "file_missing", "file_unreadable", "file_linked", "parse_error", "schema_changed", "http_401", "saved_key_refused", "saved_key_waits", "key_save_unconfirmed", "key_removal_unfinished", "http_403", "http_429", "http_5xx", "network", "timeout", "runtime_missing", "unsupported_login", "not_signed_in", "not_found", "rpc_error", "closed", "no_key", "region_refused", "codex_custom_provider", "team_unsupported", "no_plan", "no_limits", "unsupported_client", "option_rejected", "login_expired", "consent_required", "keychain_unset", "keychain_denied", "keychain_canceled", "keychain_confirmation_needed", "keychain_unavailable", "keychain_temporarily_unavailable", "other":
		return true
	default:
		return false
	}
}
func reasonCode(value any) error {
	if value == nil || value == "" {
		return nil
	}
	code, ok := value.(string)
	if !ok || !ReaderReasonCode(code) {
		return errors.New("reader reason is not a fixed code")
	}
	return nil
}

// FetchReason is the actual retained marker, including its version/state framing.
// No separately supplied reason or copy of the payload participates in checking it.
type FetchReason string

var fetchVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)

func CheckFetchReason(value string) error {
	version, state, ok := strings.Cut(strings.TrimSpace(value), " ")
	if value == "" {
		return nil
	}
	if !ok || !fetchVersion.MatchString(version) {
		return errors.New("invalid fetch result framing")
	}
	if state == "started" || state == "ok" {
		return nil
	}
	code, ok := strings.CutPrefix(state, "failed: ")
	if !ok || !ReaderReasonCode(code) {
		return errors.New("fetch failure is not a fixed code")
	}
	return nil
}

// CheckReaderReasons inspects the artifact itself, including actual JSON field
// values and error.Error(). A wrapped error is validated in full, not unwrapped
// to a safe cause. Non-reason metadata (counts, labels, timestamps) is untouched.
func CheckReaderReasons(value any) error {
	switch v := value.(type) {
	case nil:
		return nil
	case error:
		if !ReaderReasonCode(v.Error()) {
			return errors.New("returned error is not a fixed code")
		}
		return nil
	case FetchReason:
		return CheckFetchReason(string(v))
	case string:
		return reasonCode(v)
	case []byte:
		var data any
		decoder := json.NewDecoder(strings.NewReader(string(v)))
		decoder.UseNumber()
		if err := decoder.Decode(&data); err != nil {
			return errors.New("reader artifact is not JSON")
		}
		if err := decoder.Decode(new(any)); err != io.EOF {
			return errors.New("reader artifact has trailing data")
		}
		return checkReasonJSON(data, true)
	default:
		if err := checkNestedErrors(reflect.ValueOf(value)); err != nil {
			return err
		}
		b, err := json.Marshal(value)
		if err != nil {
			return err
		}
		return CheckReaderReasons(b)
	}
}
func checkReasonJSON(value any, failure bool) error {
	switch v := value.(type) {
	case string:
		if failure {
			return reasonCode(v)
		}
	case map[string]any:
		if _, route := v["route"]; route {
			if _, presence := v["presence"]; presence {
				return checkRouteReasonFact(v)
			}
		}
		for key, item := range v {
			field := strings.ToLower(key)
			switch field {
			case "reason", "errorcode", "lasterror":
				if err := reasonCode(item); err != nil {
					return err
				}
			case "error":
				if _, ok := item.(map[string]any); !ok {
					if err := reasonCode(item); err != nil {
						return err
					}
				}
			case "message", "msg":
				if failure {
					if err := reasonCode(item); err != nil {
						return err
					}
				}
			case "code":
				if failure {
					code, ok := item.(string)
					if !ok || !retainedFailureCode(code) {
						return errors.New("retained failure is not a fixed code")
					}
				}
			case "fetchresult", "fetch":
				text, ok := item.(string)
				if !ok {
					return errors.New("fetch result is not a string")
				}
				if err := CheckFetchReason(text); err != nil {
					return err
				}
			}
			if err := checkReasonJSON(item, field == "lastfailure" || field == "error" || field == "failure"); err != nil {
				return err
			}
		}
	case []any:
		for _, item := range v {
			if err := checkReasonJSON(item, failure); err != nil {
				return err
			}
		}
	}
	return nil
}

// Route diagnostics have a distinct, independently reviewed admission vocabulary.
// Validate the whole fixed-shape fact, rather than widening the reader-error or log allowlist.
func checkRouteReasonFact(fact map[string]any) error {
	if len(fact) != 6 {
		return errors.New("invalid route diagnostic fields")
	}
	route, scope := fact["route"], fact["scope"]
	switch {
	case route == "pasted-key" && scope == "zai.account_usage.api_key":
	case route == "saved-login" && scope == "zai.account_usage.saved_login":
	case route == "api-key" && scope == "opencodego.account_usage.api_key":
	case route == "stored-key" && scope == "opencodego.account_usage.opencode_store":
	case route == "history" && (scope == "zai.local_history" || scope == "opencodego.local_history"):
	default:
		return errors.New("invalid route diagnostic identity")
	}
	switch fact["consent"] {
	case "unset", "granted", "denied", "outdated":
	default:
		return errors.New("invalid route consent")
	}
	switch fact["presence"] {
	case "present", "absent", "unknown":
	default:
		return errors.New("invalid route presence")
	}
	if _, ok := fact["admitted"].(bool); !ok {
		return errors.New("invalid route admission")
	}
	switch fact["reason"] {
	case "ready", "not_detected", "not_selected", "last_login_expired", "consent_required", "consent_denied", "consent_outdated", "keychain_required", "native_off", "privacy_off", "privacy_passive", "history_off", "cleanup_pending", "file_unreadable", "no_key", "not_admitted", "not_verified":
		return nil
	default:
		return errors.New("route admission reason is not a fixed code")
	}
}

func checkNestedErrors(v reflect.Value) error {
	if !v.IsValid() {
		return nil
	}
	if v.CanInterface() {
		if err, ok := v.Interface().(error); ok {
			return CheckReaderReasons(err)
		}
	}
	switch v.Kind() {
	case reflect.Interface, reflect.Pointer:
		if !v.IsNil() {
			return checkNestedErrors(v.Elem())
		}
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			if v.Field(i).CanInterface() {
				if err := checkNestedErrors(v.Field(i)); err != nil {
					return err
				}
			}
		}
	case reflect.Map:
		for _, key := range v.MapKeys() {
			if err := checkNestedErrors(v.MapIndex(key)); err != nil {
				return err
			}
		}
	case reflect.Slice, reflect.Array:
		for i := 0; i < v.Len(); i++ {
			if err := checkNestedErrors(v.Index(i)); err != nil {
				return err
			}
		}
	}
	return nil
}

// CheckReasonLog accepts code-only records. It never searches for a particular
// secret: helper prose and %w wrappers fail even with no canary present.
func CheckReasonLog(output string) error {
	for _, line := range strings.Split(strings.TrimSuffix(output, "\n"), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if line != "" && !ReaderReasonCode(line) {
			return errors.New("reader log record is not a fixed code")
		}
	}
	return nil
}

// CaptureReasonLogs captures the exercised process's descriptors, including
// package-level loggers bound before this function is called. Use its returned
// check in a defer; process-wide capture tests must not run in parallel.
func CaptureReasonLogs(t *testing.T) func() error {
	t.Helper()
	finishCapture := captureProcessOutput(t)
	flags, prefix := log.Flags(), log.Prefix()
	log.SetFlags(0)
	log.SetPrefix("")
	var finished bool
	var result error
	finish := func() error {
		if finished {
			return result
		}
		finished = true
		log.SetFlags(flags)
		log.SetPrefix(prefix)
		output, err := finishCapture()
		if err != nil {
			result = err
		} else {
			result = CheckReasonLog(output)
		}
		return result
	}
	t.Cleanup(func() { _ = finish() })
	return finish
}

// CheckCLIReasonLog checks the fixed CLI error context, then validates the
// entire remaining error as one code. Arbitrary prefixes/wrappers cannot pass.
func CheckCLIReasonLog(output string) error {
	for _, line := range strings.Split(strings.TrimSuffix(output, "\n"), "\n") {
		if line == "" {
			continue
		}
		code, ok := strings.CutPrefix(line, "codex account: ")
		if !ok || !ReaderReasonCode(code) {
			return fmt.Errorf("CLI reader log is not a fixed code")
		}
	}
	return nil
}

// readerAttemptCode has an additional closed state vocabulary for retained
// profile failures. These are semantic state codes, never notices or prose.
func retainedFailureCode(code string) bool {
	if ReaderReasonCode(code) {
		return true
	}
	switch code {
	case "keychain_unset", "keychain_denied", "keychain_canceled", "keychain_not_found", "keychain_unavailable", "keychain_temporarily_unavailable", "keychain_confirmation_needed", "reader_busy",
		"expired", "expired_login", "login_expired", "busy", "consent_required", "denied", "off", "privacy_blocked":
		return true
	default:
		return false
	}
}
