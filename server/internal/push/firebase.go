package push

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/jwt"
)

// The two files the operator downloads from Firebase into LITE_FIREBASE_DIR.
const (
	// ServiceAccountFile holds the private key that signs our requests to
	// Google. It never leaves the server.
	ServiceAccountFile = "service-account.json"
	// ClientConfigFile is what Firebase gives Android apps. Phones get the four
	// ClientConfig values from it and nothing else.
	ClientConfigFile = "google-services.json"
)

const (
	androidPackage = "app.lite"
	fcmScope       = "https://www.googleapis.com/auth/firebase.messaging"
	fcmBaseURL     = "https://fcm.googleapis.com"
	sendTimeout    = 10 * time.Second
)

// ClientConfig is what a phone needs to register with the operator's Firebase
// project. None of it is secret: every Firebase app ships it in its APK.
type ClientConfig struct {
	ProjectID string `json:"projectId"`
	AppID     string `json:"appId"`
	APIKey    string `json:"apiKey"`
	SenderID  string `json:"senderId"`
}

// Each value has a fixed shape, so nothing else can reach a phone through it,
// whatever the operator put in the file.
var (
	projectIDShape = regexp.MustCompile(`^[a-z][a-z0-9-]{4,62}$`)
	appIDShape     = regexp.MustCompile(`^\d+:\d+:android:[0-9a-f]+$`)
	apiKeyShape    = regexp.MustCompile(`^AIza[0-9A-Za-z_-]{20,60}$`)
	senderIDShape  = regexp.MustCompile(`^\d{5,20}$`)
)

type serviceAccount struct {
	Type         string `json:"type"`
	ProjectID    string `json:"project_id"`
	PrivateKeyID string `json:"private_key_id"`
	PrivateKey   string `json:"private_key"`
	ClientEmail  string `json:"client_email"`
	TokenURI     string `json:"token_uri"`
}

// FCM sends through the Firebase Cloud Messaging HTTP v1 API.
type FCM struct {
	client  ClientConfig
	oauth   *jwt.Config
	http    *http.Client
	baseURL string // tests point it at a fake

	mu         sync.Mutex
	tokens     oauth2.TokenSource
	signInErr  error // the last failure, reused until signInWait
	signInWait time.Time
}

// LoadFCM reads the two Firebase files from dir. It returns nil and no error
// when dir is empty or holds neither file, which means push is off. Errors
// name the file and the problem and never quote its contents.
func LoadFCM(dir string) (*FCM, error) {
	if dir == "" {
		return nil, nil
	}
	accountJSON, accountErr := os.ReadFile(filepath.Join(dir, ServiceAccountFile)) //nolint:gosec // the operator picks the folder
	clientJSON, clientErr := os.ReadFile(filepath.Join(dir, ClientConfigFile))     //nolint:gosec // same
	if errors.Is(accountErr, os.ErrNotExist) && errors.Is(clientErr, os.ErrNotExist) {
		return nil, nil
	}
	if err := errors.Join(accountErr, clientErr); err != nil {
		return nil, err
	}
	// First, because its error is the one that says the files are swapped.
	client, err := parseClientConfig(clientJSON)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", ClientConfigFile, err)
	}
	account, err := parseServiceAccount(accountJSON)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", ServiceAccountFile, err)
	}
	if account.ProjectID != client.ProjectID {
		return nil, fmt.Errorf("%s and %s are from different Firebase projects", ServiceAccountFile, ClientConfigFile)
	}
	return &FCM{
		client: client,
		oauth: &jwt.Config{
			Email:        account.ClientEmail,
			PrivateKey:   []byte(account.PrivateKey),
			PrivateKeyID: account.PrivateKeyID,
			Scopes:       []string{fcmScope},
			TokenURL:     account.TokenURI,
		},
		http:    &http.Client{Timeout: sendTimeout},
		baseURL: fcmBaseURL,
	}, nil
}

func parseServiceAccount(raw []byte) (serviceAccount, error) {
	var a serviceAccount
	if err := json.Unmarshal(raw, &a); err != nil {
		return a, errors.New("not valid JSON")
	}
	if a.Type != "service_account" || a.PrivateKey == "" || a.ClientEmail == "" || a.TokenURI == "" {
		return a, errors.New("not a service account key. Download it from Firebase under Project settings, Service accounts")
	}
	if block, _ := pem.Decode([]byte(a.PrivateKey)); block == nil {
		return a, errors.New("the private key is damaged. Download a new one")
	}
	return a, nil
}

