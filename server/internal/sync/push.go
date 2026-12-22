package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type parsedOp struct {
	raw        RawOp
	tooLarge   bool
	shapeErr   string
	entity     string
	kind       string
	id         uuid.UUID
	fields     map[string]json.RawMessage
	refWorkout *uuid.UUID
	refEntry   *uuid.UUID
	refSet     *uuid.UUID
}

type appliedRecord struct {
	status        string
	code          string
	deletedEntity string
	deletedID     *uuid.UUID
	message       string
}

type workoutState struct {
	id      uuid.UUID
	ownerID uuid.UUID
	deleted bool
	source  string
}

type entryState struct {
	id        uuid.UUID
	ownerID   uuid.UUID
	workoutID uuid.UUID
	deleted   bool
}

type setState struct {
	id          uuid.UUID
	ownerID     uuid.UUID
	workoutID   uuid.UUID
	entryID     uuid.UUID
	deleted     bool
	completedAt *time.Time
}

type customExerciseState struct {
	id      uuid.UUID
	ownerID uuid.UUID
	deleted bool
	kind    string
}

type simpleRowState struct {
	id      uuid.UUID
	ownerID uuid.UUID
	deleted bool
}

type reactionState struct {
	id            uuid.UUID
	ownerID       uuid.UUID
	targetOwnerID uuid.UUID
	workoutID     uuid.UUID
	setID         uuid.UUID
	removed       bool
}

type pushState struct {
	applied         map[uuid.UUID]appliedRecord
	friends         map[uuid.UUID]struct{}
	profileExists   bool
	workouts        map[uuid.UUID]*workoutState
	entries         map[uuid.UUID]*entryState
	sets            map[uuid.UUID]*setState
	customExercises map[uuid.UUID]*customExerciseState
	routines        map[uuid.UUID]*simpleRowState
	routineFolders  map[uuid.UUID]*simpleRowState
	bodyWeights     map[uuid.UUID]*simpleRowState
	reactions       map[uuid.UUID]*reactionState
}

func newPushState() *pushState {
	return &pushState{
		applied:         make(map[uuid.UUID]appliedRecord),
		friends:         make(map[uuid.UUID]struct{}),
		workouts:        make(map[uuid.UUID]*workoutState),
		entries:         make(map[uuid.UUID]*entryState),
		sets:            make(map[uuid.UUID]*setState),
		customExercises: make(map[uuid.UUID]*customExerciseState),
		routines:        make(map[uuid.UUID]*simpleRowState),
		routineFolders:  make(map[uuid.UUID]*simpleRowState),
		bodyWeights:     make(map[uuid.UUID]*simpleRowState),
		reactions:       make(map[uuid.UUID]*reactionState),
	}
}

// Push applies a batch of operations for userID in one READ COMMITTED
// transaction, serialized per user via sync_state FOR UPDATE.
func (s *Service) Push(ctx context.Context, userID, deviceID uuid.UUID, rawOps []RawOp) (PushResponse, error) {
	if len(rawOps) == 0 {
		var rev int64
		err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{
			IsoLevel:   pgx.ReadCommitted,
			AccessMode: pgx.ReadOnly,
		}, func(tx pgx.Tx) error {
			if err := setLocalStatementTimeout(ctx, tx); err != nil {
				return err
			}
			err := tx.QueryRow(ctx, `SELECT rev FROM sync_state WHERE user_id = $1`, userID).Scan(&rev)
			if errors.Is(err, pgx.ErrNoRows) {
				rev = 0
				return nil
			}
			return err
		})
		if err != nil {
			return PushResponse{}, err
		}
		return PushResponse{Rev: rev, Results: []OpResult{}}, nil
	}

	parsed := make([]parsedOp, len(rawOps))
	for i, op := range rawOps {
		parsed[i] = parseOpShape(op)
	}

	var resp PushResponse
	var anyApplied bool
	var activity *activityLog

	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(tx pgx.Tx) error {
		// Round trip 1: statement_timeout, sync_state ensure + FOR UPDATE lock,
		// then applied_ops, friendships (if needed) and every referenced row.
		// Statements in a pipeline run in order, so the loads run with the
		// per-user lock already held, exactly as if sent separately.
		state, currentRev, err := loadPushState(ctx, tx, userID, parsed)
		if err != nil {
			return err
		}

		if s.activity != nil {
			activity = newActivityLog(state)
		}

		now := s.now().UTC().Truncate(time.Millisecond)
		results := make([]OpResult, len(parsed))
		rejectedIndices := make([]int, 0)
		writeBatch := &pgx.Batch{}
		touchedWorkouts := make(map[uuid.UUID]struct{})
		newRev := currentRev
		revBumped := false

		takeRev := func() int64 {
			if !revBumped {
				revBumped = true
				newRev = currentRev + 1
				writeBatch.Queue(`UPDATE sync_state SET rev = $1 WHERE user_id = $2`, newRev, userID)
			}
			return newRev
		}

		for i := range parsed {
			op := &parsed[i]
			// 3.1 Idempotency check (includes earlier ops in this same batch).
			if prev, ok := state.applied[op.raw.OpID]; ok {
				if prev.status == "applied" {
					results[i] = OpResult{OpID: op.raw.OpID, Status: "duplicate"}
				} else {
					results[i] = OpResult{
						OpID:          op.raw.OpID,
						Status:        "rejected",
						Code:          prev.code,
						DeletedEntity: prev.deletedEntity,
						DeletedID:     prev.deletedID,
						Message:       prev.message,
					}
					rejectedIndices = append(rejectedIndices, i)
				}
				continue
			}

			// 3.2 - 3.4 Validate and queue writes.
			res, err := applyOp(userID, op, state, takeRev, now, writeBatch, touchedWorkouts)
			if err != nil {
				return err
			}
			results[i] = res

			// 3.5 Record in applied_ops and in-memory map for intra-batch duplicate detection.
			if res.Status == "applied" {
				anyApplied = true
				activity.add(userID, op, state, now)
				state.applied[op.raw.OpID] = appliedRecord{status: "applied"}
				writeBatch.Queue(
					`INSERT INTO applied_ops (user_id, op_id, status, rev) VALUES ($1, $2, 'applied', $3) ON CONFLICT (user_id, op_id) DO NOTHING`,
					userID, op.raw.OpID, newRev)
			} else {
				state.applied[op.raw.OpID] = appliedRecord{
					status:        "rejected",
					code:          res.Code,
					deletedEntity: res.DeletedEntity,
					deletedID:     res.DeletedID,
					message:       res.Message,
				}
				rejectedIndices = append(rejectedIndices, i)
				var delEntity *string
				if res.DeletedEntity != "" {
					delEntity = &res.DeletedEntity
				}
				writeBatch.Queue(
					`INSERT INTO applied_ops (user_id, op_id, status, code, deleted_entity, deleted_id, message, rev)
					 VALUES ($1, $2, 'rejected', $3, $4, $5, $6, NULL)
					 ON CONFLICT (user_id, op_id) DO NOTHING`,
					userID, op.raw.OpID, res.Code, delEntity, res.DeletedID, res.Message)
			}
		}

		// Bump rev/updated_at once per workout whose entries or sets changed.
		if revBumped {
			for wid := range touchedWorkouts {
				if w, ok := state.workouts[wid]; ok && w.deleted {
					continue
				}
				writeBatch.Queue(`UPDATE workouts SET rev = $1, updated_at = $2 WHERE id = $3`, newRev, now, wid)
			}
		}

		// Round trip 2: execute all writes.
		if writeBatch.Len() > 0 {
			br := tx.SendBatch(ctx, writeBatch)
			for range writeBatch.Len() {
				if _, err := br.Exec(); err != nil {
					_ = br.Close()
					return err
				}
			}
			if err := br.Close(); err != nil {
				return err
			}
		}

		// Load fresh `current` payloads for rejected ops after all writes,
		// caching lookups so many rejections on the same row or deleted workout
		// don't repeat queries.
		if len(rejectedIndices) > 0 {
			cache := newCurrentCache()
			for _, idx := range rejectedIndices {
				cur, err := loadCurrentForRejection(ctx, tx, userID, &parsed[idx], &results[idx], cache)
				if err != nil {
					return err
				}
				results[idx].Current = cur
			}
		}

		resp = PushResponse{Rev: newRev, Results: results}
		return nil
	})
	if err != nil {
		return PushResponse{}, err
	}

	if anyApplied && s.notifier != nil {
		s.notifier.NotifyPush(userID, deviceID)
	}
	if activity != nil && len(activity.list) > 0 {
		s.activity.RecordActivity(activity.list)
	}
	return resp, nil
}

