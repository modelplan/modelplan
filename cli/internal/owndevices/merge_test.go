package owndevices

import (
	"reflect"
	"testing"
)

func TestMerge(t *testing.T) {
	a, b := sample(t), sample(t)
	b.Device = NewAlias()
	id := NewAlias()
	a.Records[0].Request = id
	b.Records[0].Request = id
	b.Records[0].At = 0
	b.From, b.Through = 0, 0
	approx := sample(t).Records[0]
	a.Records = append(a.Records, approx, approx)
	got, err := Merge(a, b, b, a)
	if err != nil || got.Total != (Counts{Identified: 42, Approximate: 84, UnknownTime: 42}) || got.Shared.Identified != 42 || got.Exclusive[a.Device].Approximate != 84 {
		t.Fatal(got, err)
	}
	reverse, err := Merge(b, a)
	if err != nil || !reflect.DeepEqual(got, reverse) {
		t.Fatal("order or replay changed result")
	}
	b.Records[0].Tokens++
	conflict, err := Merge(a, b)
	amounts := conflict.Conflicts[Identity{approx.Subscription, approx.Tool, id}]
	if err != nil || conflict.Total.Identified != 0 || !reflect.DeepEqual(amounts, map[string][]int64{a.Device: {42}, b.Device: {43}}) {
		t.Fatal(conflict, err)
	}
	b.Records[0].Subscription = NewAlias()
	separate, err := Merge(b, a)
	if err != nil || separate.Total.Identified != 85 || separate.Shared.Identified != 0 {
		t.Fatal(separate, err)
	}
}

func TestLatestRevisionWins(t *testing.T) {
	old, next := sample(t), sample(t)
	next.Seen--
	next.Records = []Record{}
	next.From, next.Through = 0, 0
	if _, err := Merge(old, next); err == nil {
		t.Fatal("ambiguous revision")
	}
	next.Revision++
	got, err := Merge(next, old)
	if err != nil || got.Seen[next.Device] != next.Seen || got.Total != (Counts{}) {
		t.Fatal(got, err)
	}
}
