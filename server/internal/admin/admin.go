// Package admin serves pprof on its own listener, separate from the public API.
package admin

import (
	"net/http"
	"net/http/pprof"
)

// Handler returns the pprof routes. Importing net/http/pprof also registers
// them on http.DefaultServeMux; that's harmless because nothing in this
// server serves DefaultServeMux.
func Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /debug/pprof/", pprof.Index)
	mux.HandleFunc("GET /debug/pprof/cmdline", pprof.Cmdline)
	mux.HandleFunc("GET /debug/pprof/profile", pprof.Profile)
	mux.HandleFunc("GET /debug/pprof/symbol", pprof.Symbol)
	mux.HandleFunc("POST /debug/pprof/symbol", pprof.Symbol)
	mux.HandleFunc("GET /debug/pprof/trace", pprof.Trace)
	return mux
}
