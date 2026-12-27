package writer

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// NDJSONConfig configures the file writer.
type NDJSONConfig struct {
	Dir   string `yaml:"dir"`   // default "data"
	Fsync bool   `yaml:"fsync"` // fsync after every write (durable across power loss; slower)
}

// NDJSON appends rows to one file per table and UTC day: <dir>/<table>-YYYY-MM-DD.ndjson.
type NDJSON struct {
	cfg   NDJSONConfig
	now   func() time.Time
	mu    sync.Mutex
	files map[string]*os.File // table + day → open file
}

// NewNDJSON creates the directory and returns the writer.
func NewNDJSON(cfg NDJSONConfig) (*NDJSON, error) {
	if cfg.Dir == "" {
		cfg.Dir = "data"
	}
	if err := os.MkdirAll(cfg.Dir, 0o755); err != nil {
		return nil, err
	}
	return &NDJSON{cfg: cfg, now: time.Now, files: map[string]*os.File{}}, nil
}

// SetClock replaces the clock (tests).
func (w *NDJSON) SetClock(now func() time.Time) { w.now = now }

// Write appends the rows of each table with one write call per table.
func (w *NDJSON) Write(_ context.Context, rows *Rows) error {
	tables, err := rows.Tables()
	if err != nil {
		return err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	day := w.now().UTC().Format("2006-01-02")
	for _, t := range tables {
		name := t.Name + "-" + day
		f, ok := w.files[name]
		if !ok {
			w.closeOtherDays(day)
			f, err = os.OpenFile(filepath.Join(w.cfg.Dir, name+".ndjson"), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o644)
			if err != nil {
				return err
			}
			w.files[name] = f
		}
		if _, err := f.Write(t.NDJSON); err != nil {
			return fmt.Errorf("%s: %w", f.Name(), err)
		}
		if w.cfg.Fsync {
			if err := f.Sync(); err != nil {
				return err
			}
		}
	}
	return nil
}

func (w *NDJSON) closeOtherDays(day string) {
	for name, f := range w.files {
		if len(name) < len(day) || name[len(name)-len(day):] != day {
			f.Close()
			delete(w.files, name)
		}
	}
}

// Ping checks that the directory is still there.
func (w *NDJSON) Ping(context.Context) error {
	st, err := os.Stat(w.cfg.Dir)
	if err != nil {
		return err
	}
	if !st.IsDir() {
		return errors.New(w.cfg.Dir + " is not a directory")
	}
	return nil
}

// Close closes the open files.
func (w *NDJSON) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	var errs []error
	for name, f := range w.files {
		errs = append(errs, f.Close())
		delete(w.files, name)
	}
	return errors.Join(errs...)
}
