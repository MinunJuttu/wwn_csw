package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/MinunJuttu/wwn_csw/internal/character"
	"github.com/MinunJuttu/wwn_csw/internal/database"
	"github.com/MinunJuttu/wwn_csw/internal/session"
	"github.com/MinunJuttu/wwn_csw/internal/user"
)

func TestLoadTemplatesRejectsInvalidPage(t *testing.T) {
	t.Chdir(t.TempDir())
	if err := os.Mkdir("templates", 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile("templates/index.html", []byte("{{if}}"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadTemplates(); err == nil || !strings.Contains(err.Error(), "index.html") {
		t.Fatalf("expected index.html parse error, got %v", err)
	}
}

func TestCharacterListsAndLegacySheet(t *testing.T) {
	t.Chdir("../..")
	pages, err := loadTemplates()
	if err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir()) // Rendering must no longer need the template files.
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	app := &application{templates: pages, users: user.NewStore(db), characters: character.NewStore(db)}
	owner, err := app.users.Create("owner", "dummy")
	if err != nil {
		t.Fatal(err)
	}
	other, err := app.users.Create("other", "dummy")
	if err != nil {
		t.Fatal(err)
	}
	id, err := app.characters.Create(owner, "Герой")
	if err != nil {
		t.Fatal(err)
	}
	const legacy = `{"attributes":{"strength":"12"},"hp":{"current":"5","max":"8"}}`
	if err := app.characters.Update(id, owner, "Герой", 2, "Маг", legacy); err != nil {
		t.Fatal(err)
	}
	list, err := app.characters.ListByUserID(owner)
	if err != nil || len(list) != 1 || list[0].ID != id || list[0].Data != "" || list[0].Class != "Маг" || list[0].Level != 2 || list[0].Name != "Герой" {
		t.Fatalf("owner list: %+v, %v", list, err)
	}
	all, err := app.characters.ListAllWithOwners()
	if err != nil || len(all) != 1 || all[0].Character != list[0] || all[0].OwnerUsername != "owner" {
		t.Fatalf("admin list: %+v, %v", all, err)
	}
	request := func(uid int64, path string, form url.Values, want int) string {
		t.Helper()
		method := "GET"
		if form != nil {
			method = "POST"
		}
		r := httptest.NewRequest(method, path, strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r = r.WithContext(context.WithValue(r.Context(), userContextKey, user.User{ID: uid}))
		w := httptest.NewRecorder()
		if path == "/characters" {
			app.charactersHandler(w, r)
		} else {
			app.characterHandler(w, r)
		}
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d", method, path, w.Code, want)
		}
		return w.Body.String()
	}
	for _, uid := range []int64{owner, other} {
		if strings.Contains(request(uid, "/characters", nil, 200), "Герой") != (uid == owner) {
			t.Fatal("wrong list for user", uid)
		}
	}
	path := fmt.Sprintf("/characters/%d", id)
	if !strings.Contains(request(owner, path, nil, 200), `value="12"`) {
		t.Fatal("missing legacy strength")
	}
	form := url.Values{"name": {"Герой"}, "level": {"2"}, "class": {"Маг"}, "strength": {"12"}, "hp_current": {"6"}, "hp_max": {"8"}, "player": {"Игрок"}}
	request(other, path, nil, 404)
	request(other, path, form, 404)
	c, err := app.characters.GetByIDWithOwner(id)
	if err != nil || c.Data != legacy {
		t.Fatalf("legacy sheet changed: %v", err)
	}
	request(owner, path, form, 303)
	if !strings.Contains(request(owner, path, nil, 200), "Игрок") {
		t.Fatal("saved change missing")
	}
	c, err = app.characters.GetByIDWithOwner(id)
	if err != nil {
		t.Fatal(err)
	}
	sheet, err := character.DecodeSheet(c.Data)
	if err != nil || sheet.Attributes.Strength != "12" || sheet.HP.Current != "6" || sheet.HP.Max != "8" {
		t.Fatalf("unexpected saved sheet: %s, %v", c.Data, err)
	}
}

func TestSessionAccess(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	app := &application{users: user.NewStore(db), sessions: session.NewStore(db)}
	uid, err := app.users.Create("player", "dummy")
	if err != nil {
		t.Fatal(err)
	}
	login := func() string {
		token, _, err := app.sessions.Create(uid)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	protected := app.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		u, ok := currentUser(r)
		if !ok || u.ID != uid || u.Username != "player" || u.PasswordHash != "" {
			t.Error("wrong user in context")
		}
		w.WriteHeader(http.StatusNoContent)
	})
	check := func(token string, logout bool, want int) {
		t.Helper()
		method, path, h := "GET", "/characters", protected
		if logout {
			method, path, h = "POST", "/logout", app.logoutHandler
		}
		r := httptest.NewRequest(method, path, nil)
		r.AddCookie(&http.Cookie{Name: sessionCookieName, Value: token})
		w := httptest.NewRecorder()
		h(w, r)
		if w.Code != want {
			t.Fatalf("status %d, want %d", w.Code, want)
		}
		if want == 303 {
			cookies := w.Result().Cookies()
			if w.Header().Get("Location") != "/login" || len(cookies) != 1 || cookies[0].Name != sessionCookieName || cookies[0].MaxAge >= 0 {
				t.Fatal("expected login redirect and cookie removal")
			}
		}
	}
	first, second := login(), login()
	check(first, false, 204)
	check(first, true, 303)
	check(first, false, 303)
	check(second, false, 204)
	if _, err := db.Exec(`UPDATE sessions SET expires_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')`); err != nil {
		t.Fatal(err)
	}
	check(second, false, 303)
	third := login()
	if _, err := db.Exec("DELETE FROM users WHERE id=?", uid); err != nil {
		t.Fatal(err)
	}
	check(third, false, 303)
}
