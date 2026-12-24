package httpapi

import (
	_ "embed"
	"html/template"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
)

const joinPrefix = "/join/"

// appDownloadURL lists the app's releases, whose notes all say "APK".
// releases/latest is a server release, because both live in one repository.
const appDownloadURL = "https://github.com/shouryadixitisverycool/lite/releases?q=apk"

//go:embed join.html
var joinHTML string

var joinTemplate = template.Must(template.New("join").Parse(joinHTML))

type joinView struct {
	// Host is the server as people read it. Plain HTTP keeps its scheme.
	Host string
	// OpenURL opens the app with the server and the code filled in. Empty
	// when the link has no well-formed code.
	OpenURL     template.URL
	DownloadURL string
}

// joinOrigin is requestOrigin, corrected when a proxy doesn't say it's on
// HTTPS. Browsers send Sec-Fetch-* only to HTTPS and to this computer itself,
// so the page can still send the app to the address the browser is on.
func (a *API) joinOrigin(r *http.Request) string {
	origin := a.requestOrigin(r)
	rest, plain := strings.CutPrefix(origin, "http://")
	if a.publicURL != "" || !plain || r.Header.Get("Sec-Fetch-Mode") == "" {
		return origin
	}
	host := (&url.URL{Host: rest}).Hostname()
	ip := net.ParseIP(host)
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || (ip != nil && ip.IsLoopback()) {
		return origin
	}
	return "https://" + rest
}

// hideCode keeps a response out of caches and search engines, and its address
// out of the Referer header.
func hideCode(h http.Header) {
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Robots-Tag", "noindex, nofollow, noarchive")
}

// withPrivateJoin covers what ServeMux answers itself. It redirects //join/<code>
// with the code in the Location, and browsers may cache a 301.
func withPrivateJoin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if joinSecret.MatchString(r.URL.Path) {
			hideCode(w.Header())
		}
		next.ServeHTTP(w, r)
	})
}

// joinPage serves the page behind a sign-up link, https://<server>/join/<code>.
//
// The code creates an account and works once, and chat apps fetch links to
// preview them. So this never looks the code up, and only POST /v1/register
// spends it. The code goes in the button's address and nowhere in the text.
// The headers keep it out of caches, search engines and the Referer of the
// download link, and logPath keeps it out of our logs.
func (a *API) joinPage(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	hideCode(h)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")

	origin := a.joinOrigin(r)
	view := joinView{Host: strings.TrimPrefix(origin, "https://"), DownloadURL: appDownloadURL}
	status := http.StatusNotFound
	if code := accounts.FormatInviteCode(strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, joinPrefix), "/")); code != "" {
		status = http.StatusOK
		// html/template only trusts http, https and mailto. Both values are escaped here.
		view.OpenURL = template.URL("lite://join?server=" + url.QueryEscape(origin) + "&code=" + url.QueryEscape(code)) //nolint:gosec // G203, see above
	}
	w.WriteHeader(status)
	_ = joinTemplate.Execute(w, view) // the client went away; nothing to do
}
