package ingest

import (
	"sync"
	"time"
)

// Dedupe remembers recently stored IDs in two generations: when the current one is full it
// becomes the previous one, so between capacity and twice capacity IDs are remembered. IDs are
// reserved before a write and released when the write fails, so a client's resend after a
// failure is not mistaken for a duplicate (§S10.7 rule 5).
type Dedupe struct {
	mu       sync.Mutex
	capacity int
	cur      map[string]struct{}
	prev     map[string]struct{}
}

// NewDedupe returns a set remembering at least capacity IDs.
func NewDedupe(capacity int) *Dedupe {
	return &Dedupe{capacity: capacity, cur: map[string]struct{}{}, prev: map[string]struct{}{}}
}

// Reserve marks the IDs and reports, per ID, whether it was new (false for an ID seen before or
// earlier in ids).
func (d *Dedupe) Reserve(ids []string) []bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	fresh := make([]bool, len(ids))
	for i, id := range ids {
		if _, ok := d.cur[id]; ok {
			continue
		}
		if _, ok := d.prev[id]; ok {
			continue
		}
		if len(d.cur) >= d.capacity {
			d.prev, d.cur = d.cur, make(map[string]struct{}, d.capacity)
		}
		d.cur[id] = struct{}{}
		fresh[i] = true
	}
	return fresh
}

// Release forgets IDs (their write failed).
func (d *Dedupe) Release(ids []string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, id := range ids {
		delete(d.cur, id)
		delete(d.prev, id)
	}
}

// bucket is a token bucket.
type bucket struct {
	mu     sync.Mutex
	rate   float64
	burst  float64
	tokens float64
	last   time.Time
	now    func() time.Time
}

func newBucket(rate float64, burst int, now func() time.Time) *bucket {
	b := float64(burst)
	if b < 1 {
		b = rate
	}
	if b < 1 {
		b = 1
	}
	return &bucket{rate: rate, burst: b, tokens: b, last: now(), now: now}
}

func (b *bucket) Allow() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	t := b.now()
	if elapsed := t.Sub(b.last).Seconds(); elapsed > 0 { // a clock that goes back adds nothing
		b.tokens = min(b.burst, b.tokens+elapsed*b.rate)
	}
	b.last = t
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}
