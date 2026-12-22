package sync

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type cursorWire struct {
	V int              `json:"v"`
	E string           `json:"e"`
	O map[string]int64 `json:"o"`
}

type parsedCursor struct {
	epoch  uuid.UUID
	owners map[uuid.UUID]int64
}

func decodeCursor(raw string) (*parsedCursor, bool) {
	if len(raw) == 0 || len(raw) > MaxCursorBytes {
		return nil, false
	}
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return nil, false
	}
	top, ok := parseJSONObject(b)
	if !ok {
		return nil, false
	}
	rawV, ok := top["v"]
	if !ok {
		return nil, false
	}
	v, ok := parseInt32(rawV, 1, 1)
	if !ok || v != 1 {
		return nil, false
	}
	rawE, ok := top["e"]
	if !ok {
		return nil, false
	}
	epoch, ok := parseJSONUUID(rawE)
	if !ok {
		return nil, false
	}
	rawO, ok := top["o"]
	if !ok {
		return nil, false
	}
	oMap, ok := parseJSONObject(rawO)
	if !ok {
		return nil, false
	}
	owners := make(map[uuid.UUID]int64, len(oMap))
	for k, rawRev := range oMap {
		u, ok := ParseUUIDString(k)
		if !ok {
			return nil, false
		}
		rev, ok := parseNonNegInt64(rawRev)
		if !ok {
			return nil, false
		}
		owners[u] = rev
	}
	return &parsedCursor{epoch: epoch, owners: owners}, true
}

func parseNonNegInt64(raw json.RawMessage) (int64, bool) {
	b := bytes.TrimSpace(raw)
	if len(b) == 0 || b[0] < '0' || b[0] > '9' {
		return 0, false
	}
	if bytes.ContainsAny(b, ".eE") {
		return 0, false
	}
	n, err := strconv.ParseInt(string(b), 10, 64)
	if err != nil || n < 0 {
		return 0, false
	}
	return n, true
}

