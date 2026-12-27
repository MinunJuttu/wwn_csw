package opentablemap

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestDungeonTextLimits(t *testing.T) {
	for kind, n := range map[string]int{"objects": 20000, "meta": 100000, "rooms": 50000} {
		for _, extra := range []int{0, 1} {
			text := strings.Repeat("Я", n+extra)
			if kind == "rooms" {
				text = `{"text":"` + text + `","notes":"Секрет"}`
			}
			err := checkDungeonText(kind, text)
			if (extra == 0 && err != nil) || (extra == 1 && !errors.Is(err, errDungeonLimit)) {
				t.Fatal(kind, extra, err)
			}
		}
	}
}

func TestDungeonUsageAndRollback(t *testing.T) {
	db := testDB(t)
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", t.TempDir())
	mustExec(t, db, `CREATE TABLE opentablemap_state (id INTEGER PRIMARY KEY, rev INTEGER, body TEXT);
 INSERT INTO opentablemap_state VALUES(1,0,'{}')`)
	store, err := newDungeonStore(db)
	if err != nil {
		t.Fatal(err)
	}
	rev := 0
	patch := func(reject bool, changes ...dungeonChange) int {
		t.Helper()
		used, err := store.patchDungeon(db, "d", dungeonPatch{Rev: rev, Changes: changes})
		if reject {
			if !errors.Is(err, errDungeonLimit) {
				t.Fatal("expected limit", err)
			}
		} else {
			if err != nil {
				t.Fatal(err)
			}
			rev++
		}
		return used
	}
	meta := dungeonChange{Kind: "meta", ID: "d", Body: document{"id": "d", "name": "Зал", "image": "", "height": json.Number("10000"), "width": json.Number("10001")}}
	patch(true, meta)
	meta.Body["width"] = json.Number("10000")
	initial := patch(false, meta)
	var parts []dungeonChange
	for i := 0; i <= 2000; i++ {
		id := fmt.Sprint(i)
		parts = append(parts, dungeonChange{Kind: "objects", ID: id, Body: document{"id": id}})
	}
	patch(true, parts...)
	patch(false, parts[:2000]...)
	parts = nil
	for i := 0; i <= 300; i++ {
		id := fmt.Sprint(i)
		parts = append(parts, dungeonChange{Kind: "rooms", ID: id, Body: document{"id": id, "number": json.Number(fmt.Sprint(i + 1)), "name": "Зал", "rows": []any{[]any{json.Number("0"), json.Number("1"), json.Number("2")}}}})
	}
	patch(true, parts...)
	used := patch(false, parts[:300]...)
	if used <= initial {
		t.Fatal(used)
	}
	// Two records share one live description. Replacing the final reference frees its quota.
	text := "Секрет"
	note := dungeonChange{Kind: "objects", ID: "0", Body: document{"id": "0", "note": map[string]any{"description": map[string]any{"ref": "shared"}}}, Text: &text}
	withOne := patch(false, note)
	note.ID = "1"
	note.Body["id"] = "1"
	note.Text = nil
	withTwo := patch(false, note)
	if withOne-used != withTwo-withOne+len(text) {
		t.Fatal(used, withOne, withTwo)
	}
	patch(false, dungeonChange{Kind: "objects", ID: "0"})
	used = patch(false, dungeonChange{Kind: "objects", ID: "1"})
	change := func(id string, n int) dungeonChange {
		return dungeonChange{Kind: "geometry", ID: id, Body: document{"id": id, "cells": strings.Repeat("1", n)}}
	}
	n := (dungeonDataLimit-used)/2 - len(`{"cells":"","id":"a"}`)
	patch(false, change("a", n))
	patch(true, change("b", n+2))
	final := patch(false, change("b", n))
	if final < dungeonDataLimit-1 || final > dungeonDataLimit {
		t.Fatal(final)
	}
	d, err := loadDungeon(db, "d")
	if err != nil || d["bytes"] != final || d["rev"] != rev {
		t.Fatal(err, d["bytes"], d["rev"])
	}
}
