// Package dice implements the public dice roller and its moderation endpoints.
package dice

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const schema = `CREATE TABLE IF NOT EXISTS dice_rolls (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
 dice TEXT NOT NULL, results TEXT, proposed INTEGER NOT NULL CHECK(proposed IN (0,1)),
 created_at TEXT NOT NULL, rolled_at TEXT, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS dice_rolls_history ON dice_rolls(deleted, rolled_at DESC, id DESC);`
const columns = `id,title,description,dice,results,proposed,created_at,rolled_at`
const timeLayout = "2006-01-02T15:04:05.000000000Z"
const emptyMessage = "ты не выбрал кубики, дурачок"
const cookieName = "wwn_dice_admin"

var idPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)
var errInvalid = errors.New("Некорректный запрос")

type Input struct {
	Dice        []int  `json:"dice"`
	Title       string `json:"title"`
	Description string `json:"description"`
}
type Roll struct {
	ID string `json:"id"`
	Input
	Results   []int   `json:"results"`
	Proposed  bool    `json:"proposed"`
	CreatedAt string  `json:"created_at"`
	RolledAt  *string `json:"rolled_at"`
}
type Service struct {
	db            *sql.DB
	secure        bool
	hash          string
	check         func(string, string) bool
	mu            sync.Mutex
	writes        sync.Mutex
	historyRev    atomic.Uint64
	sessions      map[string]time.Time
	loginAttempts []time.Time
}

