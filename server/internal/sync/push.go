package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/bits"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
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
	private bool
	source  string
	// Null while it's still running.
	finishedAt *time.Time

	wasVisible bool // friends could see it before this push
	changed    bool // an op on the workout itself was applied
}

// visible says whether the owner's friends can see the workout.
func (w *workoutState) visible() bool { return !w.deleted && !w.private }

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
	// When the other side of a split set was logged.
	otherCompletedAt *time.Time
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
	id        uuid.UUID
	ownerID   uuid.UUID
	workoutID uuid.UUID
	setID     *uuid.UUID // nil for a reaction on the whole workout
	removed   bool
}

type commentState struct {
	id            uuid.UUID
	ownerID       uuid.UUID
	targetOwnerID uuid.UUID
	workoutID     uuid.UUID
	text          string
	deleted       bool
}

type pushState struct {
	applied       map[uuid.UUID]appliedRecord
	friends       map[uuid.UUID]struct{}
	profileExists bool
	// privateByDefault is the caller's default for new workouts.
	privateByDefault bool
	workouts         map[uuid.UUID]*workoutState
	entries          map[uuid.UUID]*entryState
	sets             map[uuid.UUID]*setState
	customExercises  map[uuid.UUID]*customExerciseState
	routines         map[uuid.UUID]*simpleRowState
	routineFolders   map[uuid.UUID]*simpleRowState
	bodyWeights      map[uuid.UUID]*simpleRowState
	reactions        map[uuid.UUID]*reactionState
	comments         map[uuid.UUID]*commentState
	// The caller's own notes, by ID: the exercise each is on.
	exerciseNotes map[uuid.UUID]uuid.UUID
	// The same for their exercise settings.
	exerciseSettings map[uuid.UUID]uuid.UUID
	// And for their inbox marks: the key of each.
	inboxMarks map[uuid.UUID]string

	// counters holds the sync_state rows this push has locked: the caller's,
	// and those of friends whose workouts it reacts to or comments on.
	counters map[uuid.UUID]counters
	// commentCounts is how many comments the caller has written per workout,
	// deleted ones included.
	commentCounts map[uuid.UUID]int
	// socialWorkouts are workouts whose reactions or comments changed.
	socialWorkouts map[uuid.UUID]struct{}
	// changedExercises are custom exercises the push created or edited.
	changedExercises []uuid.UUID
	displayNameSet   bool
}

func newPushState() *pushState {
	return &pushState{
		applied:          make(map[uuid.UUID]appliedRecord),
		friends:          make(map[uuid.UUID]struct{}),
		workouts:         make(map[uuid.UUID]*workoutState),
		entries:          make(map[uuid.UUID]*entryState),
		sets:             make(map[uuid.UUID]*setState),
		customExercises:  make(map[uuid.UUID]*customExerciseState),
		routines:         make(map[uuid.UUID]*simpleRowState),
		routineFolders:   make(map[uuid.UUID]*simpleRowState),
		bodyWeights:      make(map[uuid.UUID]*simpleRowState),
		reactions:        make(map[uuid.UUID]*reactionState),
		comments:         make(map[uuid.UUID]*commentState),
		exerciseNotes:    make(map[uuid.UUID]uuid.UUID),
		exerciseSettings: make(map[uuid.UUID]uuid.UUID),
		inboxMarks:       make(map[uuid.UUID]string),
		counters:         make(map[uuid.UUID]counters),
		commentCounts:    make(map[uuid.UUID]int),
		socialWorkouts:   make(map[uuid.UUID]struct{}),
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

	for attempt := 1; ; attempt++ {
		resp, err := s.pushOnce(ctx, userID, deviceID, parsed)
		if errors.Is(err, errOwnerNotLocked) && attempt < maxPushAttempts {
			continue
		}
		return resp, err
	}
}

func (s *Service) pushOnce(ctx context.Context, userID, deviceID uuid.UUID, parsed []parsedOp) (PushResponse, error) {
	var resp PushResponse
	var anyApplied, displayNameSet bool
	var stamped stampResult
	var activity *activityLog

	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(tx pgx.Tx) error {
		// Only pushes with reactions or comments need to know whom else to lock.
		others, err := socialOwners(ctx, tx, userID, parsed)
		if err != nil {
			return err
		}
		// Round trip 1: statement_timeout, sync_state ensure + FOR UPDATE lock,
		// then applied_ops, friendships (if needed) and every referenced row.
		// Statements in a pipeline run in order, so the loads run with the
		// locks already held, exactly as if sent separately.
		state, err := loadPushState(ctx, tx, userID, others, parsed)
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
		appliedOpIDs := make([]uuid.UUID, 0, len(parsed))
		var (
			rejOpIDs           []uuid.UUID
			rejCodes           []string
			rejDeletedEntities []pgtype.Text
			rejDeletedIDs      []pgtype.UUID
			rejMessages        []string
		)
		newRev := state.counters[userID].rev
		revBumped := false

		takeRev := func() int64 {
			if !revBumped {
				revBumped = true
				newRev++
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
				appliedOpIDs = append(appliedOpIDs, op.raw.OpID)
			} else {
				state.applied[op.raw.OpID] = appliedRecord{
					status:        "rejected",
					code:          res.Code,
					deletedEntity: res.DeletedEntity,
					deletedID:     res.DeletedID,
					message:       res.Message,
				}
				rejectedIndices = append(rejectedIndices, i)
				rejOpIDs = append(rejOpIDs, op.raw.OpID)
				rejCodes = append(rejCodes, res.Code)
				rejDeletedEntities = append(rejDeletedEntities, pgtype.Text{
					String: res.DeletedEntity,
					Valid:  res.DeletedEntity != "",
				})
				var delID pgtype.UUID
				if res.DeletedID != nil {
					delID = pgtype.UUID{Bytes: *res.DeletedID, Valid: true}
				}
				rejDeletedIDs = append(rejDeletedIDs, delID)
				rejMessages = append(rejMessages, res.Message)
			}
		}

		// Round trip 2: execute all writes, then stamp what pulls should send.
		if revBumped {
			sharedEdits := false
			if len(state.changedExercises) > 0 {
				// Whether friends can see a changed exercise depends on this
				// push's own writes, so those have to land first.
				if err := execBatch(ctx, tx, writeBatch); err != nil {
					return err
				}
				writeBatch = &pgx.Batch{}
				sharedEdits, err = stampSharedExercises(ctx, tx, state.changedExercises, state.counters[userID].friendRev+1)
				if err != nil {
					return err
				}
			}
			stamped = state.stamp(userID, now, touchedWorkouts, sharedEdits, writeBatch)
		}
		if len(appliedOpIDs) > 0 {
			writeBatch.Queue(
				`INSERT INTO applied_ops (user_id, op_id, status, rev)
				 SELECT $1, op_id, 'applied', $3 FROM unnest($2::uuid[]) AS op_id
				 ON CONFLICT (user_id, op_id) DO NOTHING`,
				userID, appliedOpIDs, newRev)
		}
		if len(rejOpIDs) > 0 {
			writeBatch.Queue(
				`INSERT INTO applied_ops (user_id, op_id, status, code, deleted_entity, deleted_id, message, rev)
				 SELECT $1, op_id, 'rejected', code, deleted_entity, deleted_id, message, NULL
				 FROM unnest($2::uuid[], $3::text[], $4::text[], $5::uuid[], $6::text[])
				   AS t(op_id, code, deleted_entity, deleted_id, message)
				 ON CONFLICT (user_id, op_id) DO NOTHING`,
				userID, rejOpIDs, rejCodes, rejDeletedEntities, rejDeletedIDs, rejMessages)
		}
		if err := execBatch(ctx, tx, writeBatch); err != nil {
			return err
		}
		displayNameSet = state.displayNameSet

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
		s.notifier.NotifyPush(userID, deviceID, stamped.toFriends || displayNameSet)
		for owner, friendsSee := range stamped.others {
			s.notifier.NotifyPush(owner, deviceID, friendsSee)
		}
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
			u, ok := parseNullableUUID(v)
			if !ok {
				p.shapeErr = "setId must be a UUID or null"
				return p
			}
			p.refSet = u
		}
	case EntityComment:
		if v, exists := fields["workoutId"]; exists {
			u, ok := parseJSONUUID(v)
			if !ok {
				p.shapeErr = "workoutId must be a UUID"
				return p
			}
			p.refWorkout = &u
		}
	}
	return p
}

