package main

import (
	"testing"
	"time"
)

func TestInviteText(t *testing.T) {
	exp := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	const code = "7KQ2M-XW9PD-0F3RT-HB8NC"
	const until = "valid until 2026-12-31T12:00:00Z, single use\n"
	if got, want := inviteText("", code, exp), code+"\n"+until; got != want {
		t.Errorf("without a public URL: %q, want %q", got, want)
	}
	if got, want := inviteText("https://lite.example.com", code, exp), code+"\nhttps://lite.example.com/join/"+code+"\n"+until; got != want {
		t.Errorf("with a public URL: %q, want %q", got, want)
	}
}