func encodeCursor(epoch uuid.UUID, owners []Owner, cur map[uuid.UUID]int64) (string, error) {
	o := make(map[string]int64, len(owners))
	for _, ow := range owners {
		if rev := cur[ow.UserID]; rev > 0 {
			o[ow.UserID.String()] = rev
		}
	}
	b, err := json.Marshal(cursorWire{
		V: 1,
		E: epoch.String(),
		O: o,
	})
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

type revWorkout struct {
	rev     int64
	deleted bool
	row     Workout
}

type revCustomExercise struct {
	rev int64
	row CustomExercise
}

type revRoutine struct {
	rev     int64
	deleted bool
	row     Routine
}

type revRoutineFolder struct {
	rev     int64
	deleted bool
	row     RoutineFolder
}

type revBodyWeight struct {
	rev     int64
	deleted bool
	row     BodyWeight
}

type revReaction struct {
	rev int64
	row Reaction
}

type revProfile struct {
	rev int64
	row Profile
}

type ownerChunk struct {
	profile         *revProfile
	workouts        []revWorkout
	customExercises []revCustomExercise
	routines        []revRoutine
	routineFolders  []revRoutineFolder
	bodyWeights     []revBodyWeight
	reactions       []revReaction
}

// Pull fetches visible changes since rawCursor in one REPEATABLE READ read-only
// transaction.
func (s *Service) Pull(ctx context.Context, userID uuid.UUID, rawCursor string, limit int) (PullResponse, error) {
	if limit <= 0 {
		limit = DefaultPullLimit
	}
	if limit > MaxPullLimit {
		limit = MaxPullLimit
	}

	var curParsed *parsedCursor
	reset := false
	if rawCursor != "" {
		var ok bool
		curParsed, ok = decodeCursor(rawCursor)
		if !ok {
			reset = true
		}
	}

	resp := PullResponse{
		Owners:          []Owner{},
		Workouts:        []Workout{},
		CustomExercises: []CustomExercise{},
		Routines:        []Routine{},
		RoutineFolders:  []RoutineFolder{},
		BodyWeights:     []BodyWeight{},
		Reactions:       []Reaction{},
		Deleted:         []Tombstone{},
	}

	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		// Round trip 1: statement_timeout, epoch + serverTime, self display name, friends list, and tips.
		b := &pgx.Batch{}
		b.Queue("SET LOCAL statement_timeout = '5000ms'")
		b.Queue(`SELECT epoch, now() FROM server_meta WHERE id = 1`)
		b.Queue(`SELECT COALESCE(p.display_name, u.username) FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = $1`, userID)
		b.Queue(
			`SELECT f.friend_id, f.created_at, COALESCE(p.display_name, u.username)
			 FROM friendships f
			 JOIN users u ON u.id = f.friend_id
			 LEFT JOIN profiles p ON p.user_id = f.friend_id
			 WHERE f.user_id = $1
			 ORDER BY f.friend_id`, userID)
		b.Queue(
			`SELECT user_id, rev FROM sync_state
			 WHERE user_id = $1 OR user_id IN (SELECT friend_id FROM friendships WHERE user_id = $1)`,
			userID)

		br := tx.SendBatch(ctx, b)
		if _, err := br.Exec(); err != nil {
			_ = br.Close()
			return err
		}

		var epoch uuid.UUID
		var serverTime time.Time
		if err := br.QueryRow().Scan(&epoch, &serverTime); err != nil {
			_ = br.Close()
			return err
		}

		var selfName string
		if err := br.QueryRow().Scan(&selfName); err != nil {
			_ = br.Close()
			return err
		}

		owners := make([]Owner, 0, 8)
		owners = append(owners, Owner{
			UserID:       userID,
			Self:         true,
			DisplayName:  selfName,
			FriendsSince: nil,
		})

		friendRows, err := br.Query()
		if err != nil {
			_ = br.Close()
			return err
		}
		for friendRows.Next() {
			var fid uuid.UUID
			var since time.Time
			var dname string
			if err := friendRows.Scan(&fid, &since, &dname); err != nil {
				friendRows.Close()
				_ = br.Close()
				return err
			}
			ts := Timestamp(since)
			owners = append(owners, Owner{
				UserID:       fid,
				Self:         false,
				DisplayName:  dname,
				FriendsSince: &ts,
			})
		}
		if err := friendRows.Err(); err != nil {
			_ = br.Close()
			return err
		}

		tip := make(map[uuid.UUID]int64, len(owners))
		tipRows, err := br.Query()
		if err != nil {
			_ = br.Close()
			return err
		}
		for tipRows.Next() {
			var uid uuid.UUID
			var rev int64
			if err := tipRows.Scan(&uid, &rev); err != nil {
				tipRows.Close()
				_ = br.Close()
				return err
			}
			tip[uid] = rev
		}
		if err := tipRows.Err(); err != nil {
			_ = br.Close()
			return err
		}
		if err := br.Close(); err != nil {
			return err
		}

		resp.ServerTime = Timestamp(serverTime)
		resp.Owners = owners

		// Build starting cursor per visible owner (dropping non-owners).
		cur := make(map[uuid.UUID]int64, len(owners))
		if !reset && curParsed != nil {
			if curParsed.epoch != epoch {
				reset = true
			} else {
				for _, ow := range owners {
					if r, ok := curParsed.owners[ow.UserID]; ok {
						if r > tip[ow.UserID] {
							reset = true
							break
						}
						cur[ow.UserID] = r
					}
				}
			}
		}
		if reset {
			for k := range cur {
				delete(cur, k)
			}
		}

		// Fast path: every owner already at tip and no reset.
		allAtTip := true
		for _, ow := range owners {
			if cur[ow.UserID] < tip[ow.UserID] {
				allAtTip = false
				break
			}
		}
		if allAtTip {
			enc, err := encodeCursor(epoch, owners, cur)
			if err != nil {
				return err
			}
			resp.Cursor = enc
			resp.HasMore = false
			resp.Reset = reset
			return nil
		}

		// Walk owners in order: self first, then friends sorted by user ID.
		rowCount := 0
		for _, ow := range owners {
			isSelf := ow.Self
			for cur[ow.UserID] < tip[ow.UserID] && rowCount < limit {
				c := cur[ow.UserID]
				chunk, err := queryOwnerChunk(ctx, tx, userID, ow.UserID, isSelf, c, 0)
				if err != nil {
					return err
				}

				cut, hi := findCutRev(chunk)
				var nextCur int64
				if !cut {
					nextCur = tip[ow.UserID]
				} else {
					kept := filterChunkBeforeRev(chunk, hi)
					if chunkTotalRows(kept) > 0 {
						chunk = kept
						nextCur = hi - 1
					} else {
						// One single rev holds more than N rows; fetch the whole rev with no limit.
						chunk, err = queryOwnerChunk(ctx, tx, userID, ow.UserID, isSelf, 0, hi)
						if err != nil {
							return err
						}
						nextCur = hi
					}
				}

				// Append chunk into page response.
				if chunk.profile != nil {
					p := chunk.profile.row
					resp.Profile = &p
					rowCount++
				}

				var liveWorkouts []Workout
				for _, w := range chunk.workouts {
					if w.deleted {
						resp.Deleted = append(resp.Deleted, Tombstone{
							Entity:  EntityWorkout,
							ID:      w.row.ID,
							OwnerID: w.row.OwnerID,
						})
						rowCount++
					} else {
						liveWorkouts = append(liveWorkouts, w.row)
					}
				}
				if len(liveWorkouts) > 0 {
					if err := attachWorkoutChildren(ctx, tx, liveWorkouts, isSelf); err != nil {
						return err
					}
					for _, lw := range liveWorkouts {
						rowCount++ // workout row
						for _, e := range lw.Entries {
							rowCount++ // entry row
							rowCount += len(e.Sets)
						}
					}
					resp.Workouts = append(resp.Workouts, liveWorkouts...)
				}

				for _, ce := range chunk.customExercises {
					resp.CustomExercises = append(resp.CustomExercises, ce.row)
					rowCount++
				}
				for _, rt := range chunk.routines {
					if rt.deleted {
						resp.Deleted = append(resp.Deleted, Tombstone{
							Entity:  EntityRoutine,
							ID:      rt.row.ID,
							OwnerID: rt.row.OwnerID,
						})
					} else {
						resp.Routines = append(resp.Routines, rt.row)
					}
					rowCount++
				}
				for _, rf := range chunk.routineFolders {
					if rf.deleted {
						resp.Deleted = append(resp.Deleted, Tombstone{
							Entity:  EntityRoutineFolder,
							ID:      rf.row.ID,
							OwnerID: rf.row.OwnerID,
						})
					} else {
						resp.RoutineFolders = append(resp.RoutineFolders, rf.row)
					}
					rowCount++
				}
				for _, bw := range chunk.bodyWeights {
					if bw.deleted {
						resp.Deleted = append(resp.Deleted, Tombstone{
							Entity:  EntityBodyWeight,
							ID:      bw.row.ID,
							OwnerID: bw.row.OwnerID,
						})
					} else {
						resp.BodyWeights = append(resp.BodyWeights, bw.row)
					}
					rowCount++
				}
				for _, r := range chunk.reactions {
					resp.Reactions = append(resp.Reactions, r.row)
					rowCount++
				}

				cur[ow.UserID] = nextCur
			}
			if rowCount >= limit {
				break
			}
		}

		hasMore := false
		for _, ow := range owners {
			if cur[ow.UserID] < tip[ow.UserID] {
				hasMore = true
				break
			}
		}

		enc, err := encodeCursor(epoch, owners, cur)
		if err != nil {
			return err
		}
		resp.Cursor = enc
		resp.HasMore = hasMore
		resp.Reset = reset
		return nil
	})
	if err != nil {
		return PullResponse{}, err
	}
	return resp, nil
}

