package perf

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/httpapi"
)

// liveWorkout is a user's in-progress workout that sync scenarios log sets into.
type liveWorkout struct {
	workoutID uuid.UUID
	entryID   uuid.UUID
}

// SyncFixture holds the state shared by the 50k-set sync and live scenarios:
// the seeded users, one in-progress workout per user, and an HTTP client.
type SyncFixture struct {
	client  *http.Client
	baseURL string
	pool    *pgxpool.Pool
	ds      *Dataset
	users   []SeededUser
	live    []liveWorkout

	importOps    []PushOp
	importStarts []int

	salt uint64
	seq  atomic.Uint64
}

// NewSyncFixture starts one in-progress workout per seeded user through
// POST /v1/sync/push. es must have been started with EmbeddedOptions.Dataset
// set to ds.
func NewSyncFixture(ctx context.Context, es *EmbeddedServer, ds *Dataset, client *http.Client) (*SyncFixture, error) {
	if len(es.Users) < 2 {
		return nil, errors.New("sync fixture needs a dataset-seeded server with at least 2 users")
	}
	var salt [8]byte
	if _, err := rand.Read(salt[:]); err != nil {
		return nil, err
	}
	f := &SyncFixture{
		client:  client,
		baseURL: strings.TrimRight(es.BaseURL, "/"),
		pool:    es.Pool,
		ds:      ds,
		users:   es.Users,
		live:    make([]liveWorkout, len(es.Users)),
		salt:    binary.LittleEndian.Uint64(salt[:]),
	}

	for i := range es.Users {
		if err := f.startLiveWorkout(ctx, i); err != nil {
			return nil, err
		}
	}

	if err := f.buildImportTemplate(); err != nil {
		return nil, err
	}
	return f, nil
}

// startLiveWorkout starts a new in-progress workout for user i with one entry
// and three completed sets, and makes it the target of later set pushes.
func (f *SyncFixture) startLiveWorkout(ctx context.Context, i int) error {
	u := f.users[i]
	wid, eid := mustV7(), mustV7()
	startedAt := f.ds.Config.ReferenceTime.Add(-30 * time.Minute)
	ops := []PushOp{
		{OpID: mustV7(), Entity: "workout", ID: wid, Kind: "upsert", Fields: map[string]any{
			"title": "Bench session", "notes": nil, "startedAt": formatWireTime(startedAt),
			"finishedAt": nil, "routineId": nil, "source": "app",
		}},
		{OpID: mustV7(), Entity: "exerciseEntry", ID: eid, Kind: "upsert", Fields: map[string]any{
			"workoutId": wid, "exerciseId": f.ds.ExerciseEntries[0].ExerciseID, "position": 0,
			"supersetGroup": nil, "restSeconds": 120, "sides": nil, "notes": nil,
		}},
	}
	batch, err := BuildPushBatches(u.ID, ops, MaxPushBatchOps, MaxPushBatchBytes)
	if err != nil {
		return err
	}
	if err := f.push(ctx, u.Tokens[0], batch[0].Payload); err != nil {
		return fmt.Errorf("start live workout for %s: %w", u.Username, err)
	}
	f.live[i] = liveWorkout{workoutID: wid, entryID: eid}
	if err := f.pushSets(ctx, i, 0, 3); err != nil {
		return fmt.Errorf("log first sets for %s: %w", u.Username, err)
	}
	return nil
}

// buildImportTemplate takes workout, entry and set ops from a separate
// one-user dataset. Each import batch remaps every ID so it inserts new rows.
func (f *SyncFixture) buildImportTemplate() error {
	cfg := f.ds.Config
	cfg.Seed ^= 0x1f2e3d4c5b6a7988
	cfg.Users = 1
	cfg.Years = 1
	src := GenerateDataset(cfg)
	for _, op := range src.EntityPushOpsForUser(src.Users[0].ID) {
		if op.Kind != "upsert" {
			continue
		}
		switch op.Entity {
		case "workout":
			f.importStarts = append(f.importStarts, len(f.importOps))
		case "exerciseEntry", "set":
		default:
			continue
		}
		f.importOps = append(f.importOps, op)
	}
	// Only keep starts that leave a full 200-op batch.
	for len(f.importStarts) > 0 && f.importStarts[len(f.importStarts)-1]+MaxPushBatchOps > len(f.importOps) {
		f.importStarts = f.importStarts[:len(f.importStarts)-1]
	}
	if len(f.importStarts) == 0 {
		return errors.New("import template too small")
	}
	return nil
}

