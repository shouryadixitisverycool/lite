package db

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

func TestUUIDCodecRoundTrip(t *testing.T) {
	url := dbtest.NewDatabase(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	pool, err := Open(ctx, url, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	want := uuid.MustParse("0193f0a2-7c4e-7d10-8a2b-3c4d5e6f7a8b")
	var got uuid.UUID
	var ptr, nullPtr *uuid.UUID
	var many []uuid.UUID
	err = pool.QueryRow(ctx, `SELECT $1::uuid, $1::uuid, NULL::uuid, ARRAY[$1::uuid, $1::uuid]`, want).
		Scan(&got, &ptr, &nullPtr, &many)
	if err != nil {
		t.Fatal(err)
	}
	if got != want || ptr == nil || *ptr != want || nullPtr != nil || len(many) != 2 || many[1] != want {
		t.Fatalf("got %v %v %v %v", got, ptr, nullPtr, many)
	}

	// NULL into a non-pointer behaves like uuid.UUID.Scan(nil): no error,
	// value untouched.
	keep := want
	if err := pool.QueryRow(ctx, `SELECT NULL::uuid`).Scan(&keep); err != nil {
		t.Fatal(err)
	}
	if keep != want {
		t.Fatalf("NULL scan changed value to %v", keep)
	}

	// Parameters: a uuid, a nil and a non-nil *uuid.UUID (nullable foreign
	// keys like routine_id), and a uuid[] for = ANY.
	var eq, isNull, ptrEq, inList bool
	err = pool.QueryRow(ctx, `SELECT $1::uuid = $2::uuid, $3::uuid IS NULL, $4::uuid = $2::uuid, $2::uuid = ANY($5::uuid[])`,
		want, want.String(), (*uuid.UUID)(nil), &want, []uuid.UUID{uuid.Nil, want}).Scan(&eq, &isNull, &ptrEq, &inList)
	if err != nil {
		t.Fatal(err)
	}
	if !eq || !isNull || !ptrEq || !inList {
		t.Fatalf("encode: eq=%v isNull=%v ptrEq=%v inList=%v", eq, isNull, ptrEq, inList)
	}

	// Text format (simple protocol) still works through the stock codec.
	var txt uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT '`+want.String()+`'::uuid`, pgx.QueryExecModeSimpleProtocol).Scan(&txt); err != nil {
		t.Fatal(err)
	}
	if txt != want {
		t.Fatalf("simple protocol: got %v", txt)
	}
}
