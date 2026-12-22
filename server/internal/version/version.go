// Package version reports the server build and the sync protocol range it speaks.
package version

import "runtime/debug"

// Version and Commit are set at build time:
//
//	go build -ldflags "-X github.com/shouryadixitisverycool/lite/server/internal/version.Version=v0.1.0 \
//	  -X github.com/shouryadixitisverycool/lite/server/internal/version.Commit=$(git rev-parse HEAD)"
var (
	Version = "dev"
	Commit  = ""
)

// ProtocolVersion is the protocol this server speaks. Bump it when the API
// changes in a way clients need to know about.
//
// MinProtocolVersion is the oldest client protocol this server still accepts.
// Raise it only when dropping support for old app builds, since phones can
// lag behind the server by weeks.
const (
	ProtocolVersion    = 2
	MinProtocolVersion = 1
)

// Info is the build and protocol information served at GET /v1/meta.
type Info struct {
	Version            string `json:"version"`
	Commit             string `json:"commit"`
	ProtocolVersion    int    `json:"protocolVersion"`
	MinProtocolVersion int    `json:"minProtocolVersion"`
}

// Get returns the build info. If Commit was not set with -ldflags, it falls
// back to the VCS revision the Go toolchain stamps into local builds.
func Get() Info {
	commit := Commit
	if commit == "" {
		commit = vcsRevision()
	}
	if commit == "" {
		commit = "unknown"
	}
	return Info{
		Version:            Version,
		Commit:             commit,
		ProtocolVersion:    ProtocolVersion,
		MinProtocolVersion: MinProtocolVersion,
	}
}

func vcsRevision() string {
	bi, ok := debug.ReadBuildInfo()
	if !ok {
		return ""
	}
	var rev string
	var dirty bool
	for _, s := range bi.Settings {
		switch s.Key {
		case "vcs.revision":
			rev = s.Value
		case "vcs.modified":
			dirty = s.Value == "true"
		}
	}
	if rev != "" && dirty {
		rev += "-dirty"
	}
	return rev
}
