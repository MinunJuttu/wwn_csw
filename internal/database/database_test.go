package database

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestSessionIndexMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	check := func(db *sql.DB) {
		t.Helper()
		var count int
		if err := db.QueryRow(`SELECT count(*) FROM pragma_index_list('sessions') WHERE name='idx_sessions_token_hash'`).Scan(&count); err != nil || count != 0 {
			t.Fatal("redundant session index", err)
		}
		if err := db.QueryRow(`SELECT count(*) FROM pragma_index_list('sessions') AS l
    JOIN pragma_index_info(l.name) AS i WHERE l.origin='u' AND i.name='token_hash'`).Scan(&count); err != nil || count != 1 {
			t.Fatal("missing unique session index", err)
		}
	}
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	check(db)
	// Recreate the previous schema and exercise the migration with existing data.
	_, err = db.Exec(`CREATE INDEX idx_sessions_token_hash ON sessions(token_hash);
 INSERT INTO users(id,username,password_hash) VALUES(1,'player','dummy');
 INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(1,'a','2099-01-01T00:00:00Z'),(1,'b','2000-01-01T00:00:00Z');`)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		db, err = Open(path)
		if err != nil {
			t.Fatal(err)
		}
		check(db)
		var n int
		if err := db.QueryRow("SELECT count(*) FROM sessions WHERE user_id=1 AND token_hash IN ('a','b')").Scan(&n); err != nil || n != 2 {
			t.Fatal("migration changed session rows", err)
		}
		if _, err := db.Exec("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(1,'a','2099-01-01T00:00:00Z')"); err == nil {
			t.Fatal("duplicate token accepted")
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