// queryOwnerChunk queries one owner's tables in a single pgx batch.
// When exactRev == 0 it reads rev > afterRev with N+1 limits.
// When exactRev > 0 it reads rev = exactRev with no limit (whole-rev fallback).
func queryOwnerChunk(ctx context.Context, tx pgx.Tx, me, owner uuid.UUID, isSelf bool, afterRev, exactRev int64) (ownerChunk, error) {
	b := &pgx.Batch{}
	var chunk ownerChunk

	if exactRev == 0 {
		b.Queue(
			`SELECT id, owner_id, rev, deleted, updated_at, title, notes, started_at, finished_at, routine_id, source
			 FROM workouts WHERE owner_id = $1 AND rev > $2 ORDER BY rev, id LIMIT $3`,
			owner, afterRev, WorkoutChunkSize+1)
		b.Queue(
			`SELECT id, owner_id, rev, updated_at, name, kind, equipment, primary_muscles, secondary_muscles, archived, sides
			 FROM custom_exercises WHERE owner_id = $1 AND NOT deleted AND rev > $2 ORDER BY rev, id LIMIT $3`,
			owner, afterRev, EntityChunkSize+1)
		if isSelf {
			b.Queue(
				`SELECT user_id, display_name, weight_unit, rev, updated_at
				 FROM profiles WHERE user_id = $1 AND rev > $2`,
				owner, afterRev)
			b.Queue(
				`SELECT id, owner_id, rev, deleted, updated_at, name, folder_id, position, notes, exercises
				 FROM routines WHERE owner_id = $1 AND rev > $2 ORDER BY rev, id LIMIT $3`,
				owner, afterRev, EntityChunkSize+1)
			b.Queue(
				`SELECT id, owner_id, rev, deleted, updated_at, name, position
				 FROM routine_folders WHERE owner_id = $1 AND rev > $2 ORDER BY rev, id LIMIT $3`,
				owner, afterRev, EntityChunkSize+1)
			b.Queue(
				`SELECT id, owner_id, rev, deleted, updated_at, measured_at, weight_g
				 FROM body_weights WHERE owner_id = $1 AND rev > $2 ORDER BY rev, id LIMIT $3`,
				owner, afterRev, EntityChunkSize+1)
			b.Queue(
				`SELECT id, owner_id, target_owner_id, workout_id, set_id, removed, rev, updated_at
				 FROM reactions WHERE owner_id = $1 AND rev > $2 ORDER BY rev, id LIMIT $3`,
				owner, afterRev, EntityChunkSize+1)
		} else {
			b.Queue(
				`SELECT id, owner_id, target_owner_id, workout_id, set_id, removed, rev, updated_at
				 FROM reactions WHERE owner_id = $1 AND target_owner_id = $2 AND rev > $3 ORDER BY rev, id LIMIT $4`,
				owner, me, afterRev, EntityChunkSize+1)
		}
	} else {
		b.Queue(
			`SELECT id, owner_id, rev, deleted, updated_at, title, notes, started_at, finished_at, routine_id, source
			 FROM workouts WHERE owner_id = $1 AND rev = $2 ORDER BY id`,
			owner, exactRev)
		b.Queue(
			`SELECT id, owner_id, rev, updated_at, name, kind, equipment, primary_muscles, secondary_muscles, archived, sides
			 FROM custom_exercises WHERE owner_id = $1 AND NOT deleted AND rev = $2 ORDER BY id`,
			owner, exactRev)
		if isSelf {
			b.Queue(
				`SELECT user_id, display_name, weight_unit, rev, updated_at
				 FROM profiles WHERE user_id = $1 AND rev = $2`,
				owner, exactRev)
			b.Queue(
				`SELECT id, owner_id, rev, deleted, updated_at, name, folder_id, position, notes, exercises
				 FROM routines WHERE owner_id = $1 AND rev = $2 ORDER BY id`,
				owner, exactRev)
			b.Queue(
				`SELECT id, owner_id, rev, deleted, updated_at, name, position
				 FROM routine_folders WHERE owner_id = $1 AND rev = $2 ORDER BY id`,
				owner, exactRev)
			b.Queue(
				`SELECT id, owner_id, rev, deleted, updated_at, measured_at, weight_g
				 FROM body_weights WHERE owner_id = $1 AND rev = $2 ORDER BY id`,
				owner, exactRev)
			b.Queue(
				`SELECT id, owner_id, target_owner_id, workout_id, set_id, removed, rev, updated_at
				 FROM reactions WHERE owner_id = $1 AND rev = $2 ORDER BY id`,
				owner, exactRev)
		} else {
			b.Queue(
				`SELECT id, owner_id, target_owner_id, workout_id, set_id, removed, rev, updated_at
				 FROM reactions WHERE owner_id = $1 AND target_owner_id = $2 AND rev = $3 ORDER BY id`,
				owner, me, exactRev)
		}
	}

	br := tx.SendBatch(ctx, b)

	// 1. Workouts
	if err := scanChunkWorkouts(br, &chunk.workouts); err != nil {
		_ = br.Close()
		return ownerChunk{}, err
	}
	// 2. Custom exercises
	if err := scanChunkCustomExercises(br, &chunk.customExercises); err != nil {
		_ = br.Close()
		return ownerChunk{}, err
	}
	if isSelf {
		// 3. Profile
		var p Profile
		var rev int64
		var updatedAt time.Time
		err := br.QueryRow().Scan(&p.ID, &p.DisplayName, &p.WeightUnit, &rev, &updatedAt)
		if err == nil {
			p.UpdatedAt = Timestamp(updatedAt)
			chunk.profile = &revProfile{rev: rev, row: p}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			_ = br.Close()
			return ownerChunk{}, err
		}
		// 4. Routines
		if err := scanChunkRoutines(br, &chunk.routines); err != nil {
			_ = br.Close()
			return ownerChunk{}, err
		}
		// 5. Routine folders
		if err := scanChunkRoutineFolders(br, &chunk.routineFolders); err != nil {
			_ = br.Close()
			return ownerChunk{}, err
		}
		// 6. Body weights
		if err := scanChunkBodyWeights(br, &chunk.bodyWeights); err != nil {
			_ = br.Close()
			return ownerChunk{}, err
		}
		// 7. Reactions
		if err := scanChunkReactions(br, &chunk.reactions); err != nil {
			_ = br.Close()
			return ownerChunk{}, err
		}
	} else {
		// 3. Friend reactions targeting me
		if err := scanChunkReactions(br, &chunk.reactions); err != nil {
			_ = br.Close()
			return ownerChunk{}, err
		}
	}

	if err := br.Close(); err != nil {
		return ownerChunk{}, err
	}
	return chunk, nil
}

