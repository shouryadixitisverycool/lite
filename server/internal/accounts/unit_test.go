package accounts

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestHashVerify(t *testing.T) {
	h := newHasher()
	ctx := context.Background()
	enc, err := h.hash(ctx, "correct horse")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(enc, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("unexpected encoding %q", enc)
	}
	if ok, err := h.verify(ctx, "correct horse", enc); err != nil || !ok {
		t.Fatalf("right password: ok=%v err=%v", ok, err)
	}
	if ok, err := h.verify(ctx, "correct horsE", enc); err != nil || ok {
		t.Fatalf("wrong password: ok=%v err=%v", ok, err)
	}
	enc2, _ := h.hash(ctx, "correct horse")
	if enc == enc2 {
		t.Fatal("two hashes of the same password are equal; salt missing")
	}
}

func TestParseHashRejectsJunk(t *testing.T) {
	for _, s := range []string{
		"",
		"plaintext",
		"$argon2i$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
		"$argon2id$v=16$m=19456,t=2,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
		"$argon2id$v=19$m=99999999,t=2,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5", // would allocate ~95 GiB
		"$argon2id$v=19$m=19456,t=0,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
		"$argon2id$v=19$m=19456,t=2,p=0$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
		"$argon2id$v=19$m=19456,t=2,p=1$!!$a2V5a2V5a2V5a2V5a2V5",
		"$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$a2V5", // key too short
	} {
		if _, err := parseHash(s); !errors.Is(err, errBadHash) {
			t.Errorf("parseHash(%q) = %v, want errBadHash", s, err)
		}
	}
}

func TestHasherRespectsContext(t *testing.T) {
	h := newHasher()
	for range hashConcurrency {
		h.sem <- struct{}{} // fill every slot
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := h.hash(ctx, "password"); !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v, want context.Canceled", err)
	}
}

func TestToken(t *testing.T) {
	a, b := newToken(), newToken()
	if a == b {
		t.Fatal("tokens repeat")
	}
	if !wellFormedToken(a) {
		t.Fatalf("own token %q rejected", a)
	}
	for _, s := range []string{"", "short", a + "x", a[:42] + "=", a[:42] + "/", strings.Repeat("a", 1000)} {
		if wellFormedToken(s) {
			t.Errorf("wellFormedToken(%q) = true", s)
		}
	}
}

func TestInviteCode(t *testing.T) {
	c := newInviteCode()
	if len(c) != 23 || strings.Count(c, "-") != 3 {
		t.Fatalf("code %q, want 4 groups of 5", c)
	}
	n := normalizeInviteCode(c)
	if len(n) != inviteLen || strings.Contains(n, "-") {
		t.Fatalf("normalized %q", n)
	}
	// Lowercase, spaces instead of dashes and look-alike letters all map to
	// the same code.
	messy := strings.NewReplacer("-", " ", "0", "o", "1", "l").Replace(strings.ToLower(c))
	if got := normalizeInviteCode(messy); got != n {
		t.Fatalf("normalize(%q) = %q, want %q", messy, got, n)
	}
	for _, s := range []string{"", "ABC", n + "0", n[:19] + "U", strings.Repeat("-", 100)} {
		if got := normalizeInviteCode(s); got != "" {
			t.Errorf("normalize(%q) = %q, want empty", s, got)
		}
	}
}

func TestValidation(t *testing.T) {
	for _, u := range []string{"sam", "ria_2", strings.Repeat("a", 32)} {
		if err := validateUsername(u); err != nil {
			t.Errorf("username %q: %v", u, err)
		}
	}
	for _, u := range []string{"", "ab", strings.Repeat("a", 33), "sam!", "s am", "sám", "Sam"} {
		if err := validateUsername(u); err == nil {
			t.Errorf("username %q accepted", u)
		}
	}
	if NormalizeUsername("  Sam ") != "sam" {
		t.Error("NormalizeUsername")
	}

	if err := validatePassword("12345678"); err != nil {
		t.Error(err)
	}
	if err := validatePassword(strings.Repeat("é", MaxPasswordLen)); err != nil {
		t.Errorf("128 two-byte runes: %v", err)
	}
	for _, p := range []string{"1234567", strings.Repeat("a", MaxPasswordLen+1), "abcdefg\xff"} {
		if err := validatePassword(p); err == nil {
			t.Errorf("password %q accepted", p)
		}
	}

	if d, err := cleanDevice(DeviceInfo{Name: "  Pixel 9 ", Platform: "android"}); err != nil || d.Name != "Pixel 9" {
		t.Errorf("device: %+v %v", d, err)
	}
	for _, d := range []DeviceInfo{
		{Name: "", Platform: "ios"},
		{Name: "x", Platform: "windows"},
		{Name: "a\nb", Platform: "ios"},
		{Name: strings.Repeat("x", 65), Platform: "ios"},
	} {
		if _, err := cleanDevice(d); err == nil {
			t.Errorf("device %+v accepted", d)
		}
	}
}