func parseOpShape(raw RawOp) parsedOp {
	p := parsedOp{raw: raw}
	if raw.HasFld && len(raw.Fields) > MaxFieldsBytes {
		p.tooLarge = true
		return p
	}
	entity, ok := parseJSONString(raw.Entity)
	if !ok || !isValidEntity(entity) {
		p.shapeErr = "unknown or invalid entity"
		return p
	}
	p.entity = entity

	kind, ok := parseJSONString(raw.Kind)
	if !ok || (kind != KindUpsert && kind != KindDelete) {
		p.shapeErr = "kind must be \"upsert\" or \"delete\""
		return p
	}
	p.kind = kind

	id, ok := parseJSONUUID(raw.ID)
	if !ok {
		p.shapeErr = "id must be a UUID"
		return p
	}
	p.id = id

	if kind == KindDelete {
		if !isDeletableEntity(entity) {
			p.shapeErr = fmt.Sprintf("%s cannot be deleted", entity)
			return p
		}
		if raw.HasFld && !isJSONNull(raw.Fields) {
			p.shapeErr = "fields must be omitted for delete"
			return p
		}
		return p
	}

	if !raw.HasFld {
		p.shapeErr = "fields is required for upsert"
		return p
	}
	fields, ok := parseJSONObject(raw.Fields)
	if !ok {
		p.shapeErr = "fields must be a JSON object"
		return p
	}
	p.fields = fields

	// Parent UUID shape checks (Order 2).
	switch entity {
	case EntityExerciseEntry:
		if v, exists := fields["workoutId"]; exists {
			u, ok := parseJSONUUID(v)
			if !ok {
				p.shapeErr = "workoutId must be a UUID"
				return p
			}
			p.refWorkout = &u
		}
	case EntitySet:
		if v, exists := fields["workoutId"]; exists {
			u, ok := parseJSONUUID(v)
			if !ok {
				p.shapeErr = "workoutId must be a UUID"
				return p
			}
			p.refWorkout = &u
		}
		if v, exists := fields["entryId"]; exists {
			u, ok := parseJSONUUID(v)
			if !ok {
				p.shapeErr = "entryId must be a UUID"
				return p
			}
			p.refEntry = &u
		}
	case EntityReaction:
		if v, exists := fields["workoutId"]; exists {
			u, ok := parseJSONUUID(v)
			if !ok {
				p.shapeErr = "workoutId must be a UUID"
				return p
			}
			p.refWorkout = &u
		}
		if v, exists := fields["setId"]; exists {
			u, ok := parseJSONUUID(v)
			if !ok {
				p.shapeErr = "setId must be a UUID"
				return p
			}
			p.refSet = &u
		}
	}
	return p
}