func scanChunkWorkouts(br pgx.BatchResults, dst *[]revWorkout) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rw revWorkout
		var updatedAt, startedAt time.Time
		var finishedAt *time.Time
		if err := rows.Scan(
			&rw.row.ID, &rw.row.OwnerID, &rw.rev, &rw.deleted, &updatedAt,
			&rw.row.Title, &rw.row.Notes, &startedAt, &finishedAt, &rw.row.RoutineID, &rw.row.Source,
		); err != nil {
			rows.Close()
			return err
		}
		rw.row.UpdatedAt = Timestamp(updatedAt)
		rw.row.StartedAt = Timestamp(startedAt)
		rw.row.FinishedAt = tsPtr(finishedAt)
		rw.row.Entries = []ExerciseEntry{}
		*dst = append(*dst, rw)
	}
	return rows.Err()
}

func scanChunkCustomExercises(br pgx.BatchResults, dst *[]revCustomExercise) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rce revCustomExercise
		var updatedAt time.Time
		if err := rows.Scan(
			&rce.row.ID, &rce.row.OwnerID, &rce.rev, &updatedAt,
			&rce.row.Name, &rce.row.Kind, &rce.row.Equipment,
			&rce.row.PrimaryMuscles, &rce.row.SecondaryMuscles, &rce.row.Archived, &rce.row.Sides,
		); err != nil {
			rows.Close()
			return err
		}
		rce.row.UpdatedAt = Timestamp(updatedAt)
		if rce.row.PrimaryMuscles == nil {
			rce.row.PrimaryMuscles = []string{}
		}
		if rce.row.SecondaryMuscles == nil {
			rce.row.SecondaryMuscles = []string{}
		}
		*dst = append(*dst, rce)
	}
	return rows.Err()
}

