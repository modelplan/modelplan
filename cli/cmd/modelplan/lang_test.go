// SPDX-License-Identifier: MIT
package main

import "testing"

func TestDefaultLangFromEnvironment(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		mac  []string
		want string
	}{
		{"LANG zh_CN", map[string]string{"LANG": "zh_CN.UTF-8"}, nil, "zh"},
		{"LANG zh_TW", map[string]string{"LANG": "zh_TW.UTF-8"}, nil, "zh"},
		{"LANG en_US", map[string]string{"LANG": "en_US.UTF-8"}, nil, "en"},
		{"LANG ja", map[string]string{"LANG": "ja_JP.UTF-8"}, nil, "en"},
		{"LC_ALL beats LANG", map[string]string{"LC_ALL": "en_US.UTF-8", "LANG": "zh_CN.UTF-8"}, nil, "en"},
		{"LC_MESSAGES beats LANG", map[string]string{"LC_MESSAGES": "zh_CN.UTF-8", "LANG": "en_US.UTF-8"}, nil, "zh"},
		{"C falls to mac list", map[string]string{"LANG": "C"}, []string{"ja-JP", "zh-Hant-TW"}, "zh"},
		{"mac first zh/en wins", nil, []string{"fr-FR", "en-US", "zh-Hans-CN"}, "en"},
		{"mac Traditional is Chinese", nil, []string{"zh-Hant-HK"}, "zh"},
		{"nothing set", nil, nil, "en"},
		{"other only", nil, []string{"ja-JP"}, "en"},
	}
	for _, c := range cases {
		got := langFromTags(systemLangTags(func(k string) string { return c.env[k] }, func() []string { return c.mac }))
		if got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
}

func TestLangFlagPrecedence(t *testing.T) {
	t.Setenv("LC_ALL", "")
	t.Setenv("LC_MESSAGES", "")
	t.Setenv("LANG", "zh_CN.UTF-8")
	t.Setenv("MODELPLAN_LANG", "")
	var c common
	if err := flags("x", &c).Parse(nil); err != nil || c.lang != "zh" {
		t.Fatalf("env default: %q %v", c.lang, err)
	}
	t.Setenv("MODELPLAN_LANG", "en")
	c = common{}
	if err := flags("x", &c).Parse(nil); err != nil || c.lang != "en" {
		t.Fatalf("MODELPLAN_LANG: %q %v", c.lang, err)
	}
	c = common{}
	if err := flags("x", &c).Parse([]string{"--lang", "zh"}); err != nil || c.lang != "zh" {
		t.Fatalf("--lang: %q %v", c.lang, err)
	}
}