// loadPushState locks userID's sync_state row and loads everything the ops
// reference, in one pipelined batch. It returns the locked rev.
func loadPushState(ctx context.Context, tx pgx.Tx, userID uuid.UUID, ops []parsedOp) (*pushState, int64, error) {
	state := newPushState()

	opIDs := make([]uuid.UUID, 0, len(ops))
	workoutIDSet := make(map[uuid.UUID]struct{})
	entryIDSet := make(map[uuid.UUID]struct{})
	setIDSet := make(map[uuid.UUID]struct{})
	customExIDSet := make(map[uuid.UUID]struct{})
	routineIDSet := make(map[uuid.UUID]struct{})
	folderIDSet := make(map[uuid.UUID]struct{})
	bwIDSet := make(map[uuid.UUID]struct{})
	reactionIDSet := make(map[uuid.UUID]struct{})
	needProfile := false
	needFriends := false

	for i := range ops {
		op := &ops[i]
		opIDs = append(opIDs, op.raw.OpID)
		if op.tooLarge || op.shapeErr != "" {
			continue
		}
		switch op.entity {
		case EntityProfile:
			needProfile = true
		case EntityWorkout:
			workoutIDSet[op.id] = struct{}{}
		case EntityExerciseEntry:
			entryIDSet[op.id] = struct{}{}
			if op.refWorkout != nil {
				workoutIDSet[*op.refWorkout] = struct{}{}
			}
		case EntitySet:
			setIDSet[op.id] = struct{}{}
			if op.refWorkout != nil {
				workoutIDSet[*op.refWorkout] = struct{}{}
			}
			if op.refEntry != nil {
				entryIDSet[*op.refEntry] = struct{}{}
			}
		case EntityCustomExercise:
			customExIDSet[op.id] = struct{}{}
		case EntityRoutine:
			routineIDSet[op.id] = struct{}{}
		case EntityRoutineFolder:
			folderIDSet[op.id] = struct{}{}
		case EntityBodyWeight:
			bwIDSet[op.id] = struct{}{}
		case EntityReaction:
			needFriends = true
			reactionIDSet[op.id] = struct{}{}
			if op.refWorkout != nil {
				workoutIDSet[*op.refWorkout] = struct{}{}
			}
			if op.refSet != nil {
				setIDSet[*op.refSet] = struct{}{}
			}
		}
	}

	b := &pgx.Batch{}
	b.Queue("SET LOCAL statement_timeout = '5000ms'")
	b.Queue(`INSERT INTO sync_state (user_id, rev) VALUES ($1, 0) ON CONFLICT (user_id) DO NOTHING`, userID)
	b.Queue(`SELECT rev FROM sync_state WHERE user_id = $1 FOR UPDATE`, userID)
	type step int
	const (
		stepApplied step = iota
		stepFriends
		stepProfile
		stepWorkouts
		stepEntries
		stepSets
		stepCustomEx
		stepRoutines
		stepFolders
		stepBodyWeights
		stepReactions
	)
	var steps []step

	b.Queue(
		`SELECT op_id, status, code, deleted_entity, deleted_id, message
		 FROM applied_ops WHERE user_id = $1 AND op_id = ANY($2)`,
		userID, uuidSlice(opIDs))
	steps = append(steps, stepApplied)

	if needFriends {
		b.Queue(`SELECT friend_id FROM friendships WHERE user_id = $1`, userID)
		steps = append(steps, stepFriends)
	}
	if needProfile {
		b.Queue(`SELECT 1 FROM profiles WHERE user_id = $1`, userID)
		steps = append(steps, stepProfile)
	}
	if len(workoutIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, deleted, source FROM workouts WHERE id = ANY($1)`, setToSlice(workoutIDSet))
		steps = append(steps, stepWorkouts)
	}
	if len(entryIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, workout_id, deleted FROM exercise_entries WHERE id = ANY($1)`, setToSlice(entryIDSet))
		steps = append(steps, stepEntries)
	}
	if len(setIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, workout_id, entry_id, deleted, completed_at FROM sets WHERE id = ANY($1)`, setToSlice(setIDSet))
		steps = append(steps, stepSets)
	}
	if len(customExIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, deleted, kind FROM custom_exercises WHERE id = ANY($1)`, setToSlice(customExIDSet))
		steps = append(steps, stepCustomEx)
	}
	if len(routineIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, deleted FROM routines WHERE id = ANY($1)`, setToSlice(routineIDSet))
		steps = append(steps, stepRoutines)
	}
	if len(folderIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, deleted FROM routine_folders WHERE id = ANY($1)`, setToSlice(folderIDSet))
		steps = append(steps, stepFolders)
	}
	if len(bwIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, deleted FROM body_weights WHERE id = ANY($1)`, setToSlice(bwIDSet))
		steps = append(steps, stepBodyWeights)
	}
	if len(reactionIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, target_owner_id, workout_id, set_id, removed FROM reactions WHERE id = ANY($1)`, setToSlice(reactionIDSet))
		steps = append(steps, stepReactions)
	}

	br := tx.SendBatch(ctx, b)
	for range 2 {
		if _, err := br.Exec(); err != nil {
			_ = br.Close()
			return nil, 0, err
		}
	}
	var currentRev int64
	if err := br.QueryRow().Scan(&currentRev); err != nil {
		_ = br.Close()
		return nil, 0, err
	}
	for _, st := range steps {
		switch st {
		case stepApplied:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, 0, err
			}
			for rows.Next() {
				var opID uuid.UUID
				var status string
				var code, delEnt, msg *string
				var delID *uuid.UUID
				if err := rows.Scan(&opID, &status, &code, &delEnt, &delID, &msg); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, 0, err
				}
				rec := appliedRecord{status: status, deletedID: delID}
				if code != nil {
					rec.code = *code
				}
				if delEnt != nil {
					rec.deletedEntity = *delEnt
				}
				if msg != nil {
					rec.message = *msg
				}
				state.applied[opID] = rec
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepFriends:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, 0, err
			}
			for rows.Next() {
				var fid uuid.UUID
				if err := rows.Scan(&fid); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, 0, err
				}
				state.friends[fid] = struct{}{}
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepProfile:
			var one int
			err := br.QueryRow().Scan(&one)
			if err == nil {
				state.profileExists = true
			} else if !errors.Is(err, pgx.ErrNoRows) {
				_ = br.Close()
				return nil, 0, err
			}
		case stepWorkouts:
			if err := scanWorkoutsState(br, state.workouts); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepEntries:
			if err := scanEntriesState(br, state.entries); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepSets:
			if err := scanSetsState(br, state.sets); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepCustomEx:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, 0, err
			}
			for rows.Next() {
				var r customExerciseState
				if err := rows.Scan(&r.id, &r.ownerID, &r.deleted, &r.kind); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, 0, err
				}
				state.customExercises[r.id] = &r
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepRoutines:
			if err := scanSimpleState(br, state.routines); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepFolders:
			if err := scanSimpleState(br, state.routineFolders); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepBodyWeights:
			if err := scanSimpleState(br, state.bodyWeights); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		case stepReactions:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, 0, err
			}
			for rows.Next() {
				var r reactionState
				if err := rows.Scan(&r.id, &r.ownerID, &r.targetOwnerID, &r.workoutID, &r.setID, &r.removed); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, 0, err
				}
				state.reactions[r.id] = &r
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, 0, err
			}
		}
	}
	if err := br.Close(); err != nil {
		return nil, 0, err
	}

	// Follow-up load for parents discovered through existing children (e.g. set/entry/reaction patches without workoutId).
	missingWorkouts := make(map[uuid.UUID]struct{})
	missingEntries := make(map[uuid.UUID]struct{})
	missingSets := make(map[uuid.UUID]struct{})

	for _, e := range state.entries {
		if _, ok := state.workouts[e.workoutID]; !ok {
			missingWorkouts[e.workoutID] = struct{}{}
		}
	}
	for _, s := range state.sets {
		if _, ok := state.workouts[s.workoutID]; !ok {
			missingWorkouts[s.workoutID] = struct{}{}
		}
		if _, ok := state.entries[s.entryID]; !ok {
			missingEntries[s.entryID] = struct{}{}
		}
	}
	for _, r := range state.reactions {
		if _, ok := state.workouts[r.workoutID]; !ok {
			missingWorkouts[r.workoutID] = struct{}{}
		}
		if _, ok := state.sets[r.setID]; !ok {
			missingSets[r.setID] = struct{}{}
		}
	}

	if len(missingWorkouts) > 0 || len(missingEntries) > 0 || len(missingSets) > 0 {
		fb := &pgx.Batch{}
		var fSteps []step
		if len(missingWorkouts) > 0 {
			fb.Queue(`SELECT id, owner_id, deleted, source FROM workouts WHERE id = ANY($1)`, setToSlice(missingWorkouts))
			fSteps = append(fSteps, stepWorkouts)
		}
		if len(missingEntries) > 0 {
			fb.Queue(`SELECT id, owner_id, workout_id, deleted FROM exercise_entries WHERE id = ANY($1)`, setToSlice(missingEntries))
			fSteps = append(fSteps, stepEntries)
		}
		if len(missingSets) > 0 {
			fb.Queue(`SELECT id, owner_id, workout_id, entry_id, deleted, completed_at FROM sets WHERE id = ANY($1)`, setToSlice(missingSets))
			fSteps = append(fSteps, stepSets)
		}
		fbr := tx.SendBatch(ctx, fb)
		for _, st := range fSteps {
			var err error
			switch st {
			case stepWorkouts:
				err = scanWorkoutsState(fbr, state.workouts)
			case stepEntries:
				err = scanEntriesState(fbr, state.entries)
			case stepSets:
				err = scanSetsState(fbr, state.sets)
			}
			if err != nil {
				_ = fbr.Close()
				return nil, 0, err
			}
		}
		if err := fbr.Close(); err != nil {
			return nil, 0, err
		}
	}

	return state, currentRev, nil
}

func scanWorkoutsState(br pgx.BatchResults, dst map[uuid.UUID]*workoutState) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var w workoutState
		if err := rows.Scan(&w.id, &w.ownerID, &w.deleted, &w.source); err != nil {
			rows.Close()
			return err
		}
		dst[w.id] = &w
	}
	return rows.Err()
}

func scanEntriesState(br pgx.BatchResults, dst map[uuid.UUID]*entryState) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var e entryState
		if err := rows.Scan(&e.id, &e.ownerID, &e.workoutID, &e.deleted); err != nil {
			rows.Close()
			return err
		}
		dst[e.id] = &e
	}
	return rows.Err()
}

func scanSetsState(br pgx.BatchResults, dst map[uuid.UUID]*setState) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var s setState
		if err := rows.Scan(&s.id, &s.ownerID, &s.workoutID, &s.entryID, &s.deleted, &s.completedAt); err != nil {
			rows.Close()
			return err
		}
		dst[s.id] = &s
	}
	return rows.Err()
}

func scanSimpleState(br pgx.BatchResults, dst map[uuid.UUID]*simpleRowState) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var r simpleRowState
		if err := rows.Scan(&r.id, &r.ownerID, &r.deleted); err != nil {
			rows.Close()
			return err
		}
		dst[r.id] = &r
	}
	return rows.Err()
}

func reject(opID uuid.UUID, code, msg string) OpResult {
	return OpResult{OpID: opID, Status: "rejected", Code: code, Message: msg}
}

func rejectDeleted(opID uuid.UUID, entity string, id uuid.UUID) OpResult {
	idCopy := id
	return OpResult{
		OpID:          opID,
		Status:        "rejected",
		Code:          "deleted",
		DeletedEntity: entity,
		DeletedID:     &idCopy,
		Message:       fmt.Sprintf("%s %s is deleted", entity, id),
	}
}

func applyOp(
	userID uuid.UUID,
	op *parsedOp,
	state *pushState,
	takeRev func() int64,
	now time.Time,
	batch *pgx.Batch,
	touchedWorkouts map[uuid.UUID]struct{},
) (OpResult, error) {
	// Order 1: too_large.
	if op.tooLarge {
		return reject(op.raw.OpID, "too_large", "fields exceeds 16 KiB"), nil
	}
	// Order 2: shape invalid.
	if op.shapeErr != "" {
		return reject(op.raw.OpID, "invalid", op.shapeErr), nil
	}

	if op.kind == KindDelete {
		return applyDelete(userID, op, state, takeRev, now, batch, touchedWorkouts), nil
	}

	switch op.entity {
	case EntityProfile:
		return applyProfileUpsert(userID, op, state, takeRev, now, batch), nil
	case EntityWorkout:
		return applyWorkoutUpsert(userID, op, state, takeRev, now, batch), nil
	case EntityExerciseEntry:
		return applyEntryUpsert(userID, op, state, takeRev, now, batch, touchedWorkouts), nil
	case EntitySet:
		return applySetUpsert(userID, op, state, takeRev, now, batch, touchedWorkouts), nil
	case EntityCustomExercise:
		return applyCustomExerciseUpsert(userID, op, state, takeRev, now, batch), nil
	case EntityRoutine:
		return applyRoutineUpsert(userID, op, state, takeRev, now, batch), nil
	case EntityRoutineFolder:
		return applyRoutineFolderUpsert(userID, op, state, takeRev, now, batch), nil
	case EntityBodyWeight:
		return applyBodyWeightUpsert(userID, op, state, takeRev, now, batch), nil
	case EntityReaction:
		return applyReactionUpsert(userID, op, state, takeRev, now, batch), nil
	default:
		return reject(op.raw.OpID, "invalid", "unknown entity"), nil
	}
}

