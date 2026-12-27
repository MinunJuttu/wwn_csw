package opentablemap

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"unicode/utf8"
)

const dungeonDataLimit = 10 << 20

var errDungeonLimit = errors.New("Превышен лимит подземелья")

// Count only live records. Undo can retain superseded descriptions until restart.
// Shared references (e.g. duplicated icons) contribute their bytes once.
func dungeonUsage(tx *sql.Tx, id string) (int, int, int, error) {
	var used, rooms, objects int
	err := tx.QueryRow(`SELECT
 COALESCE(SUM(length(CAST(body AS BLOB))),0) +
 (SELECT COALESCE(SUM(length(CAST(description AS BLOB))),0)
 FROM otm_descriptions INDEXED BY otm_text_bytes
 WHERE dungeon=?1 AND ref IN (SELECT ref FROM otm_parts WHERE dungeon=?1 AND ref IS NOT NULL)),
 COUNT(CASE WHEN kind='rooms' THEN 1 END),COUNT(CASE WHEN kind='objects' THEN 1 END)
 FROM otm_parts INDEXED BY otm_part_bytes WHERE dungeon=?1`, id).Scan(&used, &rooms, &objects)
	return used, rooms, objects, err
}

func checkDungeonText(kind, text string) error {
	limit := 100000
	switch kind {
	case "objects":
		limit = 20000
	case "rooms":
		// New room descriptions serialize separate fields. Legacy text is plain.
		var fields map[string]string
		if json.Unmarshal([]byte(text), &fields) == nil && fields != nil {
			for key, value := range fields {
				max := 100000
				if key == "text" {
					max = 50000
				}
				if utf8.RuneCountInString(value) > max {
					return fmt.Errorf("%w. Поле комнаты — до %d символов", errDungeonLimit, max)
				}
			}
			return nil
		}
		limit = 50000
	}
	if utf8.RuneCountInString(text) > limit {
		return fmt.Errorf("%w. Описание — до %d символов", errDungeonLimit, limit)
	}
	return nil
}

func checkDungeonChange(tx *sql.Tx, id string, c dungeonChange) error {
	if c.Body == nil {
		return nil
	}
	if memo, ok := c.Body["memo"].(string); ok && utf8.RuneCountInString(memo) > 100000 {
		return fmt.Errorf("%w. Пометка — до 100 000 символов", errDungeonLimit)
	}
	if c.Kind == "meta" {
		grid, _ := c.Body["grid"].(map[string]any)
		step := 50.0
		if grid != nil {
			n, _ := grid["step"].(json.Number)
			step, _ = n.Float64()
			if step < 2 || step > 32768 {
				return errInvalidPart
			}
		}
		if grid != nil || c.Body["image"] == "" {
			for _, k := range []string{"width", "height"} {
				n, _ := c.Body[k].(json.Number)
				dimension, _ := n.Float64()
				if dimension > 200*step {
					return fmt.Errorf("%w. Сетка — до 200 × 200 клеток", errDungeonLimit)
				}
			}
		}
	}
	if c.Text != nil {
		return checkDungeonText(c.Kind, *c.Text)
	}
	owner := descriptionOwner(c.Kind, c.Body)
	if desc, ok := owner["description"].(map[string]any); ok {
		key, _ := desc["ref"].(string)
		// Reusing an existing reference on another record must enforce its field limit.
		var text string
		err := tx.QueryRow(`SELECT description FROM otm_descriptions WHERE dungeon=? AND ref=?
  AND NOT EXISTS(SELECT 1 FROM otm_parts WHERE dungeon=? AND kind=? AND id=? AND ref=?)`, id, key, id, c.Kind, c.ID, key).Scan(&text)
		if err == nil {
			return checkDungeonText(c.Kind, text)
		}
		if err != sql.ErrNoRows {
			return err
		}
	}
	return nil
}
