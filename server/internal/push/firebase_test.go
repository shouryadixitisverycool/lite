package push

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func fakeAccount(t *testing.T, project, tokenURI string) string {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]string{
		"type": "service_account", "project_id": project, "private_key_id": "k1",
		"private_key":  string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
		"client_email": "push@" + project + ".iam.gserviceaccount.com", "token_uri": tokenURI,
	})
	return string(b)
}

const fakeAPIKey = "AIza" + "FakeFakeFakeFakeFakeFakeFakeFake123"

func fakeClient(project, pkg string) string {
	return `{"project_info":{"project_number":"123456789012","project_id":"` + project + `","storage_bucket":"secret-bucket"},
	 "client":[{"client_info":{"mobilesdk_app_id":"1:123456789012:android:0123abcd","android_client_info":{"package_name":"` + pkg + `"}},
	 "oauth_client":[{"client_id":"not-for-phones"}],"api_key":[{"current_key":"` + fakeAPIKey + `"}]}]}`
}

func firebaseDir(t *testing.T, account, client string) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range map[string]string{ServiceAccountFile: account, ClientConfigFile: client} {
		if body == "" {
			continue
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestLoadFCM(t *testing.T) {
	account := fakeAccount(t, "lite-demo", "https://example.test/token")
	client := fakeClient("lite-demo", "app.lite")

	for _, dir := range []string{"", t.TempDir(), "/does/not/exist"} {
		if f, err := LoadFCM(dir); f != nil || err != nil {
			t.Errorf("LoadFCM(%q) = %v, %v; want push off", dir, f, err)
		}
	}

	f, err := LoadFCM(firebaseDir(t, account, client))
	if err != nil {
		t.Fatal(err)
	}
	got, _ := json.Marshal(f.ClientConfig())
	want := `{"projectId":"lite-demo","appId":"1:123456789012:android:0123abcd","apiKey":"` + fakeAPIKey + `","senderId":"123456789012"}`
	if string(got) != want {
		t.Errorf("client config = %s, want %s", got, want)
	}

	merged := strings.Replace(client, `"project_info"`, `"private_key":"x","project_info"`, 1)
	smuggled := strings.Replace(client, fakeAPIKey, "something else entirely", 1)
	bad := []struct{ name, account, client, want string }{
		{"no account", "", client, ServiceAccountFile},
		{"no client config", account, "", ClientConfigFile},
		{"swapped", client, account, "swapped"},
		{"client config twice", client, client, "not a service account"},
		{"account in both", account, account, "private key"},
		{"key merged into client config", account, merged, "private key"},
		{"odd value", account, smuggled, "doesn't look like"},
		{"other package", account, fakeClient("lite-demo", "com.example"), "app.lite"},
		{"two projects", account, fakeClient("lite-other", "app.lite"), "different Firebase projects"},
		{"damaged key", strings.Replace(account, "BEGIN PRIVATE KEY", "BEGIN", 1), client, "damaged"},
		{"not JSON", "nope", client, "not valid JSON"},
	}
	for _, tc := range bad {
		f, err := LoadFCM(firebaseDir(t, tc.account, tc.client))
		if f != nil || err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: got %v, %v; want an error with %q", tc.name, f, err, tc.want)
		}
		if err != nil && (strings.Contains(err.Error(), "BEGIN") || strings.Contains(err.Error(), "gserviceaccount")) {
			t.Errorf("%s: error quotes the file: %v", tc.name, err)
		}
	}
}

func TestFCMSend(t *testing.T) {
	var signIns int
	var status int
	var reply, retryAfter string
	var body []byte
	var auth, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/token" {
			signIns++
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"access_token":"access","token_type":"Bearer","expires_in":3600}`)
			return
		}
		body, _ = io.ReadAll(r.Body)
		auth, path = r.Header.Get("Authorization"), r.URL.Path
		if retryAfter != "" {
			w.Header().Set("Retry-After", retryAfter)
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, reply)
	}))
	defer srv.Close()
	f, err := LoadFCM(firebaseDir(t, fakeAccount(t, "lite-demo", srv.URL+"/token"), fakeClient("lite-demo", "app.lite")))
	if err != nil {
		t.Fatal(err)
	}
	f.baseURL = srv.URL
	send := func() error {
		return f.Send(context.Background(), Message{Token: "tok", Data: map[string]string{"k": "friendStarted"}, TTL: 30 * time.Minute})
	}

	status = 200
	for range 2 {
		if err := send(); err != nil {
			t.Fatal(err)
		}
	}
	if signIns != 1 {
		t.Errorf("signed in %d times, want the access token cached", signIns)
	}
	want := `{"message":{"token":"tok","data":{"k":"friendStarted"},"android":{"priority":"HIGH","ttl":"1800s"}}}`
	if string(body) != want || auth != "Bearer access" || path != "/v1/projects/lite-demo/messages:send" {
		t.Errorf("sent %s to %s with %q", body, path, auth)
	}

	fcmErr := func(st, details string) string {
		return `{"error":{"status":"` + st + `","details":[` + details + `]}}`
	}
	tests := []struct {
		name       string
		status     int
		reply      string
		retryAfter string
		want       string // "dead", "retry" or "refused"
		after      time.Duration
	}{
		{"uninstalled", 404, fcmErr("NOT_FOUND", `{"errorCode":"UNREGISTERED"}`), "", "dead", 0},
		{"other project", 403, fcmErr("PERMISSION_DENIED", `{"errorCode":"SENDER_ID_MISMATCH"}`), "", "dead", 0},
		{"malformed token", 400, fcmErr("INVALID_ARGUMENT", `{"fieldViolations":[{"field":"message.token"}]}`), "", "dead", 0},
		{"our bug", 400, fcmErr("INVALID_ARGUMENT", `{"fieldViolations":[{"field":"message.data"}]}`), "", "refused", 0},
		{"API off", 403, fcmErr("PERMISSION_DENIED", ``), "", "retry", 0},
		{"rate limit", 429, fcmErr("RESOURCE_EXHAUSTED", `{"errorCode":"QUOTA_EXCEEDED"}`), "90", "retry", 90 * time.Second},
		{"outage", 503, "<html>oops</html>", "", "retry", 0},
		{"access token expired", 401, fcmErr("UNAUTHENTICATED", ``), "", "retry", 0},
	}
	for _, tc := range tests {
		status, reply, retryAfter = tc.status, tc.reply, tc.retryAfter
		err := send()
		got := "refused"
		if _, ok := errors.AsType[*DeadTokenError](err); ok {
			got = "dead"
		}
		if r, ok := errors.AsType[*RetryError](err); ok {
			got = "retry"
			if r.After != tc.after {
				t.Errorf("%s: retry after %s, want %s", tc.name, r.After, tc.after)
			}
		}
		if err == nil || got != tc.want {
			t.Errorf("%s: %v is %q, want %q", tc.name, err, got, tc.want)
		}
	}
	status, reply = 200, "{}"
	if err := send(); err != nil || signIns != 2 {
		t.Errorf("after a 401: err %v, %d sign-ins, want a second one", err, signIns)
	}
	srv.Close()
	f.tokens = nil
	_, first := f.accessToken(context.Background())
	if _, again := f.accessToken(context.Background()); first == nil || !errors.Is(again, first) {
		t.Errorf("sign-in during an outage: %v then %v, want one attempt", first, again)
	}
	if _, ok := errors.AsType[*RetryError](send()); !ok {
		t.Error("an unreachable FCM should be retried")
	}
}
