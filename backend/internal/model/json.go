package model

import (
	"encoding/json"

	"gorm.io/datatypes"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

// JSON keeps PostgreSQL JSONB semantics while avoiding SQLite NUMERIC
// affinity coercing scalar JSON values (such as 35) during tests.
type JSON struct{ datatypes.JSON }

func (JSON) GormDBDataType(db *gorm.DB, field *schema.Field) string {
	if db.Dialector.Name() == "sqlite" {
		return "TEXT"
	}
	return "jsonb"
}

func NewJSON(value any) JSON {
	if value == nil {
		return JSON{}
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return JSON{}
	}
	return JSON{JSON: datatypes.JSON(raw)}
}