func scanChunkRoutines(br pgx.BatchResults, dst *[]revRoutine) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rr revRoutine
		var updatedAt time.Time
		var exJSON []byte
		if err := rows.Scan(
			&rr.row.ID, &rr.row.OwnerID, &rr.rev, &rr.deleted, &updatedAt,
			&rr.row.Name, &rr.row.FolderID, &rr.row.Position, &rr.row.Notes, &exJSON,
		); err != nil {
			rows.Close()
			return err
		}
		rr.row.UpdatedAt = Timestamp(updatedAt)
		if !rr.deleted {
			if err := json.Unmarshal(exJSON, &rr.row.Exercises); err != nil {
				rows.Close()
				return err
			}
			if rr.row.Exercises == nil {
				rr.row.Exercises = []RoutineExercise{}
			}
		}
		*dst = append(*dst, rr)
	}
	return rows.Err()
}

func scanChunkRoutineFolders(br pgx.BatchResults, dst *[]revRoutineFolder) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rf revRoutineFolder
		var updatedAt time.Time
		if err := rows.Scan(
			&rf.row.ID, &rf.row.OwnerID, &rf.rev, &rf.deleted, &updatedAt,
			&rf.row.Name, &rf.row.Position,
		); err != nil {
			rows.Close()
			return err
		}
		rf.row.UpdatedAt = Timestamp(updatedAt)
		*dst = append(*dst, rf)
	}
	return rows.Err()
}