// loadPushState locks the sync_state rows of userID and others, in user ID
// order like every path that locks more than one, and loads everything the ops
// reference, in one pipelined batch.
func loadPushState(ctx context.Context, tx pgx.Tx, userID uuid.UUID, others []uuid.UUID, ops []parsedOp) (*pushState, error) {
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
	commentIDSet := make(map[uuid.UUID]struct{})
	noteIDSet := make(map[uuid.UUID]struct{})
	settingIDSet := make(map[uuid.UUID]struct{})
	markIDSet := make(map[uuid.UUID]struct{})
	commentedWorkouts := make(map[uuid.UUID]struct{})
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
			needProfile = true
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
		case EntityExerciseNote:
			noteIDSet[op.id] = struct{}{}
		case EntityExerciseSetting:
			settingIDSet[op.id] = struct{}{}
		case EntityInboxMark:
			markIDSet[op.id] = struct{}{}
		case EntityReaction:
			needFriends = true
			reactionIDSet[op.id] = struct{}{}
			if op.refWorkout != nil {
				workoutIDSet[*op.refWorkout] = struct{}{}
			}
			if op.refSet != nil {
				setIDSet[*op.refSet] = struct{}{}
			}
		case EntityComment:
			needFriends = true
			commentIDSet[op.id] = struct{}{}
			if op.refWorkout != nil {
				workoutIDSet[*op.refWorkout] = struct{}{}
				commentedWorkouts[*op.refWorkout] = struct{}{}
			}
		}
	}

	b := &pgx.Batch{}
	b.Queue("SET LOCAL statement_timeout = '5000ms'")
	b.Queue(`INSERT INTO sync_state (user_id, rev) VALUES ($1, 0) ON CONFLICT (user_id) DO NOTHING`, userID)
	b.Queue(`SELECT user_id, rev, friend_rev FROM sync_state WHERE user_id = ANY($1) ORDER BY user_id FOR UPDATE`, append(others, userID))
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
		stepComments
		stepCommentCounts
		stepExerciseNotes
		stepExerciseSettings
		stepInboxMarks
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
		b.Queue(`SELECT private_by_default FROM profiles WHERE user_id = $1`, userID)
		steps = append(steps, stepProfile)
	}
	if len(workoutIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, deleted, private, source, finished_at FROM workouts WHERE id = ANY($1)`, setToSlice(workoutIDSet))
		steps = append(steps, stepWorkouts)
	}
	if len(entryIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, workout_id, deleted FROM exercise_entries WHERE id = ANY($1)`, setToSlice(entryIDSet))
		steps = append(steps, stepEntries)
	}
	if len(setIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, workout_id, entry_id, deleted, completed_at, other_completed_at FROM sets WHERE id = ANY($1)`, setToSlice(setIDSet))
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
		b.Queue(
			`SELECT id, owner_id, workout_id, set_id, removed FROM reactions WHERE id = ANY($1)
			 UNION ALL
			 SELECT id, owner_id, workout_id, NULL, removed FROM workout_reactions WHERE id = ANY($1)`,
			setToSlice(reactionIDSet))
		steps = append(steps, stepReactions)
	}
	if len(commentIDSet) > 0 {
		b.Queue(`SELECT id, owner_id, target_owner_id, workout_id, text, deleted FROM comments WHERE id = ANY($1)`, setToSlice(commentIDSet))
		steps = append(steps, stepComments)
	}
	if len(commentedWorkouts) > 0 {
		b.Queue(`SELECT workout_id, count(*) FROM comments WHERE workout_id = ANY($1) AND owner_id = $2 GROUP BY workout_id`,
			setToSlice(commentedWorkouts), userID)
		steps = append(steps, stepCommentCounts)
	}
	if len(noteIDSet) > 0 {
		// Friends can work out each other's note IDs. Leaving out other people's
		// notes makes the answer for one the same as for a missing one.
		b.Queue(`SELECT id, exercise_id FROM exercise_notes WHERE id = ANY($1) AND owner_id = $2`, setToSlice(noteIDSet), userID)
		steps = append(steps, stepExerciseNotes)
	}
	if len(settingIDSet) > 0 {
		// Leaves out other people's, like the notes above.
		b.Queue(`SELECT id, exercise_id FROM exercise_settings WHERE id = ANY($1) AND owner_id = $2`, setToSlice(settingIDSet), userID)
		steps = append(steps, stepExerciseSettings)
	}
	if len(markIDSet) > 0 {
		b.Queue(`SELECT id, key FROM inbox_marks WHERE id = ANY($1) AND owner_id = $2`, setToSlice(markIDSet), userID)
		steps = append(steps, stepInboxMarks)
	}

	br := tx.SendBatch(ctx, b)
	for range 2 {
		if _, err := br.Exec(); err != nil {
			_ = br.Close()
			return nil, err
		}
	}
	lockRows, err := br.Query()
	if err != nil {
		_ = br.Close()
		return nil, err
	}
	for lockRows.Next() {
		var uid uuid.UUID
		var c counters
		if err := lockRows.Scan(&uid, &c.rev, &c.friendRev); err != nil {
			lockRows.Close()
			_ = br.Close()
			return nil, err
		}
		state.counters[uid] = c
	}
	if err := lockRows.Err(); err != nil {
		_ = br.Close()
		return nil, err
	}
	for _, st := range steps {
		switch st {
		case stepApplied:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var opID uuid.UUID
				var status string
				var code, delEnt, msg *string
				var delID *uuid.UUID
				if err := rows.Scan(&opID, &status, &code, &delEnt, &delID, &msg); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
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
				return nil, err
			}
		case stepFriends:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var fid uuid.UUID
				if err := rows.Scan(&fid); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
				}
				state.friends[fid] = struct{}{}
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepProfile:
			err := br.QueryRow().Scan(&state.privateByDefault)
			if err == nil {
				state.profileExists = true
			} else if !errors.Is(err, pgx.ErrNoRows) {
				_ = br.Close()
				return nil, err
			}
		case stepWorkouts:
			if err := scanWorkoutsState(br, state.workouts); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepEntries:
			if err := scanEntriesState(br, state.entries); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepSets:
			if err := scanSetsState(br, state.sets); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepCustomEx:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var r customExerciseState
				if err := rows.Scan(&r.id, &r.ownerID, &r.deleted, &r.kind); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
				}
				state.customExercises[r.id] = &r
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepRoutines:
			if err := scanSimpleState(br, state.routines); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepFolders:
			if err := scanSimpleState(br, state.routineFolders); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepBodyWeights:
			if err := scanSimpleState(br, state.bodyWeights); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepReactions:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var r reactionState
				if err := rows.Scan(&r.id, &r.ownerID, &r.workoutID, &r.setID, &r.removed); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
				}
				state.reactions[r.id] = &r
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepComments:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var c commentState
				if err := rows.Scan(&c.id, &c.ownerID, &c.targetOwnerID, &c.workoutID, &c.text, &c.deleted); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
				}
				state.comments[c.id] = &c
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepCommentCounts:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var wid uuid.UUID
				var n int
				if err := rows.Scan(&wid, &n); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
				}
				state.commentCounts[wid] = n
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepExerciseNotes:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var id uuid.UUID
				var exerciseID uuid.UUID
				if err := rows.Scan(&id, &exerciseID); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
				}
				state.exerciseNotes[id] = exerciseID
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepExerciseSettings:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var id uuid.UUID
				var exerciseID uuid.UUID
				if err := rows.Scan(&id, &exerciseID); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
				}
				state.exerciseSettings[id] = exerciseID
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, err
			}
		case stepInboxMarks:
			rows, err := br.Query()
			if err != nil {
				_ = br.Close()
				return nil, err
			}
			for rows.Next() {
				var id uuid.UUID
				var key string
				if err := rows.Scan(&id, &key); err != nil {
					rows.Close()
					_ = br.Close()
					return nil, err
				}
				state.inboxMarks[id] = key
			}
			if err := rows.Err(); err != nil {
				_ = br.Close()
				return nil, err
			}
		}
	}
	if err := br.Close(); err != nil {
		return nil, err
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
		if r.setID != nil {
			if _, ok := state.sets[*r.setID]; !ok {
				missingSets[*r.setID] = struct{}{}
			}
		}
	}
	for _, c := range state.comments {
		if _, ok := state.workouts[c.workoutID]; !ok {
			missingWorkouts[c.workoutID] = struct{}{}
		}
	}

	if len(missingWorkouts) > 0 || len(missingEntries) > 0 || len(missingSets) > 0 {
		fb := &pgx.Batch{}
		var fSteps []step
		if len(missingWorkouts) > 0 {
			fb.Queue(`SELECT id, owner_id, deleted, private, source, finished_at FROM workouts WHERE id = ANY($1)`, setToSlice(missingWorkouts))
			fSteps = append(fSteps, stepWorkouts)
		}
		if len(missingEntries) > 0 {
			fb.Queue(`SELECT id, owner_id, workout_id, deleted FROM exercise_entries WHERE id = ANY($1)`, setToSlice(missingEntries))
			fSteps = append(fSteps, stepEntries)
		}
		if len(missingSets) > 0 {
			fb.Queue(`SELECT id, owner_id, workout_id, entry_id, deleted, completed_at, other_completed_at FROM sets WHERE id = ANY($1)`, setToSlice(missingSets))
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
				return nil, err
			}
		}
		if err := fbr.Close(); err != nil {
			return nil, err
		}
	}

	return state, nil
}

func scanWorkoutsState(br pgx.BatchResults, dst map[uuid.UUID]*workoutState) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var w workoutState
		if err := rows.Scan(&w.id, &w.ownerID, &w.deleted, &w.private, &w.source, &w.finishedAt); err != nil {
			rows.Close()
			return err
		}
		w.wasVisible = w.visible()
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
		if err := rows.Scan(&s.id, &s.ownerID, &s.workoutID, &s.entryID, &s.deleted, &s.completedAt, &s.otherCompletedAt); err != nil {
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
		return applyDelete(userID, op, state, takeRev, now, batch, touchedWorkouts)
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
		return applyReactionUpsert(userID, op, state, takeRev, now, batch)
	case EntityComment:
		return applyCommentUpsert(userID, op, state, takeRev, now, batch)
	case EntityExerciseNote:
		return applyExerciseNoteUpsert(userID, op, state, takeRev, now, batch), nil
	case EntityExerciseSetting:
		return applyExerciseSettingUpsert(userID, op, state, takeRev, now, batch), nil
	case EntityInboxMark:
		return applyInboxMarkUpsert(userID, op, state, takeRev, now, batch), nil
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
) (OpResult, error) {
	switch op.entity {
	case EntityWorkout:
		w, ok := state.workouts[op.id]
		if ok && w.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "workout belongs to another user"), nil
		}
		rev := takeRev()
		if !ok || w.deleted {
			return OpResult{OpID: op.raw.OpID, Status: "applied"}, nil
		}
		w.deleted = true
		w.changed = true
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
		return OpResult{OpID: op.raw.OpID, Status: "applied"}, nil

	case EntityExerciseEntry:
		e, ok := state.entries[op.id]
		if ok && e.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "exerciseEntry belongs to another user"), nil
		}
		_ = takeRev()
		if !ok || e.deleted {
			return OpResult{OpID: op.raw.OpID, Status: "applied"}, nil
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
		return OpResult{OpID: op.raw.OpID, Status: "applied"}, nil

	case EntitySet:
		s, ok := state.sets[op.id]
		if ok && s.ownerID != userID {
			return reject(op.raw.OpID, "forbidden", "set belongs to another user"), nil
		}
		_ = takeRev()
		if !ok || s.deleted {
			return OpResult{OpID: op.raw.OpID, Status: "applied"}, nil
		}
		s.deleted = true
		batch.Queue(`UPDATE sets SET deleted = true, updated_at = $1 WHERE id = $2`, now, op.id)
		touchedWorkouts[s.workoutID] = struct{}{}
		return OpResult{OpID: op.raw.OpID, Status: "applied"}, nil

	case EntityRoutine:
		return applySimpleDelete(userID, op, state.routines, "routines", takeRev, now, batch), nil
	case EntityRoutineFolder:
		return applySimpleDelete(userID, op, state.routineFolders, "routine_folders", takeRev, now, batch), nil
	case EntityBodyWeight:
		return applySimpleDelete(userID, op, state.bodyWeights, "body_weights", takeRev, now, batch), nil
	case EntityComment:
		c, ok := state.comments[op.id]
		if ok && c.ownerID != userID && c.targetOwnerID != userID {
			return reject(op.raw.OpID, "forbidden", "comment belongs to another user"), nil
		}
		_ = takeRev()
		if !ok || c.deleted {
			return OpResult{OpID: op.raw.OpID, Status: "applied"}, nil
		}
		// Works while the workout is private or deleted too. Otherwise the
		// comment would come back with the workout.
		c.deleted = true
		batch.Queue(`UPDATE comments SET deleted = true, text = '' WHERE id = $1`, op.id)
		return OpResult{OpID: op.raw.OpID, Status: "applied"}, state.touchSocial(c.workoutID)

	default:
		return reject(op.raw.OpID, "invalid", "entity cannot be deleted"), nil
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

// updateBuilder builds a dynamic UPDATE statement with deterministic column
// order and no wasted allocations on INSERT paths.
type updateBuilder struct {
	sb   strings.Builder
	args []any
}

func (b *updateBuilder) init(prefix string, capArgs int) {
	b.sb.Grow(len(prefix) + capArgs*24 + 24)
	b.sb.WriteString(prefix)
	b.args = make([]any, 0, capArgs)
}

func (b *updateBuilder) set(col string, val any) {
	if len(b.args) > 0 {
		b.sb.WriteString(", ")
	}
	b.args = append(b.args, val)
	b.sb.WriteString(col)
	b.sb.WriteString(" = $")
	var numBuf [20]byte
	b.sb.Write(strconv.AppendInt(numBuf[:0], int64(len(b.args)), 10))
}

func (b *updateBuilder) finish(whereCol string, id any) (string, []any) {
	b.args = append(b.args, id)
	b.sb.WriteString(" WHERE ")
	b.sb.WriteString(whereCol)
	b.sb.WriteString(" = $")
	var numBuf [20]byte
	b.sb.Write(strconv.AppendInt(numBuf[:0], int64(len(b.args)), 10))
	return b.sb.String(), b.args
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
	const (
		fDisplayName uint16 = 1 << iota
		fWeightUnit
		fPrivateByDefault
	)
	var (
		mask             uint16
		displayName      string
		weightUnit       string
		privateByDefault = state.privateByDefault
	)
	for k, v := range op.fields {
		switch k {
		case "displayName":
			s, ok := parseText(v, 1, 50)
			if !ok {
				return reject(op.raw.OpID, "invalid", "displayName must be 1 to 50 characters")
			}
			displayName = s
			mask |= fDisplayName
		case "weightUnit":
			s, ok := parseJSONString(v)
			if !ok || !isValidWeightUnit(s) {
				return reject(op.raw.OpID, "invalid", "weightUnit must be \"kg\" or \"lb\"")
			}
			weightUnit = s
			mask |= fWeightUnit
		case "privateByDefault":
			b, ok := parseBool(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "privateByDefault must be a boolean")
			}
			privateByDefault = b
			mask |= fPrivateByDefault
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}
	rev := takeRev()
	if mask&fDisplayName != 0 {
		state.displayNameSet = true
	}
	state.privateByDefault = privateByDefault

	var ub updateBuilder
	ub.init("UPDATE profiles SET ", bits.OnesCount16(mask)+3)
	if mask&fDisplayName != 0 {
		ub.set("display_name", displayName)
	}
	if mask&fWeightUnit != 0 {
		ub.set("weight_unit", weightUnit)
	}
	if mask&fPrivateByDefault != 0 {
		ub.set("private_by_default", privateByDefault)
	}
	ub.set("rev", rev)
	ub.set("updated_at", now)
	sql, args := ub.finish("user_id", userID)
	batch.Queue(sql, args...)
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
	const (
		fTitle uint16 = 1 << iota
		fNotes
		fStartedAt
		fFinishedAt
		fRoutineID
		fPrivate
	)
	var (
		mask       uint16
		title      string
		notes      *string
		startedAt  time.Time
		finishedAt *time.Time
		routineID  *uuid.UUID
		source     = "app"
		private    bool
	)
	if exists {
		private = existing.private
	}

	for k, v := range op.fields {
		switch k {
		case "title":
			s, ok := parseText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "title must be 1 to 100 characters")
			}
			title = s
			mask |= fTitle
		case "notes":
			s, ok := parseNullableText(v, 0, 2000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "notes must be up to 2000 characters or null")
			}
			notes = s
			mask |= fNotes
		case "startedAt":
			t, ok := parseTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "startedAt must be an RFC 3339 timestamp")
			}
			startedAt = t
			mask |= fStartedAt
		case "finishedAt":
			t, ok := parseNullableTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "finishedAt must be an RFC 3339 timestamp or null")
			}
			finishedAt = t
			mask |= fFinishedAt
		case "routineId":
			u, ok := parseNullableUUID(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "routineId must be a UUID or null")
			}
			routineID = u
			mask |= fRoutineID
		case "source":
			s, ok := parseJSONString(v)
			if !ok || !isValidWorkoutSource(s) {
				return reject(op.raw.OpID, "invalid", "source must be \"app\" or \"hevy\"")
			}
			if exists && s != existing.source {
				return reject(op.raw.OpID, "invalid", "source is immutable")
			}
			source = s
		case "private":
			b, ok := parseBool(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "private must be a boolean")
			}
			private = b
			mask |= fPrivate
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}
	// An older app, or a phone that hasn't heard of a new default, doesn't say
	// who can see its workout. Imports are always as shared as they were.
	if !exists && mask&fPrivate == 0 && source == "app" {
		private = state.privateByDefault
	}

	rev := takeRev()
	if !exists {
		state.workouts[op.id] = &workoutState{id: op.id, ownerID: userID, source: source, private: private, finishedAt: finishedAt, changed: true}
		batch.Queue(
			`INSERT INTO workouts (id, owner_id, rev, deleted, updated_at, title, notes, started_at, finished_at, routine_id, source, private)
			 VALUES ($1, $2, $3, false, $4, $5, $6, $7, $8, $9, $10, $11)`,
			op.id, userID, rev, now, title, notes, startedAt, finishedAt, routineID, source, private)
	} else {
		existing.private = private
		existing.changed = true
		if mask&fFinishedAt != 0 {
			existing.finishedAt = finishedAt
		}
		var ub updateBuilder
		ub.init("UPDATE workouts SET ", bits.OnesCount16(mask)+3)
		if mask&fTitle != 0 {
			ub.set("title", title)
		}
		if mask&fNotes != 0 {
			ub.set("notes", notes)
		}
		if mask&fStartedAt != 0 {
			ub.set("started_at", startedAt)
		}
		if mask&fFinishedAt != 0 {
			ub.set("finished_at", finishedAt)
		}
		if mask&fRoutineID != 0 {
			ub.set("routine_id", routineID)
		}
		if mask&fPrivate != 0 {
			ub.set("private", private)
		}
		ub.set("rev", rev)
		ub.set("updated_at", now)
		sql, args := ub.finish("id", op.id)
		batch.Queue(sql, args...)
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
	const (
		fExerciseID uint16 = 1 << iota
		fPosition
		fSupersetGroup
		fRestSeconds
		fSides
		fNotes
	)
	var (
		mask          uint16
		exerciseID    uuid.UUID
		position      int32
		supersetGroup *int32
		restSeconds   *int32
		sides         *int32
		notes         *string
	)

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
			mask |= fExerciseID
		case "position":
			n, ok := parseInt32(v, 0, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "position must be a non-negative integer")
			}
			position = n
			mask |= fPosition
		case "supersetGroup":
			n, ok := parseNullableInt32(v, math.MinInt32, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "supersetGroup must be an integer or null")
			}
			supersetGroup = n
			mask |= fSupersetGroup
		case "restSeconds":
			n, ok := parseNullableInt32(v, 0, 3600)
			if !ok {
				return reject(op.raw.OpID, "invalid", "restSeconds must be 0 to 3600 or null")
			}
			restSeconds = n
			mask |= fRestSeconds
		case "sides":
			n, ok := parseNullableInt32(v, 1, 2)
			if !ok {
				return reject(op.raw.OpID, "invalid", "sides must be 1, 2 or null")
			}
			sides = n
			mask |= fSides
		case "notes":
			s, ok := parseNullableText(v, 0, 2000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "notes must be up to 2000 characters or null")
			}
			notes = s
			mask |= fNotes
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
		var ub updateBuilder
		ub.init("UPDATE exercise_entries SET ", bits.OnesCount16(mask)+2)
		if mask&fExerciseID != 0 {
			ub.set("exercise_id", exerciseID)
		}
		if mask&fPosition != 0 {
			ub.set("position", position)
		}
		if mask&fSupersetGroup != 0 {
			ub.set("superset_group", supersetGroup)
		}
		if mask&fRestSeconds != 0 {
			ub.set("rest_seconds", restSeconds)
		}
		if mask&fSides != 0 {
			ub.set("sides", sides)
		}
		if mask&fNotes != 0 {
			ub.set("notes", notes)
		}
		ub.set("updated_at", now)
		sql, args := ub.finish("id", op.id)
		batch.Queue(sql, args...)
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

	const (
		fPosition uint16 = 1 << iota
		fType
		fWeightG
		fReps
		fDurationS
		fDistanceM
		fRPE
		fCompletedAt
		fPRKinds
		fSide
		fOtherWeightG
		fOtherReps
		fOtherCompletedAt
	)
	var (
		mask        uint16
		position    int32
		setType     = "normal"
		weightG     *int32
		reps        *int32
		durationS   *int32
		distanceM   *int32
		rpe         *float64
		completedAt *time.Time
		prKinds     = []string{}

		side             *string
		otherWeightG     *int32
		otherReps        *int32
		otherCompletedAt *time.Time
	)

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
			mask |= fPosition
		case "type":
			s, ok := parseJSONString(v)
			if !ok || !isValidSetType(s) {
				return reject(op.raw.OpID, "invalid", "type must be normal, warmup, drop, or failure")
			}
			setType = s
			mask |= fType
		case "weightG":
			n, ok := parseNullableInt32(v, -500_000, 1_000_000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "weightG must be -500000 to 1000000 or null")
			}
			weightG = n
			mask |= fWeightG
		case "reps":
			n, ok := parseNullableInt32(v, 0, 1000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "reps must be 0 to 1000 or null")
			}
			reps = n
			mask |= fReps
		case "durationS":
			n, ok := parseNullableInt32(v, 0, 86_400)
			if !ok {
				return reject(op.raw.OpID, "invalid", "durationS must be 0 to 86400 or null")
			}
			durationS = n
			mask |= fDurationS
		case "distanceM":
			n, ok := parseNullableInt32(v, 0, 1_000_000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "distanceM must be 0 to 1000000 or null")
			}
			distanceM = n
			mask |= fDistanceM
		case "rpe":
			f, ok := parseNullableRPE(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "rpe must be 1 to 10 in steps of 0.5 or null")
			}
			rpe = f
			mask |= fRPE
		case "completedAt":
			t, ok := parseNullableTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "completedAt must be an RFC 3339 timestamp or null")
			}
			completedAt = t
			mask |= fCompletedAt
		case "prKinds":
			arr, ok := parsePRKinds(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "prKinds must be an array of valid PR kinds")
			}
			prKinds = arr
			mask |= fPRKinds
		case "side":
			s, ok := parseNullableSide(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "side must be left, right, leftOnly, rightOnly or null")
			}
			side = s
			mask |= fSide
		case "otherWeightG":
			n, ok := parseNullableInt32(v, -500_000, 1_000_000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "otherWeightG must be -500000 to 1000000 or null")
			}
			otherWeightG = n
			mask |= fOtherWeightG
		case "otherReps":
			n, ok := parseNullableInt32(v, 0, 1000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "otherReps must be 0 to 1000 or null")
			}
			otherReps = n
			mask |= fOtherReps
		case "otherCompletedAt":
			t, ok := parseNullableTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "otherCompletedAt must be an RFC 3339 timestamp or null")
			}
			otherCompletedAt = t
			mask |= fOtherCompletedAt
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	_ = takeRev()
	if !exists {
		state.sets[op.id] = &setState{
			id:               op.id,
			ownerID:          userID,
			workoutID:        parentWorkoutID,
			entryID:          parentEntryID,
			completedAt:      completedAt,
			otherCompletedAt: otherCompletedAt,
		}
		batch.Queue(
			`INSERT INTO sets (id, owner_id, workout_id, entry_id, deleted, updated_at, position, type, weight_g, reps, duration_s, distance_m, rpe, completed_at, pr_kinds, side, other_weight_g, other_reps, other_completed_at)
			 VALUES ($1, $2, $3, $4, false, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
			op.id, userID, parentWorkoutID, parentEntryID, now, position, setType, weightG, reps, durationS, distanceM, rpe, completedAt, prKinds, side, otherWeightG, otherReps, otherCompletedAt)
	} else {
		if mask&fCompletedAt != 0 {
			existing.completedAt = completedAt
		}
		if mask&fOtherCompletedAt != 0 {
			existing.otherCompletedAt = otherCompletedAt
		}
		var ub updateBuilder
		ub.init("UPDATE sets SET ", bits.OnesCount16(mask)+2)
		if mask&fPosition != 0 {
			ub.set("position", position)
		}
		if mask&fType != 0 {
			ub.set("type", setType)
		}
		if mask&fWeightG != 0 {
			ub.set("weight_g", weightG)
		}
		if mask&fReps != 0 {
			ub.set("reps", reps)
		}
		if mask&fDurationS != 0 {
			ub.set("duration_s", durationS)
		}
		if mask&fDistanceM != 0 {
			ub.set("distance_m", distanceM)
		}
		if mask&fRPE != 0 {
			ub.set("rpe", rpe)
		}
		if mask&fCompletedAt != 0 {
			ub.set("completed_at", completedAt)
		}
		if mask&fPRKinds != 0 {
			ub.set("pr_kinds", prKinds)
		}
		if mask&fSide != 0 {
			ub.set("side", side)
		}
		if mask&fOtherWeightG != 0 {
			ub.set("other_weight_g", otherWeightG)
		}
		if mask&fOtherReps != 0 {
			ub.set("other_reps", otherReps)
		}
		if mask&fOtherCompletedAt != 0 {
			ub.set("other_completed_at", otherCompletedAt)
		}
		ub.set("updated_at", now)
		sql, args := ub.finish("id", op.id)
		batch.Queue(sql, args...)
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

	const (
		fName uint16 = 1 << iota
		fEquipment
		fPrimaryMuscles
		fSecondaryMuscles
		fArchived
		fSides
	)
	var (
		mask             uint16
		name             string
		kind             string
		equipment        *string
		primaryMuscles   = []string{}
		secondaryMuscles = []string{}
		archived         bool
		sides            = int32(1)
	)

	for k, v := range op.fields {
		switch k {
		case "name":
			s, ok := parseText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "name must be 1 to 100 characters")
			}
			name = s
			mask |= fName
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
			mask |= fEquipment
		case "primaryMuscles":
			arr, ok := parseMuscles(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "primaryMuscles must be an array of muscle names")
			}
			primaryMuscles = arr
			mask |= fPrimaryMuscles
		case "secondaryMuscles":
			arr, ok := parseMuscles(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "secondaryMuscles must be an array of muscle names")
			}
			secondaryMuscles = arr
			mask |= fSecondaryMuscles
		case "archived":
			b, ok := parseBool(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "archived must be a boolean")
			}
			archived = b
			mask |= fArchived
		case "sides":
			n, ok := parseInt32(v, 1, 2)
			if !ok {
				return reject(op.raw.OpID, "invalid", "sides must be 1 or 2")
			}
			sides = n
			mask |= fSides
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	rev := takeRev()
	// New ones count too: a workout friends already have can name an exercise
	// that only arrives now.
	state.changedExercises = append(state.changedExercises, op.id)
	if !exists {
		state.customExercises[op.id] = &customExerciseState{id: op.id, ownerID: userID, kind: kind}
		batch.Queue(
			`INSERT INTO custom_exercises (id, owner_id, rev, deleted, updated_at, name, kind, equipment, primary_muscles, secondary_muscles, archived, sides)
			 VALUES ($1, $2, $3, false, $4, $5, $6, $7, $8, $9, $10, $11)`,
			op.id, userID, rev, now, name, kind, equipment, primaryMuscles, secondaryMuscles, archived, sides)
	} else {
		var ub updateBuilder
		ub.init("UPDATE custom_exercises SET ", bits.OnesCount16(mask)+3)
		if mask&fName != 0 {
			ub.set("name", name)
		}
		if mask&fEquipment != 0 {
			ub.set("equipment", equipment)
		}
		if mask&fPrimaryMuscles != 0 {
			ub.set("primary_muscles", primaryMuscles)
		}
		if mask&fSecondaryMuscles != 0 {
			ub.set("secondary_muscles", secondaryMuscles)
		}
		if mask&fArchived != 0 {
			ub.set("archived", archived)
		}
		if mask&fSides != 0 {
			ub.set("sides", sides)
		}
		ub.set("rev", rev)
		ub.set("updated_at", now)
		sql, args := ub.finish("id", op.id)
		batch.Queue(sql, args...)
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

	const (
		fName uint16 = 1 << iota
		fPosition
	)
	var (
		mask     uint16
		name     string
		position int32
	)

	for k, v := range op.fields {
		switch k {
		case "name":
			s, ok := parseText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "name must be 1 to 100 characters")
			}
			name = s
			mask |= fName
		case "position":
			n, ok := parseInt32(v, 0, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "position must be a non-negative integer")
			}
			position = n
			mask |= fPosition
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
		var ub updateBuilder
		ub.init("UPDATE routine_folders SET ", bits.OnesCount16(mask)+3)
		if mask&fName != 0 {
			ub.set("name", name)
		}
		if mask&fPosition != 0 {
			ub.set("position", position)
		}
		ub.set("rev", rev)
		ub.set("updated_at", now)
		sql, args := ub.finish("id", op.id)
		batch.Queue(sql, args...)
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

	const (
		fName uint16 = 1 << iota
		fFolderID
		fPosition
		fNotes
		fExercises
		fWeekdays
		fRightSides
	)
	var (
		mask      uint16
		name      string
		folderID  *uuid.UUID
		position  int32
		notes     *string
		exercises []byte
		weekdays  = []int32{}
		right     = []byte("[]")
	)

	for k, v := range op.fields {
		switch k {
		case "name":
			s, ok := parseText(v, 1, 100)
			if !ok {
				return reject(op.raw.OpID, "invalid", "name must be 1 to 100 characters")
			}
			name = s
			mask |= fName
		case "folderId":
			u, ok := parseNullableUUID(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "folderId must be a UUID or null")
			}
			folderID = u
			mask |= fFolderID
		case "position":
			n, ok := parseInt32(v, 0, math.MaxInt32)
			if !ok {
				return reject(op.raw.OpID, "invalid", "position must be a non-negative integer")
			}
			position = n
			mask |= fPosition
		case "notes":
			s, ok := parseNullableText(v, 0, 2000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "notes must be up to 2000 characters or null")
			}
			notes = s
			mask |= fNotes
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
			mask |= fExercises
		case "weekdays":
			days, ok := parseWeekdays(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "weekdays must be different integers from 1 (Monday) to 7 (Sunday)")
			}
			weekdays = days
			mask |= fWeekdays
		case "rightSides":
			items, err := parseRightSides(v)
			if err != nil {
				return reject(op.raw.OpID, "invalid", err.Error())
			}
			enc, err := json.Marshal(items)
			if err != nil {
				return reject(op.raw.OpID, "invalid", "invalid rightSides")
			}
			right = enc
			mask |= fRightSides
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}

	rev := takeRev()
	if !exists {
		state.routines[op.id] = &simpleRowState{id: op.id, ownerID: userID}
		batch.Queue(
			`INSERT INTO routines (id, owner_id, rev, deleted, updated_at, name, folder_id, position, notes, exercises, weekdays, right_sides)
			 VALUES ($1, $2, $3, false, $4, $5, $6, $7, $8, $9, $10, $11)`,
			op.id, userID, rev, now, name, folderID, position, notes, exercises, weekdays, right)
	} else {
		var ub updateBuilder
		ub.init("UPDATE routines SET ", bits.OnesCount16(mask)+3)
		if mask&fName != 0 {
			ub.set("name", name)
		}
		if mask&fFolderID != 0 {
			ub.set("folder_id", folderID)
		}
		if mask&fPosition != 0 {
			ub.set("position", position)
		}
		if mask&fNotes != 0 {
			ub.set("notes", notes)
		}
		if mask&fExercises != 0 {
			ub.set("exercises", exercises)
		}
		if mask&fWeekdays != 0 {
			ub.set("weekdays", weekdays)
		}
		if mask&fRightSides != 0 {
			ub.set("right_sides", right)
		}
		ub.set("rev", rev)
		ub.set("updated_at", now)
		sql, args := ub.finish("id", op.id)
		batch.Queue(sql, args...)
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

	const (
		fMeasuredAt uint16 = 1 << iota
		fWeightG
	)
	var (
		mask       uint16
		measuredAt time.Time
		weightG    int32
	)

	for k, v := range op.fields {
		switch k {
		case "measuredAt":
			t, ok := parseTimestamp(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "measuredAt must be an RFC 3339 timestamp")
			}
			measuredAt = t
			mask |= fMeasuredAt
		case "weightG":
			n, ok := parseInt32(v, 1, 500_000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "weightG must be 1 to 500000")
			}
			weightG = n
			mask |= fWeightG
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
		var ub updateBuilder
		ub.init("UPDATE body_weights SET ", bits.OnesCount16(mask)+3)
		if mask&fMeasuredAt != 0 {
			ub.set("measured_at", measuredAt)
		}
		if mask&fWeightG != 0 {
			ub.set("weight_g", weightG)
		}
		ub.set("rev", rev)
		ub.set("updated_at", now)
		sql, args := ub.finish("id", op.id)
		batch.Queue(sql, args...)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyExerciseNoteUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	exerciseID, exists := state.exerciseNotes[op.id]
	if _, ok := op.fields["exerciseId"]; !exists && !ok {
		return reject(op.raw.OpID, "not_found", "exerciseNote not found and exerciseId is required to create")
	}

	var text *string
	setText := false
	for k, v := range op.fields {
		switch k {
		case "exerciseId":
			id, ok := parseJSONUUID(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "exerciseId must be a UUID")
			}
			if exists && id != exerciseID {
				return reject(op.raw.OpID, "invalid", "exerciseId can't change")
			}
			exerciseID = id
		case "text":
			t, ok := parseNullableText(v, 0, 2000)
			if !ok {
				return reject(op.raw.OpID, "invalid", "text must be null or at most 2000 characters")
			}
			text, setText = t, true
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}
	// Anyone can work out the ID of someone else's note, so nobody may take it
	// before its owner does.
	if op.id != ExerciseNoteID(userID, exerciseID) {
		return reject(op.raw.OpID, "invalid", "exerciseNote.id must be made from the owner and exerciseId")
	}

	rev := takeRev()
	switch {
	case !exists:
		state.exerciseNotes[op.id] = exerciseID
		batch.Queue(
			`INSERT INTO exercise_notes (id, owner_id, rev, updated_at, exercise_id, text) VALUES ($1, $2, $3, $4, $5, $6)`,
			op.id, userID, rev, now, exerciseID, text)
	case setText:
		batch.Queue(`UPDATE exercise_notes SET text = $1, rev = $2, updated_at = $3 WHERE id = $4`, text, rev, now, op.id)
	default:
		batch.Queue(`UPDATE exercise_notes SET rev = $1, updated_at = $2 WHERE id = $3`, rev, now, op.id)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyExerciseSettingUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	exerciseID, exists := state.exerciseSettings[op.id]
	if !exists {
		for _, k := range []string{"exerciseId", "doneAs"} {
			if _, ok := op.fields[k]; !ok {
				return reject(op.raw.OpID, "not_found", "exerciseSetting not found, and "+k+" is required to create it")
			}
		}
	}

	doneAs := ""
	for k, v := range op.fields {
		switch k {
		case "exerciseId":
			id, ok := parseJSONUUID(v)
			if !ok {
				return reject(op.raw.OpID, "invalid", "exerciseId must be a UUID")
			}
			if exists && id != exerciseID {
				return reject(op.raw.OpID, "invalid", "exerciseId can't change")
			}
			exerciseID = id
		case "doneAs":
			if err := json.Unmarshal(v, &doneAs); err != nil || !isValidDoneAs(doneAs) {
				return reject(op.raw.OpID, "invalid", "doneAs must be once, each, leftRight, left or right")
			}
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}
	// As with a note, nobody may take the ID before its owner does.
	if op.id != ExerciseSettingID(userID, exerciseID) {
		return reject(op.raw.OpID, "invalid", "exerciseSetting.id must be made from the owner and exerciseId")
	}

	rev := takeRev()
	switch {
	case !exists:
		state.exerciseSettings[op.id] = exerciseID
		batch.Queue(
			`INSERT INTO exercise_settings (id, owner_id, rev, updated_at, exercise_id, done_as) VALUES ($1, $2, $3, $4, $5, $6)`,
			op.id, userID, rev, now, exerciseID, doneAs)
	case doneAs != "":
		batch.Queue(`UPDATE exercise_settings SET done_as = $1, rev = $2, updated_at = $3 WHERE id = $4`, doneAs, rev, now, op.id)
	default:
		batch.Queue(`UPDATE exercise_settings SET rev = $1, updated_at = $2 WHERE id = $3`, rev, now, op.id)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

// applyInboxMarkUpsert moves a mark forward. The later time always wins, so a
// phone that was offline can't make something unread again.
func applyInboxMarkUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) OpResult {
	key, exists := state.inboxMarks[op.id]
	if _, ok := op.fields["key"]; !ok && !exists {
		return reject(op.raw.OpID, "not_found", "inboxMark not found, and key is required to create it")
	}

	var seenAt, clearedAt *time.Time
	for k, v := range op.fields {
		switch k {
		case "key":
			var s string
			if err := json.Unmarshal(v, &s); err != nil || !isValidInboxKey(s) {
				return reject(op.raw.OpID, "invalid", "key must be 1 to 100 letters, digits, hyphens and colons")
			}
			if exists && s != key {
				return reject(op.raw.OpID, "invalid", "key can't change")
			}
			key = s
		case "seenAt", "clearedAt":
			t, ok := parseNullableTimestamp(v)
			if !ok || t == nil {
				return reject(op.raw.OpID, "invalid", k+" must be a timestamp")
			}
			// A phone with a fast clock mustn't hide what hasn't happened yet.
			if t.After(now) {
				t = &now
			}
			if k == "seenAt" {
				seenAt = t
			} else {
				clearedAt = t
			}
		default:
			return reject(op.raw.OpID, "invalid", fmt.Sprintf("unknown field %q", k))
		}
	}
	// As with a note, nobody may take the ID before its owner does.
	if op.id != InboxMarkID(userID, key) {
		return reject(op.raw.OpID, "invalid", "inboxMark.id must be made from the owner and key")
	}

	rev := takeRev()
	if !exists {
		state.inboxMarks[op.id] = key
		batch.Queue(
			`INSERT INTO inbox_marks (id, owner_id, rev, updated_at, key, seen_at, cleared_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			op.id, userID, rev, now, key, seenAt, clearedAt)
	} else {
		// GREATEST skips nulls.
		batch.Queue(
			`UPDATE inbox_marks SET seen_at = GREATEST(seen_at, $1), cleared_at = GREATEST(cleared_at, $2), rev = $3, updated_at = $4 WHERE id = $5`,
			seenAt, clearedAt, rev, now, op.id)
	}
	return OpResult{OpID: op.raw.OpID, Status: "applied"}
}

func applyReactionUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) (OpResult, error) {
	existing, exists := state.reactions[op.id]
	refuse := func(code, msg string) (OpResult, error) { return reject(op.raw.OpID, code, msg), nil }
	applied := OpResult{OpID: op.raw.OpID, Status: "applied"}

	// Order 3: forbidden.
	if exists && existing.ownerID != userID {
		return refuse("forbidden", "reaction belongs to another user")
	}

	// Taking a reaction back works whatever state the workout and set are in.
	// Otherwise it would come back when they do.
	if exists && len(op.fields) == 1 {
		if gone, ok := parseBool(op.fields["removed"]); ok && gone {
			rev := takeRev()
			if existing.removed {
				return applied, nil
			}
			existing.removed = true
			if existing.setID != nil {
				batch.Queue(`UPDATE reactions SET removed = true, rev = $1, updated_at = $2 WHERE id = $3`, rev, now, op.id)
			} else {
				batch.Queue(`UPDATE workout_reactions SET removed = true, updated_at = $1 WHERE id = $2`, now, op.id)
			}
			return applied, state.touchSocial(existing.workoutID)
		}
	}

	var workoutID uuid.UUID
	setID := op.refSet
	switch {
	case exists:
		workoutID, setID = existing.workoutID, existing.setID
	case op.refWorkout != nil:
		workoutID = *op.refWorkout
	default:
		return refuse("not_found", "reaction not found and workoutId is required to create")
	}
	if w, ok := state.workouts[workoutID]; ok && w.ownerID == userID {
		return refuse("invalid", "cannot react to your own workout")
	}
	workout, err := state.workoutForSocial(userID, workoutID)
	if err != nil {
		return OpResult{}, err
	}
	if workout == nil {
		return refuse("forbidden", "workout is not available")
	}

	// Order 4 skipped for reactions: a deleted workout is not available, and a
	// deleted set fails order 6.

	// Order 6: field values, immutability, and the target set.
	removed := exists && existing.removed
	var emoji *string
	for k, v := range op.fields {
		switch k {
		case "workoutId":
			if *op.refWorkout != workoutID {
				return refuse("invalid", "workoutId is immutable")
			}
		case "setId":
			if (op.refSet == nil) != (setID == nil) || (setID != nil && *op.refSet != *setID) {
				return refuse("invalid", "setId is immutable")
			}
		case "removed":
			b, ok := parseBool(v)
			if !ok {
				return refuse("invalid", "removed must be a boolean")
			}
			removed = b
		case "emoji":
			e, ok := parseJSONString(v)
			if !ok || !isValidReactionEmoji(e) {
				return refuse("invalid", "emoji is not one of the supported reactions")
			}
			emoji = &e
		default:
			return refuse("invalid", fmt.Sprintf("unknown field %q", k))
		}
	}
	if setID != nil {
		set, ok := state.sets[*setID]
		if !ok || set.deleted || set.workoutID != workoutID || set.completedAt == nil {
			return refuse("invalid", "target set is not a live completed set in that workout")
		}
	}

	if exists {
		rev := takeRev()
		existing.removed = removed
		if setID != nil {
			batch.Queue(`UPDATE reactions SET removed = $1, emoji = COALESCE($2, emoji), rev = $3, updated_at = $4 WHERE id = $5`,
				removed, emoji, rev, now, op.id)
		} else {
			batch.Queue(`UPDATE workout_reactions SET removed = $1, emoji = COALESCE($2, emoji), updated_at = $3 WHERE id = $4`,
				removed, emoji, now, op.id)
		}
		return applied, state.touchSocial(workoutID)
	}

	// The ID is what limits a person to one reaction per target.
	wantID := WorkoutReactionID(userID, workoutID)
	if setID != nil {
		wantID = SetReactionID(userID, *setID)
	}
	if op.id != wantID {
		return refuse("invalid", "reaction id does not match its author and target")
	}
	rev := takeRev()
	if emoji == nil {
		e := DefaultReactionEmoji
		emoji = &e
	}
	state.reactions[op.id] = &reactionState{
		id: op.id, ownerID: userID, workoutID: workoutID, setID: setID, removed: removed,
	}
	if setID != nil {
		batch.Queue(
			`INSERT INTO reactions (id, owner_id, target_owner_id, workout_id, set_id, emoji, removed, rev, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
			op.id, userID, workout.ownerID, workoutID, *setID, *emoji, removed, rev, now)
	} else {
		batch.Queue(
			`INSERT INTO workout_reactions (id, owner_id, target_owner_id, workout_id, emoji, removed, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			op.id, userID, workout.ownerID, workoutID, *emoji, removed, now)
	}
	return applied, state.touchSocial(workoutID)
}

func applyCommentUpsert(userID uuid.UUID, op *parsedOp, state *pushState, takeRev func() int64, now time.Time, batch *pgx.Batch) (OpResult, error) {
	existing, exists := state.comments[op.id]
	refuse := func(code, msg string) (OpResult, error) { return reject(op.raw.OpID, code, msg), nil }

	// Order 3: forbidden.
	if exists && existing.ownerID != userID {
		return refuse("forbidden", "comment belongs to another user")
	}
	// Order 4: deleted.
	if exists && existing.deleted {
		return rejectDeleted(op.raw.OpID, EntityComment, op.id), nil
	}
	// Order 5: not_found.
	var workout *workoutState
	if !exists {
		for _, req := range []string{"workoutId", "text"} {
			if _, ok := op.fields[req]; !ok {
				return refuse("not_found", "comment not found and "+req+" is required to create")
			}
		}
		var err error
		workout, err = state.workoutForSocial(userID, *op.refWorkout)
		if err != nil {
			return OpResult{}, err
		}
		if workout == nil {
			return refuse("forbidden", "workout is not available")
		}
	}

	// Order 6: field values and immutability.
	var text string
	for k, v := range op.fields {
		switch k {
		case "workoutId":
			if exists && *op.refWorkout != existing.workoutID {
				return refuse("invalid", "workoutId is immutable")
			}
		case "text":
			t, ok := parseText(v, 1, MaxCommentRunes)
			if !ok || strings.TrimSpace(t) == "" {
				return refuse("invalid", fmt.Sprintf("text must be 1 to %d characters and not blank", MaxCommentRunes))
			}
			if exists && t != existing.text {
				return refuse("invalid", "text is immutable")
			}
			text = t
		default:
			return refuse("invalid", fmt.Sprintf("unknown field %q", k))
		}
	}
	if exists {
		_ = takeRev()
		return OpResult{OpID: op.raw.OpID, Status: "applied"}, nil
	}

	workoutID := workout.id
	if state.commentCounts[workoutID] >= MaxCommentsPerWorkout {
		return refuse("invalid", fmt.Sprintf("at most %d comments per person on one workout", MaxCommentsPerWorkout))
	}
	state.commentCounts[workoutID]++
	_ = takeRev()
	state.comments[op.id] = &commentState{id: op.id, ownerID: userID, targetOwnerID: workout.ownerID, workoutID: workoutID, text: text}
	batch.Queue(
		`INSERT INTO comments (id, owner_id, target_owner_id, workout_id, text, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
		op.id, userID, workout.ownerID, workoutID, text, now)
	return OpResult{OpID: op.raw.OpID, Status: "applied"}, state.touchSocial(workoutID)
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
			`SELECT user_id, display_name, weight_unit, private_by_default, updated_at FROM profiles WHERE user_id = $1`,
			userID).Scan(&p.ID, &p.DisplayName, &p.WeightUnit, &p.PrivateByDefault, &updatedAt)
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
		var exJSON, rightJSON []byte
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, updated_at, name, folder_id, position, notes, exercises, weekdays, right_sides
			 FROM routines WHERE id = $1 AND owner_id = $2 AND NOT deleted`,
			id, userID).Scan(&rt.ID, &rt.OwnerID, &updatedAt, &rt.Name, &rt.FolderID, &rt.Position, &rt.Notes, &exJSON, &rt.Weekdays, &rightJSON)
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
		if err := json.Unmarshal(rightJSON, &rt.RightSides); err != nil {
			return nil, err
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

	case EntityExerciseNote:
		key := currentCacheKey{entity: EntityExerciseNote, id: id}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var n ExerciseNote
		var updatedAt time.Time
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, updated_at, exercise_id, text FROM exercise_notes WHERE id = $1 AND owner_id = $2`,
			id, userID).Scan(&n.ID, &n.OwnerID, &updatedAt, &n.ExerciseID, &n.Text)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		n.UpdatedAt = Timestamp(updatedAt)
		cache.rows[key] = n
		return n, nil

	case EntityExerciseSetting:
		key := currentCacheKey{entity: EntityExerciseSetting, id: id}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var n ExerciseSetting
		var updatedAt time.Time
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, updated_at, exercise_id, done_as FROM exercise_settings WHERE id = $1 AND owner_id = $2`,
			id, userID).Scan(&n.ID, &n.OwnerID, &updatedAt, &n.ExerciseID, &n.DoneAs)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		n.UpdatedAt = Timestamp(updatedAt)
		cache.rows[key] = n
		return n, nil

	case EntityInboxMark:
		key := currentCacheKey{entity: EntityInboxMark, id: id}
		if v, ok := cache.rows[key]; ok {
			return v, nil
		}
		var n InboxMark
		var updatedAt time.Time
		var seenAt, clearedAt *time.Time
		err := tx.QueryRow(ctx,
			`SELECT id, owner_id, updated_at, key, seen_at, cleared_at FROM inbox_marks WHERE id = $1 AND owner_id = $2`,
			id, userID).Scan(&n.ID, &n.OwnerID, &updatedAt, &n.Key, &seenAt, &clearedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			cache.rows[key] = nil
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		n.UpdatedAt = Timestamp(updatedAt)
		n.SeenAt, n.ClearedAt = tsPtr(seenAt), tsPtr(clearedAt)
		cache.rows[key] = n
		return n, nil

	default:
		return nil, nil
	}
}

func loadOwnedLiveWorkout(ctx context.Context, tx pgx.Tx, userID, workoutID uuid.UUID) (any, error) {
	var w Workout
	var updatedAt, startedAt time.Time
	var finishedAt *time.Time
	err := tx.QueryRow(ctx,
		`SELECT id, owner_id, private, updated_at, title, notes, started_at, finished_at, routine_id, source
		 FROM workouts WHERE id = $1 AND owner_id = $2 AND NOT deleted`,
		workoutID, userID).Scan(&w.ID, &w.OwnerID, &w.Private, &updatedAt, &w.Title, &w.Notes, &startedAt, &finishedAt, &w.RoutineID, &w.Source)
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
	// Every client gets the newest shape here. Older ones ignore what they
	// don't know, and all of it is the caller's own.
	if _, err := attachWorkoutChildren(ctx, tx, userID, ws, true, true); err != nil {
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
