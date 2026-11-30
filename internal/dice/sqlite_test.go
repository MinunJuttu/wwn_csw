//go:build diceintegration

package dice

import (
	"bytes"
	"database/sql"
	"encoding/json"
	_ "modernc.org/sqlite"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
)

func TestSQLiteLifecycle(t *testing.T) {
	db, e := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	s, e := newService(db, false, "test-hash", func(h, p string) bool { return h == "test-hash" && p == "test-password" })
	if e != nil {
		t.Fatal(e)
	}
	request := func(method, path string, data any, cookie *http.Cookie) *httptest.ResponseRecorder {
		b, _ := json.Marshal(data)
		r := httptest.NewRequest(method, "/dice/api/"+path, bytes.NewReader(b))
		r.Header.Set("X-Dice-Request", "1")
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		s.route(w, r)
		return w
	}
	getRoll := func(w *httptest.ResponseRecorder) Roll {
		t.Helper()
		var r Roll
		if w.Code != 200 && w.Code != 201 {
			t.Fatalf("status %d: %s", w.Code, w.Body.String())
		}
		if e := json.Unmarshal(w.Body.Bytes(), &r); e != nil {
			t.Fatal(e)
		}
		return r
	}
	ordinary := getRoll(request("POST", "roll", Input{Dice: []int{2, 6, 100}}, nil))
	if ordinary.Proposed || ordinary.RolledAt == nil || len(ordinary.Results) != 3 {
		t.Fatal(ordinary)
	}
	proposal := getRoll(request("POST", "propose", Input{Dice: []int{6, 20}, Title: "Проверка"}, nil))
	if proposal.Results != nil || proposal.RolledAt != nil || !proposal.Proposed {
		t.Fatal(proposal)
	}
	before, e := s.history(t.Context(), "", "")
	if e != nil || len(before) != 1 {
		t.Fatalf("%+v %v", before, e)
	}
	const count = 10
	out := make([]Roll, count)
	var wg sync.WaitGroup
	for i := range out {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			r, e := s.execute(t.Context(), proposal.ID)
			if e != nil {
				t.Error(e)
				return
			}
			out[i] = r
		}(i)
	}
	wg.Wait()
	for _, r := range out {
		if r.RolledAt == nil || r.Title != proposal.Title || !reflect.DeepEqual(r.Results, out[0].Results) || *r.RolledAt != *out[0].RolledAt {
			t.Fatal("proposal was changed or rerolled")
		}
	}
	after, e := s.history(t.Context(), "", "")
	if e != nil || len(after) != 2 {
		t.Fatalf("%+v %v", after, e)
	}
	if w := request("DELETE", "rolls/"+proposal.ID, nil, nil); w.Code != 403 {
		t.Fatal(w.Code)
	}
	login := request("POST", "admin/login", map[string]string{"password": "test-password"}, nil)
	if login.Code != 200 || len(login.Result().Cookies()) != 1 {
		t.Fatal(login.Body.String())
	}
	cookie := login.Result().Cookies()[0]
	if w := request("DELETE", "rolls/"+proposal.ID, nil, cookie); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := request("POST", "rolls/"+proposal.ID+"/execute", nil, nil); w.Code != 404 {
		t.Fatal(w.Code)
	}
}
