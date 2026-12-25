package main

import (
	"log"
	"path/filepath"

	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/gen"
)

func main() {
	out, err := filepath.Abs("internal/data/query")
	if err != nil {
		log.Fatal(err)
	}
	g := gen.NewGenerator(gen.Config{
		OutPath:      out,
		ModelPkgPath: "github.com/hstardawn/smart-home/backend/internal/model",
		Mode:         gen.WithQueryInterface,
	})
	g.ApplyBasic(
		model.UserRecord{},
		model.DeviceTypeRecord{},
		model.FloorplanRecord{},
		model.DeviceRecord{},
		model.DeviceHistoryRecord{},
		model.DeviceCommandRecord{},
		model.SceneRecord{},
		model.SceneExecutionRecord{},
		model.SceneActionExecutionRecord{},
		model.EnvironmentReadingRecord{},
		model.StrategyConfigRecord{},
		model.AutomationRuleRecord{},
		model.HabitSuggestionRecord{},
		model.OperationLogRecord{},
		model.NLSessionRecord{},
		model.ConfirmationRecord{},
	)
	g.Execute()
}
