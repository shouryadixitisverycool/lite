package accounts

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
)

// Argon2id parameters for new hashes.
//
// 19 MiB, 2 passes, 1 lane is the OWASP Password Storage Cheat Sheet
// minimum for argon2id. One hash took 54 ms on a Neoverse-N1 core, which is
// the same design as the Pi 5's Cortex-A76, so expect 50-70 ms on a Pi 5 and
// about 150 ms on a Pi 4. RFC 9106's 64 MiB, 3 passes took 270 ms on the same
// core, too slow for a Pi 4. Each login holds 19 MiB while it runs. We
// limit hashing to hashConcurrency at a time, so a burst of logins can use at
// most hashConcurrency × 19 MiB of RAM on a box that also runs Postgres.
// Raising memory buys more resistance to GPU cracking of a stolen database;
// the cost is login latency and RAM on the Pi.
//
// The parameters are stored in each hash, so changing them here only affects
// new hashes. Old ones keep verifying.
const (
	argonMemoryKiB  = 19 * 1024
	argonTime       = 2
	argonThreads    = 1
	argonKeyLen     = 32
	argonSaltLen    = 16
	hashConcurrency = 2
)

// Passwords are 8 to 128 characters with no composition rules, following
// NIST SP 800-63B. The upper bound stops someone from making the server hash
// megabytes.
const (
	MinPasswordLen = 8
	MaxPasswordLen = 128
)

var errBadHash = errors.New("malformed password hash")

// hasher runs argon2id with a cap on how many hashes run at once.
type hasher struct {
	sem chan struct{}
}

func newHasher() *hasher {
	return &hasher{sem: make(chan struct{}, hashConcurrency)}
}

func (h *hasher) acquire(ctx context.Context) error {
	select {
	case h.sem <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (h *hasher) release() { <-h.sem }

// hash returns a PHC-format string:
// $argon2id$v=19$m=19456,t=2,p=1$<salt>$<key>
func (h *hasher) hash(ctx context.Context, password string) (string, error) {
	salt := make([]byte, argonSaltLen)
	_, _ = rand.Read(salt) // crypto/rand.Read never returns an error
	if err := h.acquire(ctx); err != nil {
		return "", err
	}
	key := argon2.IDKey([]byte(password), salt, argonTime, argonMemoryKiB, argonThreads, argonKeyLen)
	h.release()
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, argonMemoryKiB, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key)), nil
}

// verify reports whether password matches encoded. It takes as long as
// hashing with encoded's parameters, whether or not the password is right.
func (h *hasher) verify(ctx context.Context, password, encoded string) (bool, error) {
	p, err := parseHash(encoded)
	if err != nil {
		return false, err
	}
	if err := h.acquire(ctx); err != nil {
		return false, err
	}
	key := argon2.IDKey([]byte(password), p.salt, p.time, p.memory, p.threads, uint32(len(p.key))) //nolint:gosec // G115: len(p.key) is checked in parseHash
	h.release()
	return subtle.ConstantTimeCompare(key, p.key) == 1, nil
}

type params struct {
	memory  uint32
	time    uint32
	threads uint8
	salt    []byte
	key     []byte
}

func parseHash(encoded string) (params, error) {
	var p params
	parts := strings.Split(encoded, "$")
	// "", "argon2id", "v=19", "m=..,t=..,p=..", salt, key
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" {
		return p, errBadHash
	}
	var v int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &v); err != nil || v != argon2.Version {
		return p, errBadHash
	}
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &p.memory, &p.time, &p.threads); err != nil {
		return p, errBadHash
	}
	// Sanity bounds so a corrupted row can't make us allocate gigabytes.
	if p.memory < 8*1024 || p.memory > 1024*1024 || p.time < 1 || p.time > 20 || p.threads < 1 || p.threads > 16 {
		return p, errBadHash
	}
	var err error
	if p.salt, err = base64.RawStdEncoding.DecodeString(parts[4]); err != nil || len(p.salt) < 8 {
		return p, errBadHash
	}
	if p.key, err = base64.RawStdEncoding.DecodeString(parts[5]); err != nil || len(p.key) < 16 || len(p.key) > 64 {
		return p, errBadHash
	}
	return p, nil
}
