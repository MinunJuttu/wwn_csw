package opentablemap

import (
	"database/sql"
	"errors"
	"net/http"
	"sync"
	"time"
)

// Closing a generation wakes every waiter without waiting for network writes.
// Slow clients skip intermediate generations and read the newest snapshot.
type revisionEvents struct {
	mu      sync.Mutex
	changed chan struct{}
}

func (e *revisionEvents) subscribe() <-chan struct{} {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.changed == nil {
		e.changed = make(chan struct{})
	}
	return e.changed
}

func (e *revisionEvents) notify() {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.changed != nil {
		close(e.changed)
		e.changed = nil
	}
}

func (e *revisionEvents) serve(db *sql.DB, w http.ResponseWriter, r *http.Request, id string) {
	if _, ok := w.(http.Flusher); !ok {
		http.Error(w, "Streaming unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	send := func(message string) error {
		// Limit each write, but let the stream idle past Server.WriteTimeout.
		deadlineErr := controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if deadlineErr != nil && !errors.Is(deadlineErr, http.ErrNotSupported) {
			return deadlineErr
		}
		if _, err := w.Write([]byte(message)); err != nil {
			return err
		}
		if err := controller.Flush(); err != nil {
			return err
		}
		if deadlineErr == nil {
			return controller.SetWriteDeadline(time.Time{})
		}
		return nil
	}
	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()
	last := ""
	for {
		// Subscribe first so a commit during the SELECT or flush wakes us too.
		changed := e.subscribe()
		rev, err := revisions(r.Context(), db, id)
		if err != nil {
			return
		}
		if rev != last {
			if send("data: "+rev+"\n\n") != nil {
				return
			}
			last = rev
		}
	wait:
		for {
			select {
			case <-r.Context().Done():
				return
			case <-changed:
				break wait
			case <-ticker.C:
				if send(": heartbeat\n\n") != nil {
					return
				}
			}
		}
	}
}