func scanChunkBodyWeights(br pgx.BatchResults, dst *[]revBodyWeight) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var bw revBodyWeight
		var updatedAt, measuredAt time.Time
		if err := rows.Scan(
			&bw.row.ID, &bw.row.OwnerID, &bw.rev, &bw.deleted, &updatedAt,
			&measuredAt, &bw.row.WeightG,
		); err != nil {
			rows.Close()
			return err
		}
		bw.row.UpdatedAt = Timestamp(updatedAt)
		bw.row.MeasuredAt = Timestamp(measuredAt)
		*dst = append(*dst, bw)
	}
	return rows.Err()
}

func scanChunkReactions(br pgx.BatchResults, dst *[]revReaction) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rr revReaction
		var updatedAt time.Time
		if err := rows.Scan(
			&rr.row.ID, &rr.row.OwnerID, &rr.row.TargetOwnerID,
			&rr.row.WorkoutID, &rr.row.SetID, &rr.row.Removed,
			&rr.rev, &updatedAt,
		); err != nil {
			rows.Close()
			return err
		}
		rr.row.UpdatedAt = Timestamp(updatedAt)
		*dst = append(*dst, rr)
	}
	return rows.Err()
}

// findCutRev checks whether any query in chunk hit its N+1 limit and returns
// the smallest last rev among all cut queries.
func findCutRev(c ownerChunk) (cut bool, hi int64) {
	check := func(rev int64) {
		if !cut || rev < hi {
			cut = true
			hi = rev
		}
	}
	if len(c.workouts) > WorkoutChunkSize {
		check(c.workouts[len(c.workouts)-1].rev)
	}
	if len(c.customExercises) > EntityChunkSize {
		check(c.customExercises[len(c.customExercises)-1].rev)
	}
	if len(c.routines) > EntityChunkSize {
		check(c.routines[len(c.routines)-1].rev)
	}
	if len(c.routineFolders) > EntityChunkSize {
		check(c.routineFolders[len(c.routineFolders)-1].rev)
	}
	if len(c.bodyWeights) > EntityChunkSize {
		check(c.bodyWeights[len(c.bodyWeights)-1].rev)
	}
	if len(c.reactions) > EntityChunkSize {
		check(c.reactions[len(c.reactions)-1].rev)
	}
	return cut, hi
}

func filterChunkBeforeRev(c ownerChunk, hi int64) ownerChunk {
	var out ownerChunk
	if c.profile != nil && c.profile.rev < hi {
		out.profile = c.profile
	}
	for _, x := range c.workouts {
		if x.rev < hi {
			out.workouts = append(out.workouts, x)
		}
	}
	for _, x := range c.customExercises {
		if x.rev < hi {
			out.customExercises = append(out.customExercises, x)
		}
	}
	for _, x := range c.routines {
		if x.rev < hi {
			out.routines = append(out.routines, x)
		}
	}
	for _, x := range c.routineFolders {
		if x.rev < hi {
			out.routineFolders = append(out.routineFolders, x)
		}
	}
	for _, x := range c.bodyWeights {
		if x.rev < hi {
			out.bodyWeights = append(out.bodyWeights, x)
		}
	}
	for _, x := range c.reactions {
		if x.rev < hi {
			out.reactions = append(out.reactions, x)
		}
	}
	return out
}