func parseClientConfig(raw []byte) (ClientConfig, error) {
	// A key in this file means the files are swapped or merged. Refuse the
	// whole file rather than trust that we only read the harmless parts.
	if bytes.Contains(raw, []byte("private_key")) || bytes.Contains(raw, []byte("PRIVATE KEY")) {
		return ClientConfig{}, errors.New("contains a private key, so it isn't the app config. Are the two Firebase files swapped?")
	}
	var f struct {
		ProjectInfo struct {
			ProjectNumber string `json:"project_number"`
			ProjectID     string `json:"project_id"`
		} `json:"project_info"`
		Client []struct {
			ClientInfo struct {
				AppID   string `json:"mobilesdk_app_id"`
				Android struct {
					PackageName string `json:"package_name"`
				} `json:"android_client_info"`
			} `json:"client_info"`
			APIKey []struct {
				Current string `json:"current_key"`
			} `json:"api_key"`
		} `json:"client"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		return ClientConfig{}, errors.New("not valid JSON")
	}
	for _, c := range f.Client {
		if c.ClientInfo.Android.PackageName != androidPackage || len(c.APIKey) == 0 {
			continue
		}
		cfg := ClientConfig{
			ProjectID: f.ProjectInfo.ProjectID,
			AppID:     c.ClientInfo.AppID,
			APIKey:    c.APIKey[0].Current,
			SenderID:  f.ProjectInfo.ProjectNumber,
		}
		if !projectIDShape.MatchString(cfg.ProjectID) || !appIDShape.MatchString(cfg.AppID) ||
			!apiKeyShape.MatchString(cfg.APIKey) || !senderIDShape.MatchString(cfg.SenderID) {
			return ClientConfig{}, errors.New("a value doesn't look like Firebase app config. Download the file again")
		}
		return cfg, nil
	}
	return ClientConfig{}, fmt.Errorf("has no Android app with the package name %s", androidPackage)
}

// ClientConfig returns the values phones register with.
func (f *FCM) ClientConfig() ClientConfig { return f.client }

type fcmRequest struct {
	Message fcmMessage `json:"message"`
}

type fcmMessage struct {
	Token   string            `json:"token"`
	Data    map[string]string `json:"data"`
	Android fcmAndroid        `json:"android"`
}

type fcmAndroid struct {
	// HIGH wakes a phone in Doze. Every message shows a notification, which is
	// what Google asks of high-priority messages.
	Priority string `json:"priority"`
	TTL      string `json:"ttl"`
}

// Send delivers one message. It sends data only, never a "notification" block,
// so Google sees IDs and the phone writes the text.
func (f *FCM) Send(ctx context.Context, m Message) error {
	body, err := json.Marshal(fcmRequest{Message: fcmMessage{
		Token: m.Token,
		Data:  m.Data,
		Android: fcmAndroid{
			Priority: "HIGH",
			TTL:      strconv.Itoa(max(int(m.TTL.Seconds()), 1)) + "s",
		},
	}})
	if err != nil {
		return err
	}
	access, err := f.accessToken(ctx)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	url := f.baseURL + "/v1/projects/" + f.client.ProjectID + "/messages:send"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	access.SetAuthHeader(req)
	resp, err := f.http.Do(req)
	if err != nil {
		return &RetryError{Err: err}
	}
	defer resp.Body.Close()
	reply, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode == http.StatusOK {
		return nil
	}
	return f.sendError(resp, reply)
}

func (f *FCM) sendError(resp *http.Response, reply []byte) error {
	var e struct {
		Error struct {
			Status  string `json:"status"`
			Details []struct {
				ErrorCode       string `json:"errorCode"`
				FieldViolations []struct {
					Field string `json:"field"`
				} `json:"fieldViolations"`
			} `json:"details"`
		} `json:"error"`
	}
	_ = json.Unmarshal(reply, &e) // a proxy's HTML error page has no codes
	code, badToken := e.Error.Status, false
	for _, d := range e.Error.Details {
		if d.ErrorCode != "" {
			code = d.ErrorCode
		}
		for _, v := range d.FieldViolations {
			badToken = badToken || v.Field == "message.token"
		}
	}
	err := fmt.Errorf("fcm: %d %s", resp.StatusCode, code)
	switch {
	case code == "UNREGISTERED", code == "SENDER_ID_MISMATCH", badToken:
		return &DeadTokenError{Err: err}
	case resp.StatusCode == http.StatusUnauthorized:
		f.mu.Lock()
		f.tokens = nil // sign in to Google again next time
		f.mu.Unlock()
		return &RetryError{Err: err}
	case resp.StatusCode == http.StatusForbidden, // the API is off, which the operator can fix
		resp.StatusCode == http.StatusTooManyRequests, resp.StatusCode >= 500:
		secs, _ := strconv.Atoi(strings.TrimSpace(resp.Header.Get("Retry-After")))
		return &RetryError{Err: err, After: time.Duration(secs) * time.Second}
	default:
		return err
	}
}

// accessToken returns a cached Google access token, fetching one when needed.
// Sends share one attempt, so an outage at Google costs one timeout and not
// one per device.
func (f *FCM) accessToken(ctx context.Context) (*oauth2.Token, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, &RetryError{Err: err}
	}
	if time.Now().Before(f.signInWait) {
		return nil, f.signInErr
	}
	if f.tokens == nil {
		// Not the request's context: the source outlives this send.
		ctx := context.WithValue(context.Background(), oauth2.HTTPClient, f.http)
		f.tokens = f.oauth.TokenSource(ctx)
	}
	t, err := f.tokens.Token()
	if err != nil {
		// A *RetrieveError prints Google's reply, which doesn't hold the key.
		f.signInErr = &RetryError{Err: fmt.Errorf("google sign-in: %w", err)}
		f.signInWait = time.Now().Add(sendTimeout)
		return nil, f.signInErr
	}
	return t, nil
}