// Register mounts routes on the existing server and initializes only the dice table.
func Register(mux *http.ServeMux, db *sql.DB, secure bool, check func(string, string) bool) error {
	s, err := newService(db, secure, os.Getenv("DICE_ADMIN_PASSWORD_HASH"), check)
	if err != nil {
		return err
	}
	mux.HandleFunc("/dice", s.page)
	mux.HandleFunc("/dice/", s.route)
	return nil
}
func newService(db *sql.DB, secure bool, hash string, check func(string, string) bool) (*Service, error) {
	if _, err := db.Exec(schema); err != nil {
		return nil, fmt.Errorf("dice schema: %w", err)
	}
	s := &Service{db: db, secure: secure, hash: hash, check: check, sessions: map[string]time.Time{}}
	// Invalidate outstanding browser snapshots when this process restarts.
	s.historyRev.Store(uint64(time.Now().UnixNano()))
	return s, nil
}
func now() string { return time.Now().UTC().Format(timeLayout) }
func token(n int) (string, error) {
	b := make([]byte, n)
	_, err := rand.Read(b)
	return hex.EncodeToString(b), err
}
func valid(in *Input) error {
	if len(in.Dice) == 0 {
		return errors.New(emptyMessage)
	}
	if len(in.Dice) > 100 {
		return errors.New("Не больше 100 кубиков за один бросок")
	}
	for _, d := range in.Dice {
		switch d {
		case 2, 4, 6, 8, 10, 12, 20, 100:
		default:
			return errors.New("Неизвестный тип кубика")
		}
	}
	in.Title = strings.TrimSpace(in.Title)
	in.Description = strings.TrimSpace(in.Description)
	if utf8.RuneCountInString(in.Title) > 120 || utf8.RuneCountInString(in.Description) > 2000 {
		return errors.New("Название: до 120 символов; описание: до 2000")
	}
	return nil
}
func generate(ds []int) ([]int, error) {
	r := make([]int, len(ds))
	for i, d := range ds {
		n, e := rand.Int(rand.Reader, big.NewInt(int64(d)))
		if e != nil {
			return nil, e
		}
		r[i] = int(n.Int64()) + 1
	}
	return r, nil
}
func encoded(v []int) string { b, _ := json.Marshal(v); return string(b) }
func scan(row interface{ Scan(...any) error }) (Roll, error) {
	var r Roll
	var ds string
	var rs, at sql.NullString
	err := row.Scan(&r.ID, &r.Title, &r.Description, &ds, &rs, &r.Proposed, &r.CreatedAt, &at)
	if err != nil {
		return r, err
	}
	if err = json.Unmarshal([]byte(ds), &r.Dice); err != nil {
		return r, err
	}
	if rs.Valid {
		if err = json.Unmarshal([]byte(rs.String), &r.Results); err != nil {
			return r, err
		}
	}
	if at.Valid {
		r.RolledAt = &at.String
	}
	return r, nil
}
func (s *Service) get(ctx context.Context, id string) (Roll, error) {
	return scan(s.db.QueryRowContext(ctx, `SELECT `+columns+` FROM dice_rolls WHERE id=? AND deleted=0`, id))
}
func (s *Service) create(ctx context.Context, in Input, proposed bool) (Roll, error) {
	id, e := token(16)
	if e != nil {
		return Roll{}, e
	}
	r := Roll{ID: id, Input: in, Proposed: proposed, CreatedAt: now()}
	var result, at any
	if !proposed {
		r.Results, e = generate(in.Dice)
		if e != nil {
			return r, e
		}
		t := now()
		r.RolledAt = &t
		result = encoded(r.Results)
		at = t
	}
	s.writes.Lock()
	defer s.writes.Unlock()
	_, e = s.db.ExecContext(ctx, `INSERT INTO dice_rolls(id,title,description,dice,results,proposed,created_at,rolled_at) VALUES(?,?,?,?,?,?,?,?)`, id, in.Title, in.Description, encoded(in.Dice), result, proposed, r.CreatedAt, at)
	if e == nil && !proposed {
		s.historyRev.Add(1)
	}
	return r, e
}
func (s *Service) execute(ctx context.Context, id string) (Roll, error) {
	// Serialize local writers; conditional UPDATE is also atomic across processes.
	s.writes.Lock()
	defer s.writes.Unlock()
	r, e := s.get(ctx, id)
	if e != nil {
		return r, e
	}
	if r.RolledAt != nil {
		return r, nil
	}
	if !r.Proposed {
		return r, errInvalid
	}
	rs, e := generate(r.Dice)
	if e != nil {
		return r, e
	}
	_, e = s.db.ExecContext(ctx, `UPDATE dice_rolls SET results=?,rolled_at=? WHERE id=? AND proposed=1 AND rolled_at IS NULL AND deleted=0`, encoded(rs), now(), id)
	if e != nil {
		return r, e
	}
	s.historyRev.Add(1)
	return s.get(ctx, id)
}
func (s *Service) history(ctx context.Context, before, afterID string) ([]Roll, error) {
	query := `SELECT ` + columns + ` FROM dice_rolls WHERE deleted=0 AND rolled_at IS NOT NULL`
	args := []any{}
	if before != "" {
		query += ` AND (rolled_at < ? OR (rolled_at = ? AND id < ?))`
		args = append(args, before, before, afterID)
	}
	query += ` ORDER BY rolled_at DESC,id DESC LIMIT 51`
	rows, e := s.db.QueryContext(ctx, query, args...)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []Roll{}
	for rows.Next() {
		r, e := scan(rows)
		if e != nil {
			return nil, e
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
func send(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, message string) {
	send(w, status, map[string]string{"error": message})
}
func dbFail(w http.ResponseWriter, e error) {
	if errors.Is(e, sql.ErrNoRows) {
		fail(w, 404, "Бросок не найден или удалён")
		return
	}
	log.Printf("dice: %v", e)
	fail(w, 500, "Ошибка сервера. Попробуй позже.")
}
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if e := d.Decode(v); e != nil {
		fail(w, 400, "Некорректный запрос")
		return false
	}
	if e := d.Decode(new(any)); e != io.EOF {
		fail(w, 400, "Некорректный запрос")
		return false
	}
	return true
}
func method(w http.ResponseWriter, r *http.Request, m string) bool {
	if r.Method != m {
		w.Header().Set("Allow", m)
		fail(w, 405, "Метод не поддерживается")
		return false
	}
	return true
}
func (s *Service) page(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Method not allowed", 405)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	http.ServeFile(w, r, "templates/dice.html")
}
func (s *Service) route(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimPrefix(r.URL.Path, "/dice/")
	if p == "" {
		http.Redirect(w, r, "/dice", http.StatusSeeOther)
		return
	}
	if idPattern.MatchString(p) {
		s.page(w, r)
		return
	}
	if !strings.HasPrefix(p, "api/") {
		http.NotFound(w, r)
		return
	}
	p = strings.TrimPrefix(p, "api/")
	if r.Method != http.MethodGet && (r.Header.Get("X-Dice-Request") != "1" || r.Header.Get("Sec-Fetch-Site") == "cross-site" || r.Header.Get("Sec-Fetch-Site") == "same-site") {
		fail(w, 403, "Запрос запрещён")
		return
	}
	ctx := r.Context()
	switch p {
	case "history":
		if !method(w, r, "GET") {
			return
		}
		q := r.URL.Query()
		before, id := q.Get("before"), q.Get("id")
		if before != "" {
			if _, e := time.Parse(timeLayout, before); e != nil || !idPattern.MatchString(id) {
				fail(w, 400, "Некорректный курсор")
				return
			}
		}
		// Read before SELECT so a concurrent commit can only cause an extra refresh.
		rev := strconv.FormatUint(s.historyRev.Load(), 10)
		admin := s.isAdmin(r)
		if before == "" && q.Get("since") == rev {
			send(w, 200, map[string]bool{"unchanged": true, "admin": admin})
			return
		}
		rs, e := s.history(ctx, before, id)
		if e != nil {
			dbFail(w, e)
			return
		}
		more := len(rs) > 50
		if more {
			rs = rs[:50]
		}
		send(w, 200, map[string]any{"rolls": rs, "more": more, "admin": admin, "rev": rev})
	case "roll", "propose":
		if !method(w, r, "POST") {
			return
		}
		var in Input
		if !decode(w, r, &in) {
			return
		}
		if e := valid(&in); e != nil {
			fail(w, 400, e.Error())
			return
		}
		rr, e := s.create(ctx, in, p == "propose")
		if e != nil {
			dbFail(w, e)
			return
		}
		send(w, 201, rr)
	case "admin/login":
		s.login(w, r)
	case "admin/logout":
		if !method(w, r, "POST") {
			return
		}
		if c, e := r.Cookie(cookieName); e == nil {
			s.mu.Lock()
			delete(s.sessions, c.Value)
			s.mu.Unlock()
		}
		s.setCookie(w, "", -1)
		send(w, 200, map[string]bool{"admin": false})
	default:
		parts := strings.Split(p, "/")
		if len(parts) < 2 || len(parts) > 3 || parts[0] != "rolls" || !idPattern.MatchString(parts[1]) {
			fail(w, 404, "Не найдено")
			return
		}
		id := parts[1]
		if len(parts) == 2 && r.Method == "GET" {
			rr, e := s.get(ctx, id)
			if e != nil {
				dbFail(w, e)
				return
			}
			send(w, 200, rr)
			return
		}
		if len(parts) == 3 && parts[2] == "execute" {
			if !method(w, r, "POST") {
				return
			}
			rr, e := s.execute(ctx, id)
			if e != nil {
				dbFail(w, e)
				return
			}
			send(w, 200, rr)
			return
		}
		if len(parts) == 2 && r.Method == "DELETE" {
			if !s.isAdmin(r) {
				fail(w, 403, "Нужен пароль администратора")
				return
			}
			s.writes.Lock()
			res, e := s.db.ExecContext(ctx, `UPDATE dice_rolls SET deleted=1 WHERE id=? AND rolled_at IS NOT NULL AND deleted=0`, id)
			s.writes.Unlock()
			if e != nil {
				dbFail(w, e)
				return
			}
			n, e := res.RowsAffected()
			if e != nil {
				dbFail(w, e)
				return
			}
			if n == 0 {
				fail(w, 404, "Бросок не найден")
				return
			}
			s.historyRev.Add(1)
			send(w, 200, map[string]bool{"deleted": true})
			return
		}
		fail(w, 405, "Метод не поддерживается")
	}
}
func (s *Service) setCookie(w http.ResponseWriter, value string, age int) {
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: value, Path: "/dice", MaxAge: age, Secure: s.secure, HttpOnly: true, SameSite: http.SameSiteStrictMode})
}
func (s *Service) isAdmin(r *http.Request) bool {
	c, e := r.Cookie(cookieName)
	if e != nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.sessions[c.Value]
	if ok && time.Now().Before(t) {
		return true
	}
	delete(s.sessions, c.Value)
	return false
}
func (s *Service) login(w http.ResponseWriter, r *http.Request) {
	if !method(w, r, "POST") {
		return
	}
	if s.hash == "" || s.check == nil {
		fail(w, 503, "Пароль администратора не настроен")
		return
	}
	var in struct {
		Password string `json:"password"`
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.Password) > 72 || len(in.Password) == 0 {
		fail(w, 400, "Неверный пароль")
		return
	}
	t := time.Now()
	s.mu.Lock()
	keep := s.loginAttempts[:0]
	for _, a := range s.loginAttempts {
		if t.Sub(a) < time.Minute {
			keep = append(keep, a)
		}
	}
	s.loginAttempts = keep
	if len(keep) >= 5 {
		s.mu.Unlock()
		w.Header().Set("Retry-After", "60")
		fail(w, 429, "Слишком много попыток. Попробуй через минуту.")
		return
	}
	s.loginAttempts = append(s.loginAttempts, t)
	s.mu.Unlock()
	if !s.check(s.hash, in.Password) {
		fail(w, 401, "Неверный пароль")
		return
	}
	tok, e := token(32)
	if e != nil {
		dbFail(w, e)
		return
	}
	s.mu.Lock()
	for k, v := range s.sessions {
		if t.After(v) {
			delete(s.sessions, k)
		}
	}
	if c, e := r.Cookie(cookieName); e == nil {
		delete(s.sessions, c.Value)
	}
	s.sessions[tok] = t.Add(time.Hour)
	s.mu.Unlock()
	s.setCookie(w, tok, 3600)
	send(w, 200, map[string]bool{"admin": true})
}