// importPayload returns a fresh 200-op import batch with new IDs.
func (f *SyncFixture) importPayload(userID uuid.UUID, n uint64) ([]byte, error) {
	start := f.importStarts[int(n%uint64(len(f.importStarts)))] //nolint:gosec // G115: index within slice length
	tmpl := f.importOps[start : start+MaxPushBatchOps]
	ids := make(map[uuid.UUID]uuid.UUID, len(tmpl))
	remap := func(id uuid.UUID) uuid.UUID {
		if v, ok := ids[id]; ok {
			return v
		}
		v := mustV7()
		ids[id] = v
		return v
	}
	ops := make([]PushOp, len(tmpl))
	for i, op := range tmpl {
		fields := make(map[string]any, len(op.Fields))
		for k, v := range op.Fields {
			fields[k] = v
		}
		switch op.Entity {
		case "workout":
			fields["routineId"] = nil
			fields["source"] = "hevy"
		case "exerciseEntry":
			fields["workoutId"] = remap(fields["workoutId"].(uuid.UUID))
		case "set":
			fields["workoutId"] = remap(fields["workoutId"].(uuid.UUID))
			fields["entryId"] = remap(fields["entryId"].(uuid.UUID))
		}
		ops[i] = PushOp{OpID: mustV7(), Entity: op.Entity, ID: remap(op.ID), Kind: op.Kind, Fields: fields}
	}
	batches, err := BuildPushBatches(userID, ops, MaxPushBatchOps, MaxPushBatchBytes)
	if err != nil {
		return nil, err
	}
	if len(batches) != 1 {
		return nil, fmt.Errorf("import template split into %d batches", len(batches))
	}
	return batches[0].Payload, nil
}

// setLogPayload builds a push of n completed sets into user i's live workout.
func (f *SyncFixture) setLogPayload(i, n int) ([]byte, error) {
	lw := f.live[i]
	b, err := f.ds.BuildSetLogBatch(f.users[i].ID, lw.workoutID, lw.entryID, n, f.salt+f.seq.Add(1))
	if err != nil {
		return nil, err
	}
	return b.Payload, nil
}

func (f *SyncFixture) pushSets(ctx context.Context, userIdx, device, n int) error {
	payload, err := f.setLogPayload(userIdx, n)
	if err != nil {
		return err
	}
	return f.push(ctx, f.users[userIdx].Tokens[device], payload)
}

type pushReply struct {
	Rev     int64 `json:"rev"`
	Results []struct {
		Status string `json:"status"`
		Code   string `json:"code"`
	} `json:"results"`
}

// push sends payload and fails unless every op was applied.
func (f *SyncFixture) push(ctx context.Context, token string, payload []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, f.baseURL+"/v1/sync/push", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	SetProtocolHeader(req)
	resp, err := f.client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
		return fmt.Errorf("push HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet)))
	}
	var r pushReply
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil {
		return fmt.Errorf("decode push response: %w", err)
	}
	for _, res := range r.Results {
		if res.Status != "applied" {
			return fmt.Errorf("push op %s (%s)", res.Status, res.Code)
		}
	}
	_, err = io.Copy(io.Discard, resp.Body)
	return err
}

type pullReply struct {
	Workouts []json.RawMessage `json:"workouts"`
	Cursor   string            `json:"cursor"`
	HasMore  bool              `json:"hasMore"`
	Reset    bool              `json:"reset"`
}

func (f *SyncFixture) pullURL(cursor string, limit int) string {
	q := url.Values{}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	if limit > 0 {
		q.Set("limit", fmt.Sprint(limit))
	}
	u := f.baseURL + "/v1/sync/pull"
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	return u
}

