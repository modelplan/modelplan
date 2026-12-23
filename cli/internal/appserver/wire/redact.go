// SPDX-License-Identifier: MIT
package wire

import "log/slog"

// Logging/formatting is deliberately separate from the one intentional JSON
// wire encoding. Do not include any field from this credential-bearing value.
func (CredentialResult) String() string       { return "CredentialResult{redacted}" }
func (CredentialResult) GoString() string     { return "CredentialResult{redacted}" }
func (CredentialResult) LogValue() slog.Value { return slog.StringValue("CredentialResult{redacted}") }

func (ReaderKeyHandoff) String() string       { return "ReaderKeyHandoff{redacted}" }
func (ReaderKeyHandoff) GoString() string     { return "ReaderKeyHandoff{redacted}" }
func (ReaderKeyHandoff) LogValue() slog.Value { return slog.StringValue("ReaderKeyHandoff{redacted}") }

func (ReaderKeyParams) String() string       { return "ReaderKeyParams{redacted}" }
func (ReaderKeyParams) GoString() string     { return "ReaderKeyParams{redacted}" }
func (ReaderKeyParams) LogValue() slog.Value { return slog.StringValue("ReaderKeyParams{redacted}") }
