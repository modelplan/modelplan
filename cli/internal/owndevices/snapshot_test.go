package owndevices

import (
	"strings"
	"testing"
)

const fixture = `{"Version":1,"Device":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","Revision":1,"Seen":30,"From":10,"Through":10,"Records":[{"Subscription":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","Tool":"codex","Request":"","At":10,"Tokens":42}]}`

func sample(t *testing.T) Snapshot {
	t.Helper()
	s, err := Decode([]byte(fixture))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestStrict(t *testing.T) {
	s := sample(t)
	for _, pair := range [][2]string{
		{`"Version":1`, `"Version":2`}, {`"Seen":30`, `"Seen":30,"Seen":30`},
		{`"From":10`, `"From":0`}, {"Tool", "tool"}, {"codex", "private-host"},
		{"42", "-1"}, {"42", `42,"Title":"secret"`}, {"42", "null"},
		{"Revision\":1", "Revision\":0"}, {s.Device, "../outside"},
	} {
		if _, err := Decode([]byte(strings.Replace(fixture, pair[0], pair[1], 1))); err == nil {
			t.Error(pair)
		}
	}
	for _, b := range [][]byte{make([]byte, MaxBytes+1), []byte(fixture + "{}"), []byte(fixture[:100])} {
		if _, err := Decode(b); err == nil {
			t.Error("accepted malformed input")
		}
	}
	s.Records[0].Request = "secret"
	if b, err := Encode(s); err == nil || b != nil {
		t.Fatal("private value escaped")
	}
	s.Records = make([]Record, MaxRecords+1)
	if _, err := Encode(s); err == nil {
		t.Fatal("too many records")
	}
}