func (f *SyncFixture) get(ctx context.Context, endpoint, token string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	SetProtocolHeader(req)
	return f.client.Do(req)
}

func (f *SyncFixture) pull(ctx context.Context, token, cursor string, limit int) (pullReply, error) {
	resp, err := f.get(ctx, f.pullURL(cursor, limit), token)
	if err != nil {
		return pullReply{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
		return pullReply{}, fmt.Errorf("pull HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet)))
	}
	var r pullReply
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil {
		return pullReply{}, err
	}
	return r, nil
}

// cursorAtTip builds the cursor a client holds once it has pulled everything
// visible to user i. When lagOwner is set, that owner's rev is one behind tip,
// so the next pull returns only what lagOwner's latest push changed.
func (f *SyncFixture) cursorAtTip(ctx context.Context, i int, lagOwner *uuid.UUID) (string, error) {
	uid := f.users[i].ID
	var epoch uuid.UUID
	if err := f.pool.QueryRow(ctx, `SELECT epoch FROM server_meta WHERE id = 1`).Scan(&epoch); err != nil {
		return "", err
	}
	rows, err := f.pool.Query(ctx,
		`SELECT user_id, CASE WHEN user_id = $1 THEN rev ELSE friend_rev END FROM sync_state
		 WHERE user_id = $1 OR user_id IN (SELECT friend_id FROM friendships WHERE user_id = $1)`, uid)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	o := map[string]int64{}
	for rows.Next() {
		var id uuid.UUID
		var rev int64
		if err := rows.Scan(&id, &rev); err != nil {
			return "", err
		}
		if lagOwner != nil && id == *lagOwner {
			rev--
		}
		if rev > 0 {
			o[id.String()] = rev
		}
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	b, err := json.Marshal(map[string]any{"v": 1, "e": epoch.String(), "o": o})
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func (f *SyncFixture) userIndex(seq int64) int {
	return int(absInt64(seq) % int64(len(f.users)))
}

// SyncPullFastScenario measures GET /v1/sync/pull when nothing changed.
func (f *SyncFixture) SyncPullFastScenario(desc string) Scenario {
	cursors := make([]string, len(f.users))
	return FuncScenario{
		ScenarioName: "sync-pull-fast",
		ScenarioDesc: desc,
		PrepareFn: func(ctx context.Context) error {
			for i := range f.users {
				c, err := f.cursorAtTip(ctx, i, nil)
				if err != nil {
					return err
				}
				r, err := f.pull(ctx, f.users[i].Tokens[0], c, 0)
				if err != nil {
					return err
				}
				if r.HasMore || r.Reset || len(r.Workouts) != 0 {
					return fmt.Errorf("sync-pull-fast: cursor for %s is not at tip (hasMore=%v reset=%v workouts=%d)",
						f.users[i].Username, r.HasMore, r.Reset, len(r.Workouts))
				}
				cursors[i] = r.Cursor
			}
			return nil
		},
		RunFn: func(ctx context.Context, _ int, seq int64) error {
			i := f.userIndex(seq)
			return f.getAndDrain(ctx, f.pullURL(cursors[i], 0), f.users[i].Tokens[0])
		},
	}
}

// SyncPullWorkoutScenario measures the pull a client makes after a friend
// logs a set in an in-progress workout: one workout with its entries and sets.
// Prepare starts fresh workouts (4 sets each) so earlier push scenarios that
// piled sets into the old ones don't change what this measures.
func (f *SyncFixture) SyncPullWorkoutScenario(desc string) Scenario {
	cursors := make([]string, len(f.users))
	return FuncScenario{
		ScenarioName: "sync-pull-workout",
		ScenarioDesc: desc,
		PrepareFn: func(ctx context.Context) error {
			// Each user's latest push is one set in a fresh live workout.
			for i := range f.users {
				if err := f.startLiveWorkout(ctx, i); err != nil {
					return err
				}
				if err := f.pushSets(ctx, i, 0, 1); err != nil {
					return err
				}
			}
			for i := range f.users {
				friend := f.users[(i+1)%len(f.users)].ID
				c, err := f.cursorAtTip(ctx, i, &friend)
				if err != nil {
					return err
				}
				r, err := f.pull(ctx, f.users[i].Tokens[0], c, 0)
				if err != nil {
					return err
				}
				if r.HasMore || r.Reset || len(r.Workouts) != 1 {
					return fmt.Errorf("sync-pull-workout: want exactly 1 changed workout for %s, got %d (hasMore=%v reset=%v)",
						f.users[i].Username, len(r.Workouts), r.HasMore, r.Reset)
				}
				cursors[i] = c
			}
			return nil
		},
		RunFn: func(ctx context.Context, _ int, seq int64) error {
			i := f.userIndex(seq)
			return f.getAndDrain(ctx, f.pullURL(cursors[i], 0), f.users[i].Tokens[0])
		},
	}
}

// SyncPullFirstSyncScenario measures the first page a fresh device pulls.
func (f *SyncFixture) SyncPullFirstSyncScenario(desc string) Scenario {
	return FuncScenario{
		ScenarioName: "sync-pull-first-sync",
		ScenarioDesc: desc,
		PrepareFn: func(ctx context.Context) error {
			r, err := f.pull(ctx, f.users[0].Tokens[0], "", DefaultFirstSyncLimit)
			if err != nil {
				return err
			}
			if !r.HasMore || len(r.Workouts) == 0 {
				return fmt.Errorf("sync-pull-first-sync: expected a full first page (hasMore=%v workouts=%d)", r.HasMore, len(r.Workouts))
			}
			return nil
		},
		RunFn: func(ctx context.Context, _ int, seq int64) error {
			i := f.userIndex(seq)
			return f.getAndDrain(ctx, f.pullURL("", DefaultFirstSyncLimit), f.users[i].Tokens[1])
		},
	}
}

// DefaultFirstSyncLimit is the page size the first-sync scenario asks for.
const DefaultFirstSyncLimit = 1000

// SyncPushSetScenario measures pushes of 1 to 10 completed sets. Worker w
// acts as user w mod 5, like one phone per lifter.
func (f *SyncFixture) SyncPushSetScenario(desc string) Scenario {
	return FuncScenario{
		ScenarioName: "sync-push-set",
		ScenarioDesc: desc,
		RunFn: func(ctx context.Context, workerID int, seq int64) error {
			i := workerID % len(f.users)
			payload, err := f.setLogPayload(i, 1+int(absInt64(seq)%10))
			if err != nil {
				return err
			}
			return f.push(ctx, f.users[i].Tokens[0], payload)
		},
	}
}

// SyncPushImportScenario measures 200-op import batches (new workouts with
// entries and sets).
func (f *SyncFixture) SyncPushImportScenario(desc string) Scenario {
	return &importScenario{f: f, desc: desc}
}

type importScenario struct {
	f    *SyncFixture
	desc string
}

func (s *importScenario) Name() string        { return "sync-push-import" }
func (s *importScenario) Description() string { return s.desc }

func (s *importScenario) RunOne(ctx context.Context, workerID int, _ int64) error {
	i := workerID % len(s.f.users)
	payload, err := s.f.importPayload(s.f.users[i].ID, s.f.seq.Add(1))
	if err != nil {
		return err
	}
	return s.f.push(ctx, s.f.users[i].Tokens[0], payload)
}

func (f *SyncFixture) getAndDrain(ctx context.Context, endpoint, token string) error {
	resp, err := f.get(ctx, endpoint, token)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	return checkAndDrain(resp, http.StatusOK)
}

// LiveFanoutScenario measures the time from sending a push until a friend's
// open /v1/live socket receives the matching "changed" nudge. It must run
// with concurrency 1 so nudges map to exactly one in-flight push.
func (f *SyncFixture) LiveFanoutScenario(desc string) Scenario {
	return &liveFanoutScenario{f: f, desc: desc}
}

type liveFanoutScenario struct {
	f     *SyncFixture
	desc  string
	conns []*websocket.Conn
	inbox []chan uuid.UUID
	stop  context.CancelFunc
	wg    sync.WaitGroup
}

func (s *liveFanoutScenario) Name() string        { return "live-ws-fanout" }
func (s *liveFanoutScenario) Description() string { return s.desc }

// Prepare dials one socket per user. On error it closes whatever it opened,
// because the runner only calls Cleanup after a successful Prepare.
func (s *liveFanoutScenario) Prepare(ctx context.Context) (err error) {
	defer func() {
		if err != nil {
			_ = s.Cleanup(ctx)
		}
	}()
	wsBase := "ws" + strings.TrimPrefix(s.f.baseURL, "http")
	readCtx, cancel := context.WithCancel(context.Background())
	s.stop = cancel
	for _, u := range s.f.users {
		hdr := http.Header{}
		hdr.Set("Authorization", "Bearer "+u.Tokens[1])
		hdr.Set(httpapi.ProtocolHeader, protocolHeaderValue)
		dialCtx, dcancel := context.WithTimeout(ctx, 5*time.Second)
		conn, resp, err := websocket.Dial(dialCtx, wsBase+"/v1/live", &websocket.DialOptions{HTTPHeader: hdr})
		dcancel()
		if resp != nil && resp.Body != nil {
			_ = resp.Body.Close()
		}
		if err != nil {
			return fmt.Errorf("dial /v1/live for %s: %w", u.Username, err)
		}
		s.conns = append(s.conns, conn)
		ch := make(chan uuid.UUID, 256)
		s.inbox = append(s.inbox, ch)
		hello := make(chan error, 1)
		s.wg.Go(func() {
			first := true
			for {
				_, data, err := conn.Read(readCtx)
				if err != nil {
					if first {
						hello <- err
					}
					close(ch)
					return
				}
				var msg struct {
					T     string    `json:"t"`
					Owner uuid.UUID `json:"owner"`
				}
				if json.Unmarshal(data, &msg) != nil {
					continue
				}
				if first && msg.T == "hello" {
					first = false
					hello <- nil
					continue
				}
				if msg.T == "changed" {
					select {
					case ch <- msg.Owner:
					default:
					}
				}
			}
		})
		select {
		case err := <-hello:
			if err != nil {
				return fmt.Errorf("live hello for %s: %w", u.Username, err)
			}
		case <-time.After(5 * time.Second):
			return fmt.Errorf("live hello for %s: timed out", u.Username)
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}

func (s *liveFanoutScenario) RunOne(ctx context.Context, _ int, seq int64) error {
	n := len(s.f.users)
	pusher := s.f.userIndex(seq)
	receiver := (pusher + 1) % n
	owner := s.f.users[pusher].ID
	inbox := s.inbox[receiver]
	// Drop nudges left over from earlier operations. A closed inbox means the
	// socket died; fail instead of spinning on it.
	for drained := false; !drained; {
		select {
		case _, ok := <-inbox:
			if !ok {
				return errors.New("live socket closed")
			}
		default:
			drained = true
		}
	}
	if err := s.f.pushSets(ctx, pusher, 0, 1); err != nil {
		return err
	}
	for {
		select {
		case got, ok := <-inbox:
			if !ok {
				return errors.New("live socket closed")
			}
			if got == owner {
				return nil
			}
		case <-ctx.Done():
			return fmt.Errorf("no changed nudge for %s: %w", owner, ctx.Err())
		}
	}
}

func (s *liveFanoutScenario) Cleanup(context.Context) error {
	for _, c := range s.conns {
		_ = c.Close(websocket.StatusNormalClosure, "bench done")
	}
	if s.stop != nil {
		s.stop()
	}
	s.wg.Wait()
	s.conns, s.inbox, s.stop = nil, nil, nil
	return nil
}

func mustV7() uuid.UUID {
	id, err := uuid.NewV7()
	if err != nil {
		panic(err)
	}
	return id
}
