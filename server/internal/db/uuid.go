package db

import (
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

// uuidCodec moves github.com/google/uuid.UUID values to and from Postgres as
// 16 raw bytes.
//
// uuid.UUID implements sql.Scanner and driver.Valuer, and pgx prefers both
// over its own [16]byte handling. Without this codec, every scanned uuid is
// hex-encoded to a string by pgx and parsed back by uuid.Parse, and every uuid
// parameter is formatted as a string, rejected by the binary encoder (which
// builds an error with fmt.Sprintf), and then parsed again for the text form.
// A first-sync page scans about 5,000 uuids and a push encodes dozens.
type uuidCodec struct {
	pgtype.UUIDCodec
}

func (c uuidCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	if _, ok := target.(*uuid.UUID); ok && format == pgtype.BinaryFormatCode {
		return scanBinaryGoogleUUID{}
	}
	return c.UUIDCodec.PlanScan(m, oid, format, target)
}

func (c uuidCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	if _, ok := value.(uuid.UUID); ok && format == pgtype.BinaryFormatCode {
		return encodeBinaryGoogleUUID{}
	}
	return c.UUIDCodec.PlanEncode(m, oid, format, value)
}

type scanBinaryGoogleUUID struct{}

func (scanBinaryGoogleUUID) Scan(src []byte, dst any) error {
	if src == nil {
		// Same as uuid.UUID.Scan(nil): leave dst alone, no error.
		return nil
	}
	if len(src) != 16 {
		return fmt.Errorf("invalid length for uuid: %d", len(src))
	}
	p := dst.(*uuid.UUID)
	copy(p[:], src)
	return nil
}

type encodeBinaryGoogleUUID struct{}

func (encodeBinaryGoogleUUID) Encode(value any, buf []byte) ([]byte, error) {
	u := value.(uuid.UUID)
	return append(buf, u[:]...), nil
}

// registerTypes replaces the uuid and uuid[] types on a new connection's type
// map. uuid[] has to be re-registered too: its ArrayCodec points at the
// element *Type it was built with.
func registerTypes(m *pgtype.Map) {
	t := &pgtype.Type{Name: "uuid", OID: pgtype.UUIDOID, Codec: uuidCodec{}}
	m.RegisterType(t)
	m.RegisterType(&pgtype.Type{Name: "_uuid", OID: pgtype.UUIDArrayOID, Codec: &pgtype.ArrayCodec{ElementType: t}})
}
