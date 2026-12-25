package presentation_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"testing"
)

func clonePlanMap(t *testing.T, plan map[string]any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(plan)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func testFurniture(id, roomID string, x float64) map[string]any {
	return map[string]any{
		"id": id, "name": "并发测试家具", "category": "table", "roomId": roomID,
		"position": []float64{x, 0, -1.2}, "rotationY": 0,
		"dimensions": []float64{0.4, 0.5, 0.4},
	}
}

func appendPlanFurniture(t *testing.T, plan map[string]any, item map[string]any) {
	t.Helper()
	items, _ := plan["furniture"].([]any)
	plan["furniture"] = append(items, item)
}

func putFloorplanRaw(serverURL, token string, plan map[string]any) (int, []byte, error) {
	raw, err := json.Marshal(plan)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequest(http.MethodPut, serverURL+"/api/floorplan", bytes.NewReader(raw))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res.StatusCode, body, nil
}

func TestFloorplanOptimisticConcurrency(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")

	status, original, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", admin, nil)
	if status != http.StatusOK {
		t.Fatalf("get floorplan: %d %s", status, raw)
	}
	first := clonePlanMap(t, original)
	appendPlanFurniture(t, first, testFurniture("furn-conflict-a", "room-living", -1))
	status, saved, raw := env.jsonRequest(t, http.MethodPut, "/api/floorplan", admin, first)
	if status != http.StatusOK || num(t, saved["floorplanVersion"]) != num(t, original["floorplanVersion"])+1 {
		t.Fatalf("first save: %d %s", status, raw)
	}

	stale := clonePlanMap(t, original)
	appendPlanFurniture(t, stale, testFurniture("furn-conflict-b", "room-living", -1.5))
	if status, _, raw := env.jsonRequest(t, http.MethodPut, "/api/floorplan", admin, stale); status != http.StatusConflict {
		t.Fatalf("stale save status=%d body=%s", status, raw)
	}
	zeroVersion := clonePlanMap(t, original)
	zeroVersion["floorplanVersion"] = float64(0)
	if status, _, raw := env.jsonRequest(t, http.MethodPut, "/api/floorplan", admin, zeroVersion); status != http.StatusConflict {
		t.Fatalf("zero-version save must be rejected, status=%d body=%s", status, raw)
	}
	missingVersion := clonePlanMap(t, original)
	delete(missingVersion, "floorplanVersion")
	if status, _, raw := env.jsonRequest(t, http.MethodPut, "/api/floorplan", admin, missingVersion); status != http.StatusConflict {
		t.Fatalf("missing-version save must be rejected, status=%d body=%s", status, raw)
	}
	status, current, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", admin, nil)
	if status != http.StatusOK || num(t, current["floorplanVersion"]) != num(t, saved["floorplanVersion"]) {
		t.Fatalf("conflict changed persisted floorplan: %d %s", status, raw)
	}
	if planHasFurniture(current, "furn-conflict-a") == false || planHasFurniture(current, "furn-conflict-b") == true {
		t.Fatalf("conflict overwrote or dropped data: %s", raw)
	}

	pa := clonePlanMap(t, current)
	appendPlanFurniture(t, pa, testFurniture("furn-race-a", "room-living", -0.55))
	pb := clonePlanMap(t, current)
	appendPlanFurniture(t, pb, testFurniture("furn-race-b", "room-living", -0.05))
	type result struct {
		status int
		body   []byte
		err    error
	}
	results := make(chan result, 2)
	var wg sync.WaitGroup
	for _, plan := range []map[string]any{pa, pb} {
		wg.Add(1)
		go func(p map[string]any) {
			defer wg.Done()
			code, body, err := putFloorplanRaw(env.server.URL, admin, p)
			results <- result{status: code, body: body, err: err}
		}(plan)
	}
	wg.Wait()
	close(results)
	okCount, conflictCount := 0, 0
	for res := range results {
		if res.err != nil {
			t.Fatal(res.err)
		}
		switch res.status {
		case http.StatusOK:
			okCount++
		case http.StatusConflict:
			conflictCount++
		default:
			t.Fatalf("concurrent save unexpected status=%d body=%s", res.status, res.body)
		}
	}
	if okCount != 1 || conflictCount != 1 {
		t.Fatalf("concurrent saves ok=%d conflict=%d", okCount, conflictCount)
	}
	status, finalPlan, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", admin, nil)
	if status != http.StatusOK || num(t, finalPlan["floorplanVersion"]) != num(t, current["floorplanVersion"])+1 {
		t.Fatalf("final floorplan version: %d %s", status, raw)
	}
	raceA, raceB := planHasFurniture(finalPlan, "furn-race-a"), planHasFurniture(finalPlan, "furn-race-b")
	if raceA == raceB || !planHasFurniture(finalPlan, "furn-conflict-a") {
		t.Fatalf("concurrent save lost data raceA=%v raceB=%v body=%s", raceA, raceB, raw)
	}
}

func planHasFurniture(plan map[string]any, id string) bool {
	items, _ := plan["furniture"].([]any)
	for _, item := range items {
		if item.(map[string]any)["id"] == id {
			return true
		}
	}
	return false
}

func TestFloorplanStructuralValidation(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	status, base, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", admin, nil)
	if status != http.StatusOK {
		t.Fatalf("get floorplan: %d %s", status, raw)
	}

	cases := []struct {
		name   string
		mutate func(plan map[string]any)
	}{
		{"schemaVersion zero", func(p map[string]any) { p["schemaVersion"] = float64(0) }},
		{"schemaVersion unsupported", func(p map[string]any) { p["schemaVersion"] = float64(2) }},
		{"unit not meters", func(p map[string]any) { p["unit"] = "cm" }},
		{"duplicate room id", func(p map[string]any) {
			rooms := p["rooms"].([]any)
			rooms[1].(map[string]any)["id"] = rooms[0].(map[string]any)["id"]
		}},
		{"room inverted bounds", func(p map[string]any) {
			bounds := p["rooms"].([]any)[0].(map[string]any)["bounds"].(map[string]any)
			bounds["minX"] = bounds["maxX"].(float64) + 1
		}},
		{"room out of range", func(p map[string]any) {
			bounds := p["rooms"].([]any)[0].(map[string]any)["bounds"].(map[string]any)
			bounds["maxX"] = 101.0
		}},
		{"duplicate wall id", func(p map[string]any) {
			walls := p["walls"].([]any)
			walls[1].(map[string]any)["id"] = walls[0].(map[string]any)["id"]
		}},
		{"wall out of range", func(p map[string]any) {
			p["walls"].([]any)[0].(map[string]any)["start"].([]any)[0] = -101.0
		}},
		{"wall outside rooms", func(p map[string]any) {
			wall := p["walls"].([]any)[0].(map[string]any)
			wall["start"] = []any{-20.0, -20.0}
			wall["end"] = []any{-19.0, -20.0}
		}},
		{"wall zero length", func(p map[string]any) {
			wall := p["walls"].([]any)[0].(map[string]any)
			start := wall["start"].([]any)
			wall["end"] = []any{start[0], start[1]}
		}},
		{"wall nonpositive thickness", func(p map[string]any) {
			p["walls"].([]any)[0].(map[string]any)["thickness"] = 0.0
		}},
		{"duplicate furniture id", func(p map[string]any) {
			items := p["furniture"].([]any)
			items[1].(map[string]any)["id"] = items[0].(map[string]any)["id"]
		}},
		{"furniture nonpositive dimension", func(p map[string]any) {
			item := p["furniture"].([]any)[0].(map[string]any)
			item["dimensions"].([]any)[1] = 0.0
		}},
		{"furniture position out of range", func(p map[string]any) {
			item := p["furniture"].([]any)[0].(map[string]any)
			item["position"].([]any)[0] = 101.0
		}},
		{"furniture unknown room", func(p map[string]any) {
			p["furniture"].([]any)[0].(map[string]any)["roomId"] = "room-missing"
		}},
		{"furniture missing name", func(p map[string]any) {
			p["furniture"].([]any)[0].(map[string]any)["name"] = ""
		}},
		{"furniture outside room", func(p map[string]any) {
			item := p["furniture"].([]any)[0].(map[string]any)
			item["position"] = []any{0.55, 2.25, 0.0}
		}},
		{"furniture overlap", func(p map[string]any) {
			for _, raw := range p["furniture"].([]any) {
				item := raw.(map[string]any)
				if item["id"] == "furn-table" {
					item["position"] = []any{-2.1, 0.0, 1.55}
				}
			}
		}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			plan := clonePlanMap(t, base)
			tc.mutate(plan)
			status, body, raw := env.jsonRequest(t, http.MethodPut, "/api/floorplan", admin, plan)
			if status != http.StatusBadRequest || body["error"] == "" {
				t.Fatalf("case %q status=%d body=%s", tc.name, status, raw)
			}
		})
	}
	status, after, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", admin, nil)
	if status != http.StatusOK || num(t, after["floorplanVersion"]) != num(t, base["floorplanVersion"]) {
		t.Fatalf("invalid floorplan writes must not persist: %d %s", status, raw)
	}
}
