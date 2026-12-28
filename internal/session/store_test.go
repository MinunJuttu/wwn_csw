package session

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/MinunJuttu/wwn_csw/internal/database"
	"github.com/MinunJuttu/wwn_csw/internal/user"
)

func TestSessionExpiryAndCleanup(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	uid, err := user.NewStore(db).Create("player", "dummy")
	if err != nil {
		t.Fatal(err)
	}
	s := NewStore(db)
	token, expires, err := s.Create(uid)
	if err != nil {
		t.Fatal(err)
	}
	u, err := s.GetUser(token)
	if err != nil || u.ID != uid || u.Username != "player" || u.PasswordHash != "" {
		t.Fatal("unexpected session user", err)
	}

	// The stored expiry is in whole UTC seconds.
	boundary := expires.Truncate(time.Second)
	clean := func(now time.Time, want int64) {
		t.Helper()
		if n, err := s.DeleteExpired(now); err != nil || n != want {
			t.Fatalf("removed %d, want %d: %v", n, want, err)
		}
	}
	clean(boundary.Add(-time.Second), 0)
	clean(boundary, 1)
	if _, err := s.GetUser(token); !errors.Is(err, ErrNotFound) {
		t.Fatal("expired session accepted")
	}

	active, _, err := s.Create(uid)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 53; i++ {
		if _, err := db.Exec("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(?,?,?)", uid, i, "2000-01-01T00:00:00Z"); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	clean(now, 50)
	clean(now, 3)
	clean(now, 0)
	if _, err := s.GetUser(active); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("DELETE FROM users WHERE id=?", uid); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetUser(active); !errors.Is(err, ErrNotFound) {
		t.Fatal("removed user accepted")
	}
	var n int
	if err := db.QueryRow("SELECT count(*) FROM sessions").Scan(&n); err != nil || n != 0 {
		t.Fatal("sessions not removed by cascade", err)
	}
}
