package accounts

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"strings"
)

// tokenBytes of randomness per bearer token. 256 bits can't be guessed, so a
// plain SHA-256 is enough to store it: there's nothing to brute-force, and a
// fast hash keeps the per-request lookup cheap.
const (
	tokenBytes = 32
	// tokenLen is the length of a token in unpadded base64url.
	tokenLen = 43
)

func newToken() string {
	b := make([]byte, tokenBytes)
	_, _ = rand.Read(b) // crypto/rand.Read never returns an error
	return base64.RawURLEncoding.EncodeToString(b)
}

// wellFormedToken rejects anything that can't be one of our tokens without a
// database round trip.
func wellFormedToken(t string) bool {
	if len(t) != tokenLen {
		return false
	}
	for i := range len(t) {
		c := t[i]
		ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_'
		if !ok {
			return false
		}
	}
	return true
}

func sha(s string) []byte {
	sum := sha256.Sum256([]byte(s))
	return sum[:]
}

// noFriendHash is what server_invites.code_hash holds for a code that
// doesn't make its user and its creator friends. Servers up to 0.5.3 look codes
// up by sha alone and befriend every time, so after a rollback they refuse this
// one rather than share workouts nobody agreed to share. code is normalized, so
// the prefix can't collide with a real code.
func noFriendHash(code string) []byte {
	return sha("no-friend:" + code)
}

// Invite codes are 20 characters of Crockford base32, 100 bits, shown in
// groups of five: 7KQ2M-XW9PD-0F3RT-HB8NC. People paste or type them, so the
// alphabet has no I, L, O or U, and normalizeInviteCode forgives case, dashes,
// spaces and the usual look-alikes.
const (
	inviteAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
	inviteLen      = 20
)

func newInviteCode() string {
	b := make([]byte, inviteLen)
	_, _ = rand.Read(b)
	var sb strings.Builder
	for i, c := range b {
		if i > 0 && i%5 == 0 {
			sb.WriteByte('-')
		}
		sb.WriteByte(inviteAlphabet[c&31]) // 256 is a multiple of 32, so no bias
	}
	return sb.String()
}

// FormatInviteCode returns s the way newInviteCode writes codes, or "" if s
// can't be an invite code. It never says whether the code exists.
func FormatInviteCode(s string) string {
	c := normalizeInviteCode(s)
	if c == "" {
		return ""
	}
	return c[:5] + "-" + c[5:10] + "-" + c[10:15] + "-" + c[15:]
}

// JoinURL is the link that carries both the server and a sign-up code. origin
// is scheme and host, with no trailing slash.
func JoinURL(origin, code string) string {
	return origin + "/join/" + code
}

// normalizeInviteCode returns the canonical 20-character form, or "" if s
// can't be an invite code.
func normalizeInviteCode(s string) string {
	if len(s) > 64 {
		return ""
	}
	var sb strings.Builder
	for _, r := range strings.ToUpper(s) {
		switch r {
		case '-', ' ':
			continue
		case 'O':
			r = '0'
		case 'I', 'L':
			r = '1'
		}
		if !strings.ContainsRune(inviteAlphabet, r) {
			return ""
		}
		sb.WriteRune(r)
	}
	if sb.Len() != inviteLen {
		return ""
	}
	return sb.String()
}
