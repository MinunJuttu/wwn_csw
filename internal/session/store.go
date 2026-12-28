package session

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/MinunJuttu/wwn_csw/internal/user"
)

var ErrNotFound = errors.New("session not found")

const Lifetime = 30 * 24 * time.Hour

type Store struct {
	db *sql.DB
}

func NewStore(db *sql.DB) *Store {
	return &Store{
		db: db,
	}
}

// Create создаёт новую сессию.
//
// В cookie браузера отправляется случайный token.
// В базе хранится только его SHA-256 хеш.
func (s *Store) Create(userID int64) (string, time.Time, error) {
	token, err := generateToken()
	if err != nil {
		return "", time.Time{}, err
	}

	tokenHash := hashToken(token)

	expiresAt := time.Now().
		UTC().
		Add(Lifetime)

	_, err = s.db.Exec(
		`
		INSERT INTO sessions (
			user_id,
			token_hash,
			expires_at
		)
		VALUES (?, ?, ?)
		`,
		userID,
		tokenHash,
		expiresAt.Format(time.RFC3339),
	)

	if err != nil {
		return "", time.Time{}, fmt.Errorf(
			"insert session: %w",
			err,
		)
	}

	return token, expiresAt, nil
}

// GetUser возвращает только поля пользователя, необходимые обработчикам.
func (s *Store) GetUser(token string) (user.User, error) {
	var u user.User
	err := s.db.QueryRow(`
		SELECT u.id, u.username
		FROM sessions AS s
		JOIN users AS u ON u.id = s.user_id
		WHERE s.token_hash = ? AND s.expires_at > ?
	`, hashToken(token), time.Now().UTC().Format(time.RFC3339)).Scan(&u.ID, &u.Username)
	if errors.Is(err, sql.ErrNoRows) {
		return user.User{}, ErrNotFound
	}
	if err != nil {
		return user.User{}, err
	}
	return u, nil
}

// DeleteExpired удаляет одну порцию, чтобы недолго удерживать блокировку записи.
func (s *Store) DeleteExpired(now time.Time) (int64, error) {
	result, err := s.db.Exec(`
		DELETE FROM sessions WHERE id IN (
			SELECT id FROM sessions WHERE expires_at <= ? LIMIT 50
		)
	`, now.UTC().Format(time.RFC3339))
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// Delete уничтожает конкретную сессию.
func (s *Store) Delete(token string) error {
	tokenHash := hashToken(token)

	_, err := s.db.Exec(
		`
		DELETE FROM sessions
		WHERE token_hash = ?
		`,
		tokenHash,
	)

	return err
}

func generateToken() (string, error) {
	bytes := make([]byte, 32)

	_, err := rand.Read(bytes)
	if err != nil {
		return "", fmt.Errorf(
			"generate random token: %w",
			err,
		)
	}

	return base64.RawURLEncoding.EncodeToString(bytes), nil
}

func hashToken(token string) string {
	hash := sha256.Sum256([]byte(token))

	return hex.EncodeToString(hash[:])
}
