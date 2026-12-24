package httpapi

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
)

const testCode = "7KQ2M-XW9PD-0F3RT-HB8NC"

// newJoinAPI has the account routes but no database, so a join page that
// looked its code up would panic.
func newJoinAPI(t *testing.T, publicURL string) (http.Handler, func() string) {
	t.Helper()
	a, logs := newTestAPI(t, fakeDB{})
	a.accounts = &accounts.Service{}
	a.publicURL = publicURL
	return a.Handler(), logs.String
}

func TestJoinPage(t *testing.T) {
	h, _ := newJoinAPI(t, "https://lite.example.com")
	for _, path := range []string{
		"/join/" + testCode,
		"/join/" + testCode + "/",
		"/join/" + strings.ToLower(strings.ReplaceAll(testCode, "-", "")),
	} {
		rec := do(t, h, "GET", path, nil)
		body := rec.Body.String()
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d", path, rec.Code)
		}
		link := `href="lite://join?server=https%3A%2F%2Flite.example.com&amp;code=` + testCode + `"`
		if !strings.Contains(body, link) {
			t.Errorf("%s: no %s in %s", path, link, body)
		}
		// Only in the button: not in the title, the preview tags or the text.
		if n := strings.Count(body, testCode); n != 1 {
			t.Errorf("%s: code appears %d times, want 1", path, n)
		}
		for name, want := range map[string]string{
			"Cache-Control":   "no-store",
			"Referrer-Policy": "no-referrer",
			"X-Robots-Tag":    "noindex, nofollow, noarchive",
			"Content-Type":    "text/html; charset=utf-8",
		} {
			if got := rec.Header().Get(name); got != want {
				t.Errorf("%s: %s = %q, want %q", path, name, got, want)
			}
		}
	}
}

func TestJoinPageBadCode(t *testing.T) {
	h, _ := newJoinAPI(t, "")
	for _, path := range []string{"/join/", "/join/7KQ2M", "/join/%3Cscript%3E", "/join/" + testCode + "/x"} {
		rec := do(t, h, "GET", path, nil)
		body := rec.Body.String()
		if rec.Code != http.StatusNotFound || !strings.Contains(body, "This link doesn't work") {
			t.Errorf("%s: %d %s", path, rec.Code, body)
		}
		if strings.Contains(body, "lite://") || strings.Contains(body, "7KQ2M") || strings.Contains(body, "<script") {
			t.Errorf("%s: page repeats the link: %s", path, body)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s: Cache-Control %q", path, got)
		}
	}
}

// A proxy that ends TLS but doesn't say so must not send the app to http://.
func TestJoinOrigin(t *testing.T) {
	for _, tc := range []struct{ publicURL, host, fetchMode, want string }{
		{"", "lite.example.com", "navigate", "https://lite.example.com"},
		{"", "lite.example.com", "", "http://lite.example.com"},
		{"", "localhost:8080", "navigate", "http://localhost:8080"},
		{"", "127.0.0.1:8080", "navigate", "http://127.0.0.1:8080"},
		{"", "[::1]:8080", "navigate", "http://[::1]:8080"},
		{"http://lite.example.com", "x", "navigate", "http://lite.example.com"},
	} {
		r := httptest.NewRequest(http.MethodGet, "/join/"+testCode, nil)
		r.Host = tc.host
		if tc.fetchMode != "" {
			r.Header.Set("Sec-Fetch-Mode", tc.fetchMode)
		}
		if got := (&API{publicURL: tc.publicURL}).joinOrigin(r); got != tc.want {
			t.Errorf("%+v: got %q", tc, got)
		}
	}
}

func TestJoinPageEscapesHost(t *testing.T) {
	a, _ := newTestAPI(t, fakeDB{})
	a.accounts = &accounts.Service{}
	a.publicURL = `https://x"><script>alert(1)</script>`
	if body := do(t, a.Handler(), "GET", "/join/"+testCode, nil).Body.String(); strings.Contains(body, "<script") {
		t.Fatal(body)
	}
}

func TestJoinCodeStaysOutOfLogs(t *testing.T) {
	leak := regexp.MustCompile(`(?i)7KQ2M|HB8NC`)
	h, logs := newJoinAPI(t, "")
	for _, method := range []string{"GET", "HEAD", "POST"} {
		// Pages, 404s, 405s and the mux's own redirects.
		for _, path := range []string{
			"/join/" + testCode, "/join/" + testCode + "/x", "//join/" + testCode, "/Join/" + testCode,
			"/v1/join/" + testCode, "/join%2F" + testCode, "/join/%0A" + testCode,
		} {
			do(t, h, method, path, nil)
		}
	}
	if out := logs(); leak.MatchString(out) || !strings.Contains(out, "/join/REDACTED") {
		t.Fatalf("access log: %s", out)
	}

	// A panic logs the path too.
	a, buf := newTestAPI(t, fakeDB{})
	boom := withAccessLog(a.log, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") }))
	do(t, boom, "GET", "/join/"+testCode, nil)
	if out := buf.String(); leak.MatchString(out) || !strings.Contains(out, "panic serving request") {
		t.Fatalf("panic log: %s", out)
	}
}

// ServeMux answers these before joinPage runs.
func TestJoinRedirectIsPrivate(t *testing.T) {
	h, _ := newJoinAPI(t, "")
	for _, path := range []string{"//join/" + testCode, "/join/./" + testCode, "/x/../join/" + testCode} {
		r := httptest.NewRequest(http.MethodGet, "http://lite.example.com"+path, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code < 300 || rec.Code > 399 {
			t.Errorf("%s: status %d, want a redirect", path, rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s: Cache-Control %q", path, got)
		}
		if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
			t.Errorf("%s: Referrer-Policy %q", path, got)
		}
	}
}

// Opening the link any number of times leaves the code unused.
func TestJoinPageDoesNotUseTheCode(t *testing.T) {
	e := newEnv(t)
	tok := token(e.register(e.adminInvite(), "sam", "correct horse battery"))
	inv := e.call("POST", "/v1/server-invites", tok, nil)
	wantStatus(t, inv, http.StatusCreated, "")
	code, link := inv.str("code"), inv.str("url")
	if !strings.HasSuffix(link, "/join/"+code) {
		t.Fatalf("url %q doesn't end in /join/%s", link, code)
	}
	for _, method := range []string{"GET", "HEAD", "GET"} {
		if rec := do(t, e.h, method, "/join/"+code, nil); rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d", method, rec.Code)
		}
	}
	wantStatus(t, e.register(code, "ben", "correct horse battery"), http.StatusCreated, "")
}
