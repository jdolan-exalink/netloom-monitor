package monitoring

import (
	"sync"
	"time"
)

type rateKey struct {
	tenantID    string
	interfaceID string
	metric      string
}

type rateState struct {
	last float64
	at   time.Time
}

// RateCalculator derives bits per second from monotonically increasing
// interface counters. A counter that goes backwards is either a device reset
// (ignore the sample, never emit a spike) or a wrap (reconstruct the delta when
// the previous value was close to the counter maximum).
type RateCalculator struct {
	mu     sync.Mutex
	states map[rateKey]rateState
	maxAge time.Duration
}

func NewRateCalculator() *RateCalculator {
	return &RateCalculator{states: map[rateKey]rateState{}, maxAge: 10 * time.Minute}
}

func (c *RateCalculator) Derive(tenantID, interfaceID, metric string, value float64, at time.Time, maxCounter float64) (float64, bool) {
	if at.IsZero() {
		at = time.Now().UTC()
	}
	key := rateKey{tenantID: tenantID, interfaceID: interfaceID, metric: metric}
	c.mu.Lock()
	defer c.mu.Unlock()

	prev, ok := c.states[key]
	c.states[key] = rateState{last: value, at: at}
	if !ok {
		return 0, false
	}
	elapsed := at.Sub(prev.at).Seconds()
	if elapsed <= 0 {
		return 0, false
	}
	// A gap longer than maxAge means the delta is not a trustworthy rate.
	if elapsed > c.maxAge.Seconds() {
		return 0, false
	}
	delta := value - prev.last
	if delta < 0 {
		if prev.last > maxCounter*0.75 {
			delta = (maxCounter - prev.last) + value + 1
		} else {
			// Device reset: do not derive a rate from the negative delta.
			return 0, false
		}
	}
	bps := (delta * 8) / elapsed
	if bps < 0 || bps > maxCounter*8 {
		return 0, false
	}
	return bps, true
}

func (c *RateCalculator) Reset(tenantID, interfaceID, metric string) {
	c.mu.Lock()
	delete(c.states, rateKey{tenantID: tenantID, interfaceID: interfaceID, metric: metric})
	c.mu.Unlock()
}
