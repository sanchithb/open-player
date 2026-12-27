package svc

import (
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
)

// ClientIP finds the client address of a request. X-Forwarded-For is honoured only when the
// peer is a trusted proxy; the client is then the right-most address that is not a trusted
// proxy.
type ClientIP struct {
	trusted []netip.Prefix
}

// NewClientIP parses the trusted proxies (addresses or CIDR prefixes).
func NewClientIP(trustedProxies []string) (*ClientIP, error) {
	c := &ClientIP{}
	for _, s := range trustedProxies {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		if !strings.Contains(s, "/") {
			a, err := netip.ParseAddr(s)
			if err != nil {
				return nil, fmt.Errorf("trusted proxy %q: %w", s, err)
			}
			a = a.Unmap()
			s = netip.PrefixFrom(a, a.BitLen()).String()
		}
		p, err := netip.ParsePrefix(s)
		if err != nil {
			return nil, fmt.Errorf("trusted proxy %q: %w", s, err)
		}
		c.trusted = append(c.trusted, p.Masked())
	}
	return c, nil
}

func (c *ClientIP) isTrusted(a netip.Addr) bool {
	a = a.Unmap()
	for _, p := range c.trusted {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// Addr returns the client address, or an invalid Addr when it cannot be determined.
func (c *ClientIP) Addr(r *http.Request) netip.Addr {
	peer := parseHost(r.RemoteAddr)
	if !peer.IsValid() || c == nil || !c.isTrusted(peer) {
		return peer
	}
	var chain []string
	for _, h := range r.Header.Values("X-Forwarded-For") {
		chain = append(chain, strings.Split(h, ",")...)
	}
	client := peer
	for i := len(chain) - 1; i >= 0; i-- {
		a := parseHost(strings.TrimSpace(chain[i]))
		if !a.IsValid() {
			break
		}
		client = a
		if !c.isTrusted(a) {
			break
		}
	}
	return client
}

// Truncated returns the request's client address truncated per §S17.5, as a string.
func (c *ClientIP) Truncated(r *http.Request) string {
	return TruncateString(c.Addr(r))
}

func parseHost(s string) netip.Addr {
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	a, err := netip.ParseAddr(strings.Trim(s, "[]"))
	if err != nil {
		return netip.Addr{}
	}
	return a.WithZone("").Unmap()
}

// Truncate keeps the network part of an address (§S17.5): IPv4 /24, IPv6 /48. IPv4-mapped
// IPv6 addresses count as IPv4.
func Truncate(a netip.Addr) netip.Addr {
	if !a.IsValid() {
		return a
	}
	a = a.WithZone("").Unmap()
	bits := 48
	if a.Is4() {
		bits = 24
	}
	p, err := a.Prefix(bits)
	if err != nil {
		return netip.Addr{}
	}
	return p.Addr()
}

// TruncateString is Truncate as text ("" when invalid).
func TruncateString(a netip.Addr) string {
	t := Truncate(a)
	if !t.IsValid() {
		return ""
	}
	return t.String()
}