func chunkTotalRows(c ownerChunk) int {
	n := len(c.workouts) + len(c.customExercises) + len(c.routines) + len(c.routineFolders) + len(c.bodyWeights) + len(c.reactions)
	if c.profile != nil {
		n++
	}
	return n
}

// attachWorkoutChildren loads live entries and sets for workouts in one pgx batch.
// For friends (isSelf == false), only completed sets are loaded and entries with
// no completed sets are dropped.
func attachWorkoutChildren(ctx context.Context, tx pgx.Tx, workouts []Workout, isSelf bool) error {
	if len(workouts) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, len(workouts))
	byID := make(map[uuid.UUID]int, len(workouts))
	for i := range workouts {
		ids[i] = workouts[i].ID
		byID[workouts[i].ID] = i
		workouts[i].Entries = []ExerciseEntry{}
	}

	b := &pgx.Batch{}
	b.Queue(
		`SELECT id, workout_id, exercise_id, position, superset_group, rest_seconds, sides, notes
		 FROM exercise_entries
		 WHERE workout_id = ANY($1) AND NOT deleted
		 ORDER BY position, id`, ids)
	if isSelf {
		b.Queue(
			`SELECT id, workout_id, entry_id, position, type, weight_g, reps, duration_s, distance_m, rpe, completed_at, pr_kinds
			 FROM sets
			 WHERE workout_id = ANY($1) AND NOT deleted
			 ORDER BY position, id`, ids)
	} else {
		b.Queue(
			`SELECT id, workout_id, entry_id, position, type, weight_g, reps, duration_s, distance_m, rpe, completed_at, pr_kinds
			 FROM sets
			 WHERE workout_id = ANY($1) AND NOT deleted AND completed_at IS NOT NULL
			 ORDER BY position, id`, ids)
	}

	br := tx.SendBatch(ctx, b)

	type entryRow struct {
		workoutID uuid.UUID
		entry     ExerciseEntry
	}
	entryRows, err := br.Query()
	if err != nil {
		_ = br.Close()
		return err
	}
	var entries []entryRow
	for entryRows.Next() {
		var er entryRow
		if err := entryRows.Scan(
			&er.entry.ID, &er.workoutID, &er.entry.ExerciseID, &er.entry.Position,
			&er.entry.SupersetGroup, &er.entry.RestSeconds, &er.entry.Sides, &er.entry.Notes,
		); err != nil {
			entryRows.Close()
			_ = br.Close()
			return err
		}
		er.entry.Sets = []Set{}
		entries = append(entries, er)
	}
	if err := entryRows.Err(); err != nil {
		_ = br.Close()
		return err
	}

	setsByEntry := make(map[uuid.UUID][]Set, len(entries))
	setRows, err := br.Query()
	if err != nil {
		_ = br.Close()
		return err
	}
	for setRows.Next() {
		var s Set
		var wid, eid uuid.UUID
		var completedAt *time.Time
		if err := setRows.Scan(
			&s.ID, &wid, &eid, &s.Position, &s.Type,
			&s.WeightG, &s.Reps, &s.DurationS, &s.DistanceM, &s.RPE,
			&completedAt, &s.PRKinds,
		); err != nil {
			setRows.Close()
			_ = br.Close()
			return err
		}
		s.CompletedAt = tsPtr(completedAt)
		if s.PRKinds == nil {
			s.PRKinds = []string{}
		}
		setsByEntry[eid] = append(setsByEntry[eid], s)
	}
	if err := setRows.Err(); err != nil {
		_ = br.Close()
		return err
	}
	if err := br.Close(); err != nil {
		return err
	}

	for i := range entries {
		er := &entries[i]
		if ss := setsByEntry[er.entry.ID]; len(ss) > 0 {
			er.entry.Sets = ss
		}
		if !isSelf && len(er.entry.Sets) == 0 {
			continue
		}
		if idx, ok := byID[er.workoutID]; ok {
			workouts[idx].Entries = append(workouts[idx].Entries, er.entry)
		}
	}
	return nil
}