func applyDelete(
	userID uuid.UUID,
	op *parsedOp,
	state *pushState,
	takeRev func() int64,
	now time.Time,
	batch *pgx.Batch,
	touchedWorkouts map[uuid.UUID]struct{},
) OpResult {
	switch op.entity {
	case EntityWorkout:
		w, ok := state.workouts[op.id]
		if ok && w.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "workout belongs to another user")
		}
		rev := takeRev()
		if !ok || w.deleted {
			return OpResult{OpID: op.raw.OpID, Status: "applied"}
		}
		w.deleted = true
		for _, e := range state.entries {
			if e.workoutID == op.id {
				e.deleted = true
			}
		}
		for _, s := range state.sets {
			if s.workoutID == op.id {
				s.deleted = true
			}
		}
		batch.Queue(`UPDATE workouts SET deleted = true, rev = $1, updated_at = $2 WHERE id = $3`, rev, now, op.id)
		batch.Queue(`UPDATE exercise_entries SET deleted = true, updated_at = $1 WHERE workout_id = $2 AND NOT deleted`, now, op.id)
		batch.Queue(`UPDATE sets SET deleted = true, updated_at = $1 WHERE workout_id = $2 AND NOT deleted`, now, op.id)
		return OpResult{OpID: op.raw.OpID, Status: "applied"}

	case EntityExerciseEntry:
		e, ok := state.entries[op.id]
		if ok && e.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "exerciseEntry belongs to another user")
		}
		_ = takeRev()
		if !ok || e.deleted {
			return OpResult{OpID: op.raw.OpID, Status: "applied"}
		}
		e.deleted = true
		for _, s := range state.sets {
			if s.entryID == op.id {
				s.deleted = true
			}
		}
		batch.Queue(`UPDATE exercise_entries SET deleted = true, updated_at = $1 WHERE id = $2`, now, op.id)
		batch.Queue(`UPDATE sets SET deleted = true, updated_at = $1 WHERE workout_id = $2 AND entry_id = $3 AND NOT deleted`, now, e.workoutID, op.id)
		touchedWorkouts[e.workoutID] = struct{}{}
		return OpResult{OpID: op.raw.OpID, Status: "applied"}

	case EntitySet:
		s, ok := state.sets[op.id]
		if ok && s.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "set belongs to another user")
		}
		_ = takeRev()
		if !ok || s.deleted {
			return OpResult{OpID: op.raw.OpID, Status: "applied"}
		}
		s.deleted = true
		batch.Queue(`UPDATE sets SET deleted = true, updated_at = $1 WHERE id = $2`, now, op.id)
		touchedWorkouts[s.workoutID] = struct{}{}
		return OpResult{OpID: op.raw.OpID, Status: "applied"}

	case EntityRoutine:
		return applySimpleDelete(userID, op, state.routines, "routines", takeRev, now, batch)
	case EntityRoutineFolder:
		return applySimpleDelete(userID, op, state.routineFolders, "routine_folders", takeRev, now, batch)
	case EntityBodyWeight:
		return applySimpleDelete(userID, op, state.bodyWeights, "body_weights", takeRev, now, batch)
	default:
		return reject(op.raw.OpID, "invalid", "entity cannot be deleted")
	}
}

func applySimpleDelete(
	userID uuid.UUID,
	op *parsedOp,
	store map[uuid.UUID]*simpleRowState,
	table string,
	takeRev func() int64,
	now time.Time,
	batch *pgx.Batch,
) OpResult {
	r, ok := store[op.id]
	if ok && r.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", op.entity+" belongs to another user")
	}
	rev := takeRev()
	if !ok || r.deleted {
		return OpResult{OpID: op.raw.OpID, Status: "applied"}
	}
	r.deleted = true
	batch.Queue(fmt.Sprintf(`UPDATE %s SET deleted = true, rev = $1, updated_at = $2 WHERE id = $3`, table), rev, now, op.id)
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyProfileUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	// Order 3: forbidden.
	if op.id != userID {
		return reject(op.raw.OpID, "forbidden", "profile id must match caller userId")
	}
	// Order 5: not_found.
	if !state.profileExists {
		return reject(op.raw.OpID, "not_found", "profile does not exist")
	}
	// Order 6: validate fields.
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}
	for k, v := range op.fields {
		switch k {
		case "displayName":
			s, ok := parseText(v, 1, 50)
			if !ok {
				return reject(op.raw.OpID, "invalid", "displayName must be 1 to 50 characters")
			}
			add("display_name", s)
		case "weightUnit":
			s, ok := parseJSONString(v)
			if !ok || !isValidWeightUnit(s) {
				return reject(op.raw.OpID, "invalid", "weightUnit must be \"kg\" or \"lb\"")
			}
			add("weight_unit", s)
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}
	rev := takeRev()
	add("rev", rev)
	add("updated_at", now)
	args = append(args, userID)
	batch.Queue(fmt.Sprintf("UPDATE profiles SET %s WHERE user_id = $%d", strings.Join(sets, ", "), len(args)), args...)
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyWorkoutUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	existing, exists := state.workouts[op.id]
	// Order 3: forbidden.
	if exists && existing.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", "workout belongs to another user")
	}
	// Order 4: deleted.
	if exists && existing.deleted {
		return rejectDeleted(op.raw.OpID, EntityWorkout, op.id)
	}
	// Order 5: not_found if create missing required fields.
	if !exists {
		if _, ok := op.fields["title"]; !ok {
			return reject(op.raw.OpID, "not_found", "workout not found and title is required to create")
		}
		if _, ok := op.fields["startedAt"]; !ok {
			return reject(op.raw.OpID, "not_found", "workout not found and startedAt is required to create")
		}
	}

	// Order 6: validate fields.
	var (
		title      string
		notes      *string
		startedAt  time.Time
		finishedAt *time.Time
		routineID  *uuid.UUID
		source     = "app"
	)
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	for k, v := range op.fields {
		switch k {
		case "title":
			s, ok := parseText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "title must be 1 to 100 characters")
			}
			title = s
			add("title", s)
		case "notes":
			s, ok := parseNullableText(v, 0, 2000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "notes must be up to 2000 characters or null")
			}
			notes = s
			add("notes", s)
		case "startedAt":
			t, ok := parseTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "startedAt must be an RFC 3339 timestamp")
			}
			startedAt = t
			add("started_at", t)
		case "finishedAt":
			t, ok := parseNullableTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "finishedAt must be an RFC 3339 timestamp or null")
			}
			finishedAt = t
			add("finished_at", t)
		case "routineId":
			u, ok := parseNullableUUID(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "routineId must be a UUID or null")
			}
			routineID = u
			add("routine_id", u)
		case "source":
			s, ok := parseJSONString(v)
			if !ok || !isValidWorkoutSource(s) {
				return reject(op.raw.OpID, "invalid", "source must be \"app\" or \"hevy\"")
			}
			if exists && s != existing.source {
				return reject(op.raw.OpID, "invalid", "source is immutable")
			}
			source = s
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	rev := takeRev()
	if !exists {
		state.workouts[op.id] = &workoutState{id: op.id, ownerID: userID, source: source}
		batch.Queue(
			`INSERT INTO workouts (id, owner_id, rev, deleted, updated_at, title, notes, started_at, finished_at, routine_id, source)
			 VALUES ($1, $2, $3, false, $4, $5, $6, $7, $8, $9, $10)`,
			op.id, userID, rev, now, title, notes, startedAt, finishedAt, routineID, source)
	} else {
		add("rev", rev)
		add("updated_at", now)
		args = append(args, op.id)
		batch.Queue(fmt.Sprintf("UPDATE workouts SET %s WHERE id = $%d", strings.Join(sets, ", "), len(args)), args...)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyEntryUpsert(
	userID uuid.UUID,
	op *parsedOp,
	state *pushState,
	takeRev func() int64,
	now time.Time,
	batch *pgx.Batch,
	touchedWorkouts map[uuid.UUID]struct{},
) OpResult {
	existing, exists := state.entries[op.id]

	// Order 3: forbidden (row or parent workout).
	if exists && existing.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", "exerciseEntry belongs to another user")
	}
	if op.refWorkout != nil {
		if w, ok := state.workouts[*op.refWorkout]; ok && w.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "workout belongs to another user")
		}
	}

	// Determine effective parent workout for Order 4 top-down delete check.
	var parentWorkoutID uuid.UUID
	var hasParentWorkoutID bool
	if exists {
		parentWorkoutID = existing.workoutID
		hasParentWorkoutID = true
	} else if op.refWorkout != nil {
		parentWorkoutID = *op.refWorkout
		hasParentWorkoutID = true
	}

	// Order 4: deleted (top down: workout, then entry).
	if hasParentWorkoutID {
		if w, ok := state.workouts[parentWorkoutID]; ok && w.deleted {
			return rejectDeleted(op.raw.OpID, EntityWorkout, parentWorkoutID)
		}
	}
	if exists && existing.deleted {
		return rejectDeleted(op.raw.OpID, EntityExerciseEntry, op.id)
	}

	// Order 5: not_found.
	if !exists {
		for _, req := range []string{"workoutId", "exerciseId", "position"} {
			if _, ok := op.fields[req]; !ok {
				return reject(op.raw.OpID, "not_found", "exerciseEntry not found and "+req+" is required to create")
			}
		}
		if _, ok := state.workouts[parentWorkoutID]; !ok {
			return reject(op.raw.OpID, "not_found", "parent workout not found")
		}
	}

	// Order 6: validate fields.
	var (
		exerciseID    uuid.UUID
		position      int32
		supersetGroup *int32
		restSeconds   *int32
		sides         *int32
		notes         *string
	)
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	for k, v := range op.fields {
		switch k {
		case "workoutId":
			// Already validated as UUID in Order 2.
			if exists && *op.refWorkout != existing.workoutID {
				return reject(op.raw.OpID, "invalid", "workoutId is immutable")
			}
		case "exerciseId":
			u, ok := parseJSONUUID(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "exerciseId must be a UUID")
			}
			exerciseID = u
			add("exercise_id", u)
		case "position":
			n, ok := parseInt32(v, 0, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "position must be a non-negative integer")
			}
			position = n
			add("position", n)
		case "supersetGroup":
			n, ok := parseNullableInt32(v, math.MinInt32, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "supersetGroup must be an integer or null")
			}
			supersetGroup = n
			add("superset_group", n)
		case "restSeconds":
			n, ok := parseNullableInt32(v, 0, 3600)
			if !ok {
				return reject(op.raw.OpID, "invalid", "restSeconds must be 0 to 3600 or null")
			}
			restSeconds = n
			add("rest_seconds", n)
		case "sides":
			n, ok := parseNullableInt32(v, 1, 2)
			if !ok {
				return reject(op.raw.OpID, "invalid", "sides must be 1, 2 or null")
			}
			sides = n
			add("sides", n)
		case "notes":
			s, ok := parseNullableText(v, 0, 2000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "notes must be up to 2000 characters or null")
			}
			notes = s
			add("notes", s)
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	_ = takeRev()
	if !exists {
		state.entries[op.id] = &entryState{id: op.id, ownerID: userID, workoutID: parentWorkoutID}
		batch.Queue(
			`INSERT INTO exercise_entries (id, owner_id, workout_id, deleted, updated_at, exercise_id, position, superset_group, rest_seconds, sides, notes)
			 VALUES ($1, $2, $3, false, $4, $5, $6, $7, $8, $9, $10)`,
			op.id, userID, parentWorkoutID, now, exerciseID, position, supersetGroup, restSeconds, sides, notes)
	} else {
		add("updated_at", now)
		args = append(args, op.id)
		batch.Queue(fmt.Sprintf("UPDATE exercise_entries SET %s WHERE id = $%d", strings.Join(sets, ", "), len(args)), args...)
	}
	touchedWorkouts[parentWorkoutID] = struct{}{}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applySetUpsert(
	userID uuid.UUID,
	op *parsedOp,
	state *pushState,
	takeRev func() int64,
	now time.Time,
	batch *pgx.Batch,
	touchedWorkouts map[uuid.UUID]struct{},
) OpResult {
	existing, exists := state.sets[op.id]

	// Order 3: forbidden (row or parent workout/entry).
	if exists && existing.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", "set belongs to another user")
	}
	if op.refWorkout != nil {
		if w, ok := state.workouts[*op.refWorkout]; ok && w.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "workout belongs to another user")
		}
	}
	if op.refEntry != nil {
		if e, ok := state.entries[*op.refEntry]; ok && e.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "exerciseEntry belongs to another user")
		}
	}

	// Effective parents for Order 4 top-down delete check.
	var parentWorkoutID, parentEntryID uuid.UUID
	var hasParentWorkout, hasParentEntry bool
	if exists {
		parentWorkoutID = existing.workoutID
		parentEntryID = existing.entryID
		hasParentWorkout = true
		hasParentEntry = true
	} else {
		if op.refWorkout != nil {
			parentWorkoutID = *op.refWorkout
			hasParentWorkout = true
		}
		if op.refEntry != nil {
			parentEntryID = *op.refEntry
			hasParentEntry = true
		}
	}

	// Order 4: deleted (top down: workout, then entry, then set).
	if hasParentWorkout {
		if w, ok := state.workouts[parentWorkoutID]; ok && w.deleted {
			return rejectDeleted(op.raw.OpID, EntityWorkout, parentWorkoutID)
		}
	}
	if hasParentEntry {
		if e, ok := state.entries[parentEntryID]; ok {
			if !hasParentWorkout {
				if w, wok := state.workouts[e.workoutID]; wok && w.deleted {
					return rejectDeleted(op.raw.OpID, EntityWorkout, e.workoutID)
				}
			}
			if e.deleted {
				return rejectDeleted(op.raw.OpID, EntityExerciseEntry, parentEntryID)
			}
		}
	}
	if exists && existing.deleted {
		return rejectDeleted(op.raw.OpID, EntitySet, op.id)
	}

	// Order 5: not_found.
	if !exists {
		for _, req := range []string{"workoutId", "entryId", "position"} {
			if _, ok := op.fields[req]; !ok {
				return reject(op.raw.OpID, "not_found", "set not found and "+req+" is required to create")
			}
		}
		if _, ok := state.workouts[parentWorkoutID]; !ok {
			return reject(op.raw.OpID, "not_found", "parent workout not found")
		}
		if _, ok := state.entries[parentEntryID]; !ok {
			return reject(op.raw.OpID, "not_found", "parent exerciseEntry not found")
		}
	}

	// Order 6: parent mismatch + field values.
	if !exists {
		if state.entries[parentEntryID].workoutID != parentWorkoutID {
			return reject(op.raw.OpID, "invalid", "workoutId does not match entry's workoutId")
		}
	}

	var (
		position    int32
		setType     = "normal"
		weightG     *int32
		reps        *int32
		durationS   *int32
		distanceM   *int32
		rpe         *float64
		completedAt *time.Time
		hasCompAt   bool
		prKinds     = []string{}
	)
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	for k, v := range op.fields {
		switch k {
		case "workoutId":
			if exists && *op.refWorkout != existing.workoutID {
				return reject(op.raw.OpID, "invalid", "workoutId is immutable")
			}
		case "entryId":
			if exists && *op.refEntry != existing.entryID {
				return reject(op.raw.OpID, "invalid", "entryId is immutable")
			}
		case "position":
			n, ok := parseInt32(v, 0, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "position must be a non-negative integer")
			}
			position = n
			add("position", n)
		case "type":
			s, ok := parseJSONString(v)
			if !ok || !isValidSetType(s) {
				return reject(op.raw.OpID, "invalid", "type must be normal, warmup, drop, or failure")
			}
			setType = s
			add("type", s)
		case "weightG":
			n, ok := parseNullableInt32(v, -500_000, 1_000_000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "weightG must be -500000 to 1000000 or null")
			}
			weightG = n
			add("weight_g", n)
		case "reps":
			n, ok := parseNullableInt32(v, 0, 1000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "reps must be 0 to 1000 or null")
			}
			reps = n
			add("reps", n)
		case "durationS":
			n, ok := parseNullableInt32(v, 0, 86_400)
			if !ok {
				return reject(op.raw.OpID, "invalid", "durationS must be 0 to 86400 or null")
			}
			durationS = n
			add("duration_s", n)
		case "distanceM":
			n, ok := parseNullableInt32(v, 0, 1_000_000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "distanceM must be 0 to 1000000 or null")
			}
			distanceM = n
			add("distance_m", n)
		case "rpe":
			f, ok := parseNullableRPE(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "rpe must be 1 to 10 in steps of 0.5 or null")
			}
			rpe = f
			add("rpe", f)
		case "completedAt":
			t, ok := parseNullableTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "completedAt must be an RFC 3339 timestamp or null")
			}
			completedAt = t
			hasCompAt = true
			add("completed_at", t)
		case "prKinds":
			arr, ok := parsePRKinds(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "prKinds must be an array of valid PR kinds")
			}
			prKinds = arr
			add("pr_kinds", arr)
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	_ = takeRev()
	if !exists {
		state.sets[op.id] = &setState{
			id:          op.id,
			ownerID:     userID,
			workoutID:   parentWorkoutID,
			entryID:     parentEntryID,
			completedAt: completedAt,
		}
		batch.Queue(
			`INSERT INTO sets (id, owner_id, workout_id, entry_id, deleted, updated_at, position, type, weight_g, reps, duration_s, distance_m, rpe, completed_at, pr_kinds)
			 VALUES ($1, $2, $3, $4, false, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
			op.id, userID, parentWorkoutID, parentEntryID, now, position, setType, weightG, reps, durationS, distanceM, rpe, completedAt, prKinds)
	} else {
		if hasCompAt {
			existing.completedAt = completedAt
		}
		add("updated_at", now)
		args = append(args, op.id)
		batch.Queue(fmt.Sprintf("UPDATE sets SET %s WHERE id = $%d", strings.Join(sets, ", "), len(args)), args...)
	}
	touchedWorkouts[parentWorkoutID] = struct{}{}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyCustomExerciseUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	existing, exists := state.customExercises[op.id]
	if exists && existing.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", "customExercise belongs to another user")
	}
	if exists && existing.deleted {
		return rejectDeleted(op.raw.OpID, EntityCustomExercise, op.id)
	}
	if !exists {
		for _, req := range []string{"name", "kind"} {
			if _, ok := op.fields[req]; !ok {
				return reject(op.raw.OpID, "not_found", "customExercise not found and "+req+" is required to create")
			}
		}
	}

	var (
		name             string
		kind             string
		equipment        *string
		primaryMuscles   = []string{}
		secondaryMuscles = []string{}
		archived         bool
		sides            = int32(1)
	)
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	for k, v := range op.fields {
		switch k {
		case "name":
			s, ok := parseText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "name must be 1 to 100 characters")
			}
			name = s
			add("name", s)
		case "kind":
			s, ok := parseJSONString(v)
			if !ok || !isValidExerciseKind(s) {
				return reject(op.raw.OpID, "invalid", "invalid exercise kind")
			}
			if exists && s != existing.kind {
				return reject(op.raw.OpID, "invalid", "kind is immutable")
			}
			kind = s
		case "equipment":
			s, ok := parseNullableText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "equipment must be 1 to 100 characters or null")
			}
			equipment = s
			add("equipment", s)
		case "primaryMuscles":
			arr, ok := parseMuscles(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "primaryMuscles must be an array of muscle names")
			}
			primaryMuscles = arr
			add("primary_muscles", arr)
		case "secondaryMuscles":
			arr, ok := parseMuscles(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "secondaryMuscles must be an array of muscle names")
			}
			secondaryMuscles = arr
			add("secondary_muscles", arr)
		case "archived":
			b, ok := parseBool(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "archived must be a boolean")
			}
			archived = b
			add("archived", b)
		case "sides":
			n, ok := parseInt32(v, 1, 2)
			if !ok {
				return reject(op.raw.OpID, "invalid", "sides must be 1 or 2")
			}
			sides = n
			add("sides", n)
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	rev := takeRev()
	if !exists {
		state.customExercises[op.id] = &customExerciseState{id: op.id, ownerID: userID, kind: kind}
		batch.Queue(
			`INSERT INTO custom_exercises (id, owner_id, rev, deleted, updated_at, name, kind, equipment, primary_muscles, secondary_muscles, archived, sides)
			 VALUES ($1, $2, $3, false, $4, $5, $6, $7, $8, $9, $10, $11)`,
			op.id, userID, rev, now, name, kind, equipment, primaryMuscles, secondaryMuscles, archived, sides)
	} else {
		add("rev", rev)
		add("updated_at", now)
		args = append(args, op.id)
		batch.Queue(fmt.Sprintf("UPDATE custom_exercises SET %s WHERE id = $%d", strings.Join(sets, ", "), len(args)), args...)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyRoutineFolderUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	existing, exists := state.routineFolders[op.id]
	if exists && existing.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", "routineFolder belongs to another user")
	}
	if exists && existing.deleted {
		return rejectDeleted(op.raw.OpID, EntityRoutineFolder, op.id)
	}
	if !exists {
		for _, req := range []string{"name", "position"} {
			if _, ok := op.fields[req]; !ok {
				return reject(op.raw.OpID, "not_found", "routineFolder not found and "+req+" is required to create")
			}
		}
	}

	var name string
	var position int32
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	for k, v := range op.fields {
		switch k {
		case "name":
			s, ok := parseText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "name must be 1 to 100 characters")
			}
			name = s
			add("name", s)
		case "position":
			n, ok := parseInt32(v, 0, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "position must be a non-negative integer")
			}
			position = n
			add("position", n)
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	rev := takeRev()
	if !exists {
		state.routineFolders[op.id] = &simpleRowState{id: op.id, ownerID: userID}
		batch.Queue(
			`INSERT INTO routine_folders (id, owner_id, rev, deleted, updated_at, name, position)
			 VALUES ($1, $2, $3, false, $4, $5, $6)`,
			op.id, userID, rev, now, name, position)
	} else {
		add("rev", rev)
		add("updated_at", now)
		args = append(args, op.id)
		batch.Queue(fmt.Sprintf("UPDATE routine_folders SET %s WHERE id = $%d", strings.Join(sets, ", "), len(args)), args...)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyRoutineUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	existing, exists := state.routines[op.id]
	if exists && existing.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", "routine belongs to another user")
	}
	if exists && existing.deleted {
		return rejectDeleted(op.raw.OpID, EntityRoutine, op.id)
	}
	if !exists {
		for _, req := range []string{"name", "position", "exercises"} {
			if _, ok := op.fields[req]; !ok {
				return reject(op.raw.OpID, "not_found", "routine not found and "+req+" is required to create")
			}
		}
	}

	var (
		name      string
		folderID  *uuid.UUID
		position  int32
		notes     *string
		exercises []byte
	)
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	for k, v := range op.fields {
		switch k {
		case "name":
			s, ok := parseText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "name must be 1 to 100 characters")
			}
			name = s
			add("name", s)
		case "folderId":
			u, ok := parseNullableUUID(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "folderId must be a UUID or null")
			}
			folderID = u
			add("folder_id", u)
		case "position":
			n, ok := parseInt32(v, 0, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "position must be a non-negative integer")
			}
			position = n
			add("position", n)
		case "notes":
			s, ok := parseNullableText(v, 0, 2000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "notes must be up to 2000 characters or null")
			}
			notes = s
			add("notes", s)
		case "exercises":
			parsedEx, err := parseRoutineExercises(v)
			if err != nil {
				return reject(op.raw.OpID, "invalid", err.Error())
			}
			enc, err := json.Marshal(parsedEx)
			if err != nil {
				return reject(op.raw.OpID, "invalid", "invalid exercises")
			}
			exercises = enc
			add("exercises", enc)
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	rev := takeRev()
	if !exists {
		state.routines[op.id] = &simpleRowState{id: op.id, ownerID: userID}
		batch.Queue(
			`INSERT INTO routines (id, owner_id, rev, deleted, updated_at, name, folder_id, position, notes, exercises)
			 VALUES ($1, $2, $3, false, $4, $5, $6, $7, $8, $9)`,
			op.id, userID, rev, now, name, folderID, position, notes, exercises)
	} else {
		add("rev", rev)
		add("updated_at", now)
		args = append(args, op.id)
		batch.Queue(fmt.Sprintf("UPDATE routines SET %s WHERE id = $%d", strings.Join(sets, ", "), len(args)), args...)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyBodyWeightUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	existing, exists := state.bodyWeights[op.id]
	if exists && existing.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", "bodyWeight belongs to another user")
	}
	if exists && existing.deleted {
		return rejectDeleted(op.raw.OpID, EntityBodyWeight, op.id)
	}
	if !exists {
		for _, req := range []string{"measuredAt", "weightG"} {
			if _, ok := op.fields[req]; !ok {
				return reject(op.raw.OpID, "not_found", "bodyWeight not found and "+req+" is required to create")
			}
		}
	}

	var measuredAt time.Time
	var weightG int32
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	for k, v := range op.fields {
		switch k {
		case "measuredAt":
			t, ok := parseTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "measuredAt must be an RFC 3339 timestamp")
			}
			measuredAt = t
			add("measured_at", t)
		case "weightG":
			n, ok := parseInt32(v, 1, 500_000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "weightG must be 1 to 500000")
			}
			weightG = n
			add("weight_g", n)
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	rev := takeRev()
	if !exists {
		state.bodyWeights[op.id] = &simpleRowState{id: op.id, ownerID: userID}
		batch.Queue(
			`INSERT INTO body_weights (id, owner_id, rev, deleted, updated_at, measured_at, weight_g)
			 VALUES ($1, $2, $3, false, $4, $5, $6)`,
			op.id, userID, rev, now, measuredAt, weightG)
	} else {
		add("rev", rev)
		add("updated_at", now)
		args = append(args, op.id)
		batch.Queue(fmt.Sprintf("UPDATE body_weights SET %s WHERE id = $%d", strings.Join(sets, ", "), len(args)), args...)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyReactionUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	existing, exists := state.reactions[op.id]

	// Order 3: forbidden.
	if exists && existing.ownerID != userID {
		return reject(op.raw.OpID, "forbidden", "reaction belongs to another user")
	}
	// Check target workout friendship (both from existing reaction and fields.workoutId).
	checkWorkoutFriend := func(wid uuid.UUID) bool {
		w, ok := state.workouts[wid]
		if !ok {
			return true // missing workout fails Order 5 not_found
		}
		if w.ownerID == userID {
			return true // own set fails Order 6 invalid, not forbidden
		}
		_, isFriend := state.friends[w.ownerID]
		return isFriend
	}
	if exists && !checkWorkoutFriend(existing.workoutID) {
		return reject(op.raw.OpID, "forbidden", "workout owner is not a friend")
	}
	if op.refWorkout != nil && !checkWorkoutFriend(*op.refWorkout) {
		return reject(op.raw.OpID, "forbidden", "workout owner is not a friend")
	}

	// Order 4 skipped for reactions per spec: reactions to deleted workouts or sets fail Order 6 as invalid.

	// Order 5: not_found.
	var targetWorkoutID, targetSetID uuid.UUID
	if exists {
		targetWorkoutID = existing.workoutID
		targetSetID = existing.setID
	} else {
		for _, req := range []string{"workoutId", "setId"} {
			if _, ok := op.fields[req]; !ok {
				return reject(op.raw.OpID, "not_found", "reaction not found and "+req+" is required to create")
			}
		}
		targetWorkoutID = *op.refWorkout
		targetSetID = *op.refSet
		if _, ok := state.workouts[targetWorkoutID]; !ok {
			return reject(op.raw.OpID, "not_found", "target workout not found")
		}
		if _, ok := state.sets[targetSetID]; !ok {
			return reject(op.raw.OpID, "not_found", "target set not found")
		}
	}

	// Order 6: field values, immutability, and target liveness/completion.
	var removed bool
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	for k, v := range op.fields {
		switch k {
		case "workoutId":
			if exists && *op.refWorkout != existing.workoutID {
				return reject(op.raw.OpID, "invalid", "workoutId is immutable")
			}
		case "setId":
			if exists && *op.refSet != existing.setID {
				return reject(op.raw.OpID, "invalid", "setId is immutable")
			}
		case "removed":
			b, ok := parseBool(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "removed must be a boolean")
			}
			removed = b
			add("removed", b)
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	targetWorkout, wok := state.workouts[targetWorkoutID]
	targetSet, sok := state.sets[targetSetID]
	if !wok || !sok {
		return reject(op.raw.OpID, "invalid", "target workout or set is unavailable")
	}
	if targetWorkout.ownerID == userID {
		return reject(op.raw.OpID, "invalid", "cannot react to your own set")
	}
	if targetWorkout.deleted {
		return reject(op.raw.OpID, "invalid", "target workout is deleted")
	}
	if targetSet.deleted || targetSet.workoutID != targetWorkoutID || targetSet.completedAt == nil {
		return reject(op.raw.OpID, "invalid", "target set is not a live completed set in that workout")
	}

	rev := takeRev()
	if !exists {
		state.reactions[op.id] = &reactionState{
			id:            op.id,
			ownerID:       userID,
			targetOwnerID: targetWorkout.ownerID,
			workoutID:     targetWorkoutID,
			setID:         targetSetID,
			removed:       removed,
		}
		batch.Queue(
			`INSERT INTO reactions (id, owner_id, target_owner_id, workout_id, set_id, removed, rev, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
			op.id, userID, targetWorkout.ownerID, targetWorkoutID, targetSetID, removed, rev, now)
	} else {
		if _, ok := op.fields["removed"]; ok {
			existing.removed = removed
		}
		add("rev", rev)
		add("updated_at", now)
		args = append(args, op.id)
		batch.Queue(fmt.Sprintf("UPDATE reactions SET %s WHERE id = $%d", strings.Join(sets, ", "), len(args)), args...)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

type currentCacheKey struct {
	entity string
	id     uuid.UUID
}

type currentCache struct {
	rows     map[currentCacheKey]any
	workouts map[uuid.UUID]any
}

func newCurrentCache() *currentCache {
	return &currentCache{
		rows:     make(map[currentCacheKey]any),
		workouts: make(map[uuid.UUID]any),
	}
}

// loadCurrentForRejection loads the caller's own live copy of a rejected op's
// entity (or parent workout for entries/sets) after all writes in the push
// transaction have executed. Returns nil if the row does not exist, is deleted,
// or belongs to another user.
func loadCurrentForRejection(ctx context.Context, tx pgx.Tx, userID uuid.UUID, op *parsedOp, res *OpResult, cache *currentCache) (any, error) {
	// Fast skip: if rejected because the row itself (top-level) or its parent
	// workout is deleted, current is guaranteed nil.
	if res.Code == "deleted" && res.DeletedEntity == EntityWorkout {
		return nil, nil
	}

	entity := op.entity
	if entity == "" {
		e, ok := parseJSONString(op.raw.Entity)
		if !ok || !isValidEntity(e) {
			return nil, nil
		}
		entity = e
	}
	id := op.id
	if id == uuid.Nil {
		u, ok := parseJSONUUID(op.raw.ID)
		if !ok {
			return nil, nil
		}
		id = u
	}

	if res.Code == "deleted" && res.DeletedEntity == entity && res.DeletedID != nil && *res.DeletedID == id &&
		entity != EntityExerciseEntry && entity != EntitySet {
		return nil, nil
	}

	loadWorkoutCached := func(wid uuid.UUID) (any, error) {
		if v, ok := cache.workouts[wid]; ok {
			return v, nil
		}
		v, err := loadOwnedLiveWorkout(ctx, tx, userID, wid)
		if err != nil {
			return nil, err
		}
		cache.workouts[wid] = v
		return v, nil
	}

	switch entity {
	case EntityProfile:
		if id != userID {
			return nil, nil
		}
		key := currentCacheKey{entity: EntityProfile, id: userID}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var p Profile
		var updatedAt time.Time
		err := tx.QueryRow(ctx,
			`SELECT user_id, display_name, weight_unit, updated_at FROM profiles WHERE user_id = $1`,
			userID).Scan(&p.ID, &p.DisplayName, &p.WeightUnit, &updatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		p.UpdatedAt = Timestamp(updatedAt)
		cache.rows[key] = p
		return p, nil

	case EntityWorkout:
		return loadWorkoutCached(id)

	case EntityExerciseEntry:
		var workoutID uuid.UUID
		err := tx.QueryRow(ctx,
			`SELECT workout_id FROM exercise_entries WHERE id = $1 AND owner_id = $2`,
			id, userID).Scan(&workoutID)
		if errors.Is(err, pgx.ErrNoRows) {
			if op.refWorkout != nil {
				workoutID = *op.refWorkout
			} else if wid, ok := extractFieldUUID(op.raw.Fields, "workoutId"); ok {
				workoutID = wid
			} else {
				return nil, nil
			}
		} else if err != nil {
			return nil, err
		}
		return loadWorkoutCached(workoutID)

	case EntitySet:
		var workoutID uuid.UUID
		err := tx.QueryRow(ctx,
			`SELECT workout_id FROM sets WHERE id = $1 AND owner_id = $2`,
			id, userID).Scan(&workoutID)
		if errors.Is(err, pgx.ErrNoRows) {
			var entryID uuid.UUID
			var hasEntry bool
			if op.refEntry != nil {
				entryID = *op.refEntry
				hasEntry = true
			} else if eid, ok := extractFieldUUID(op.raw.Fields, "entryId"); ok {
				entryID = eid
				hasEntry = true
			}
			if hasEntry {
				err = tx.QueryRow(ctx,
					`SELECT workout_id FROM exercise_entries WHERE id = $1 AND owner_id = $2`,
					entryID, userID).Scan(&workoutID)
				if err != nil && !errors.Is(err, pgx.ErrNoRows) {
					return nil, err
				}
			}
			if workoutID == uuid.Nil {
				if op.refWorkout != nil {
					workoutID = *op.refWorkout
				} else if wid, ok := extractFieldUUID(op.raw.Fields, "workoutId"); ok {
					workoutID = wid
				} else {
					return nil, nil
				}
			}
		} else if err != nil {
			return nil, err
		}
		return loadWorkoutCached(workoutID)

	case EntityCustomExercise:
		key := currentCacheKey{entity: EntityCustomExercise, id: id}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var ce CustomExercise
		var updatedAt time.Time
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, updated_at, name, kind, equipment, primary_muscles, secondary_muscles, archived, sides
			 FROM custom_exercises WHERE id = $1 AND owner_id = $2 AND NOT deleted`,
			id, userID).Scan(&ce.ID, &ce.OwnerID, &updatedAt, &ce.Name, &ce.Kind, &ce.Equipment, &ce.PrimaryMuscles, &ce.SecondaryMuscles, &ce.Archived, &ce.Sides)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		ce.UpdatedAt = Timestamp(updatedAt)
		if ce.PrimaryMuscles == nil {
			ce.PrimaryMuscles = []string{}
		}
		if ce.SecondaryMuscles == nil {
			ce.SecondaryMuscles = []string{}
		}
		cache.rows[key] = ce
		return ce, nil

	case EntityRoutine:
		key := currentCacheKey{entity: EntityRoutine, id: id}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var rt Routine
		var updatedAt time.Time
		var exJSON []byte
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, updated_at, name, folder_id, position, notes, exercises
			 FROM routines WHERE id = $1 AND owner_id = $2 AND NOT deleted`,
			id, userID).Scan(&rt.ID, &rt.OwnerID, &updatedAt, &rt.Name, &rt.FolderID, &rt.Position, &rt.Notes, &exJSON)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		rt.UpdatedAt = Timestamp(updatedAt)
		if err := json.Unmarshal(exJSON, &rt.Exercises); err != nil {
			return nil, err
		}
		if rt.Exercises == nil {
			rt.Exercises = []RoutineExercise{}
		}
		cache.rows[key] = rt
		return rt, nil

	case EntityRoutineFolder:
		key := currentCacheKey{entity: EntityRoutineFolder, id: id}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var rf RoutineFolder
		var updatedAt time.Time
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, updated_at, name, position
			 FROM routine_folders WHERE id = $1 AND owner_id = $2 AND NOT deleted`,
			id, userID).Scan(&rf.ID, &rf.OwnerID, &updatedAt, &rf.Name, &rf.Position)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		rf.UpdatedAt = Timestamp(updatedAt)
		cache.rows[key] = rf
		return rf, nil

	case EntityBodyWeight:
		key := currentCacheKey{entity: EntityBodyWeight, id: id}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var bw BodyWeight
		var updatedAt, measuredAt time.Time
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, updated_at, measured_at, weight_g
			 FROM body_weights WHERE id = $1 AND owner_id = $2 AND NOT deleted`,
			id, userID).Scan(&bw.ID, &bw.OwnerID, &updatedAt, &measuredAt, &bw.WeightG)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		bw.UpdatedAt = Timestamp(updatedAt)
		bw.MeasuredAt = Timestamp(measuredAt)
		cache.rows[key] = bw
		return bw, nil

	case EntityReaction:
		key := currentCacheKey{entity: EntityReaction, id: id}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var r Reaction
		var updatedAt time.Time
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, target_owner_id, updated_at, workout_id, set_id, removed
			 FROM reactions WHERE id = $1 AND owner_id = $2`,
			id, userID).Scan(&r.ID, &r.OwnerID, &r.TargetOwnerID, &updatedAt, &r.WorkoutID, &r.SetID, &r.Removed)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		r.UpdatedAt = Timestamp(updatedAt)
		cache.rows[key] = r
		return r, nil

	default:
		return nil, nil
	}
}

func loadOwnedLiveWorkout(ctx context.Context, tx pgx.Tx, userID, workoutID uuid.UUID) (any, error) {
	var w Workout
	var updatedAt, startedAt time.Time
	var finishedAt *time.Time
	err := tx.QueryRow(ctx,
		`SELECT id, owner_id, updated_at, title, notes, started_at, finished_at, routine_id, source
		 FROM workouts WHERE id = $1 AND owner_id = $2 AND NOT deleted`,
		workoutID, userID).Scan(&w.ID, &w.OwnerID, &updatedAt, &w.Title, &w.Notes, &startedAt, &finishedAt, &w.RoutineID, &w.Source)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	w.UpdatedAt = Timestamp(updatedAt)
	w.StartedAt = Timestamp(startedAt)
	w.FinishedAt = tsPtr(finishedAt)
	ws := []Workout{w}
	if err := attachWorkoutChildren(ctx, tx, ws, true); err != nil {
		return nil, err
	}
	return ws[0], nil
}

func extractFieldUUID(rawFields json.RawMessage, key string) (uuid.UUID, bool) {
	obj, ok := parseJSONObject(rawFields)
	if !ok {
		return uuid.Nil, false
	}
	v, ok := obj[key]
	if !ok {
		return uuid.Nil, false
	}
	return parseJSONUUID(v)
}

func uuidSlice(in []uuid.UUID) []uuid.UUID {
	seen := make(map[uuid.UUID]struct{}, len(in))
	out := make([]uuid.UUID, 0, len(in))
	for _, id := range in {
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			out = append(out, id)
		}
	}
	return out
}

func setToSlice(m map[uuid.UUID]struct{}) []uuid.UUID {
	out := make([]uuid.UUID, 0, len(m))
	for id := range m {
		out = append(out, id)
	}
	return out
}
