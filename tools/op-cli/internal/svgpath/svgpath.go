// Package svgpath parses SVG path data (SVG 1.1 §8.3 / SVG 2 §9.3) into absolute segments.
//
// Every command is supported: M m L l H h V v C c S s Q q T t A a Z z, with implicit
// command repetition, numbers with exponents, numbers separated only by their sign or dot,
// and compact arc flags ("a5 5 0 1010 10"). The result is normalised to MoveTo, LineTo,
// QuadTo, CubicTo and Close in absolute coordinates: H/V become lines, S/T are expanded with
// their reflected control points, and elliptical arcs become cubic Béziers following the
// SVG implementation notes (endpoint to centre parameterisation, F.6.5/F.6.6; at most 90°
// per Bézier). The PDF writer and the rasteriser both consume this form.
package svgpath

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Op is a normalised drawing operation.
type Op uint8

const (
	MoveTo  Op = iota // Pts[0]
	LineTo            // Pts[0]
	QuadTo            // Pts[0] control, Pts[1] end
	CubicTo           // Pts[0], Pts[1] controls, Pts[2] end
	Close             // back to the subpath start
)

// Point is a 2-D point.
type Point struct{ X, Y float64 }

// Segment is one normalised operation in absolute coordinates.
type Segment struct {
	Op  Op
	Pts [3]Point
}

// End returns the point the segment ends at (undefined for Close).
func (s Segment) End() Point {
	switch s.Op {
	case QuadTo:
		return s.Pts[1]
	case CubicTo:
		return s.Pts[2]
	default:
		return s.Pts[0]
	}
}

// Path is a sequence of segments; every subpath starts with MoveTo.
type Path []Segment

// SyntaxError reports malformed path data with its byte offset.
type SyntaxError struct {
	Offset int
	Msg    string
}

func (e *SyntaxError) Error() string { return fmt.Sprintf("path data offset %d: %s", e.Offset, e.Msg) }

type scanner struct {
	s   string
	pos int
}

func isSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' }

func (sc *scanner) skipSpace() {
	for sc.pos < len(sc.s) && isSpace(sc.s[sc.pos]) {
		sc.pos++
	}
}

// skipSep skips whitespace and at most one comma.
func (sc *scanner) skipSep() {
	sc.skipSpace()
	if sc.pos < len(sc.s) && sc.s[sc.pos] == ',' {
		sc.pos++
		sc.skipSpace()
	}
}

// atNumber reports whether a number starts at the current position.
func (sc *scanner) atNumber() bool {
	if sc.pos >= len(sc.s) {
		return false
	}
	c := sc.s[sc.pos]
	return c == '+' || c == '-' || c == '.' || (c >= '0' && c <= '9')
}

func (sc *scanner) number() (float64, error) {
	start := sc.pos
	i := sc.pos
	if i < len(sc.s) && (sc.s[i] == '+' || sc.s[i] == '-') {
		i++
	}
	digits := 0
	for i < len(sc.s) && sc.s[i] >= '0' && sc.s[i] <= '9' {
		i++
		digits++
	}
	if i < len(sc.s) && sc.s[i] == '.' {
		i++
		for i < len(sc.s) && sc.s[i] >= '0' && sc.s[i] <= '9' {
			i++
			digits++
		}
	}
	if digits == 0 {
		return 0, &SyntaxError{start, "expected a number"}
	}
	if i < len(sc.s) && (sc.s[i] == 'e' || sc.s[i] == 'E') {
		j := i + 1
		if j < len(sc.s) && (sc.s[j] == '+' || sc.s[j] == '-') {
			j++
		}
		k := j
		for k < len(sc.s) && sc.s[k] >= '0' && sc.s[k] <= '9' {
			k++
		}
		if k == j {
			return 0, &SyntaxError{i, "exponent without digits"}
		}
		i = k
	}
	v, err := strconv.ParseFloat(sc.s[start:i], 64)
	if err != nil || math.IsInf(v, 0) || math.IsNaN(v) {
		return 0, &SyntaxError{start, "number out of range"}
	}
	sc.pos = i
	return v, nil
}

func (sc *scanner) flag() (bool, error) {
	sc.skipSpace()
	if sc.pos < len(sc.s) && (sc.s[sc.pos] == '0' || sc.s[sc.pos] == '1') {
		v := sc.s[sc.pos] == '1'
		sc.pos++
		sc.skipSep()
		return v, nil
	}
	return false, &SyntaxError{sc.pos, "expected an arc flag (0 or 1)"}
}

// args reads n numbers separated by optional whitespace/commas.
func (sc *scanner) args(n int) ([]float64, error) {
	out := make([]float64, n)
	for i := 0; i < n; i++ {
		sc.skipSpace()
		v, err := sc.number()
		if err != nil {
			return nil, err
		}
		out[i] = v
		sc.skipSep()
	}
	return out, nil
}

// Parse parses SVG path data. An empty string yields an empty path.
func Parse(d string) (Path, error) {
	sc := &scanner{s: d}
	var p Path
	var cur, start Point
	var lastCtrl Point
	var lastCmd byte // upper-case letter of the previous command
	open := false    // inside a subpath that has a MoveTo
	sc.skipSpace()
	if sc.pos < len(sc.s) && sc.s[sc.pos] != 'M' && sc.s[sc.pos] != 'm' {
		return nil, &SyntaxError{sc.pos, "path data must start with a moveto (M or m)"}
	}
	ensureOpen := func() {
		if !open {
			p = append(p, Segment{Op: MoveTo, Pts: [3]Point{start}})
			open = true
		}
	}
	for {
		sc.skipSpace()
		if sc.pos >= len(sc.s) {
			break
		}
		c := sc.s[sc.pos]
		cmdPos := sc.pos
		if !strings.ContainsRune("MmLlHhVvCcSsQqTtAaZz", rune(c)) {
			return nil, &SyntaxError{cmdPos, fmt.Sprintf("unknown command %q", c)}
		}
		sc.pos++
		rel := c >= 'a'
		up := c &^ 0x20
		if up == 'Z' {
			if open {
				p = append(p, Segment{Op: Close})
				open = false
			}
			cur = start
			lastCmd = 'Z'
			continue
		}
		first := true
		for {
			sc.skipSpace()
			if !first && !sc.atNumber() {
				break
			}
			if first && !sc.atNumber() {
				return nil, &SyntaxError{sc.pos, fmt.Sprintf("command %q needs parameters", c)}
			}
			off := Point{}
			if rel {
				off = cur
			}
			switch up {
			case 'M':
				a, err := sc.args(2)
				if err != nil {
					return nil, err
				}
				pt := Point{off.X + a[0], off.Y + a[1]}
				if first {
					p = append(p, Segment{Op: MoveTo, Pts: [3]Point{pt}})
					start, open = pt, true
				} else { // implicit lineto after a moveto
					p = append(p, Segment{Op: LineTo, Pts: [3]Point{pt}})
				}
				cur = pt
				lastCmd = 'L'
			case 'L':
				a, err := sc.args(2)
				if err != nil {
					return nil, err
				}
				ensureOpen()
				cur = Point{off.X + a[0], off.Y + a[1]}
				p = append(p, Segment{Op: LineTo, Pts: [3]Point{cur}})
				lastCmd = 'L'
			case 'H', 'V':
				a, err := sc.args(1)
				if err != nil {
					return nil, err
				}
				ensureOpen()
				if up == 'H' {
					cur.X = a[0]
					if rel {
						cur.X = off.X + a[0]
					}
				} else {
					cur.Y = a[0]
					if rel {
						cur.Y = off.Y + a[0]
					}
				}
				p = append(p, Segment{Op: LineTo, Pts: [3]Point{cur}})
				lastCmd = 'L'
			case 'C', 'S':
				var c1, c2, end Point
				if up == 'C' {
					a, err := sc.args(6)
					if err != nil {
						return nil, err
					}
					c1 = Point{off.X + a[0], off.Y + a[1]}
					c2 = Point{off.X + a[2], off.Y + a[3]}
					end = Point{off.X + a[4], off.Y + a[5]}
				} else {
					a, err := sc.args(4)
					if err != nil {
						return nil, err
					}
					c1 = cur
					if lastCmd == 'C' {
						c1 = Point{2*cur.X - lastCtrl.X, 2*cur.Y - lastCtrl.Y}
					}
					c2 = Point{off.X + a[0], off.Y + a[1]}
					end = Point{off.X + a[2], off.Y + a[3]}
				}
				ensureOpen()
				p = append(p, Segment{Op: CubicTo, Pts: [3]Point{c1, c2, end}})
				cur, lastCtrl, lastCmd = end, c2, 'C'
			case 'Q', 'T':
				var ctrl, end Point
				if up == 'Q' {
					a, err := sc.args(4)
					if err != nil {
						return nil, err
					}
					ctrl = Point{off.X + a[0], off.Y + a[1]}
					end = Point{off.X + a[2], off.Y + a[3]}
				} else {
					a, err := sc.args(2)
					if err != nil {
						return nil, err
					}
					ctrl = cur
					if lastCmd == 'Q' {
						ctrl = Point{2*cur.X - lastCtrl.X, 2*cur.Y - lastCtrl.Y}
					}
					end = Point{off.X + a[0], off.Y + a[1]}
				}
				ensureOpen()
				p = append(p, Segment{Op: QuadTo, Pts: [3]Point{ctrl, end}})
				cur, lastCtrl, lastCmd = end, ctrl, 'Q'
			case 'A':
				a, err := sc.args(3)
				if err != nil {
					return nil, err
				}
				large, err := sc.flag()
				if err != nil {
					return nil, err
				}
				sweep, err := sc.flag()
				if err != nil {
					return nil, err
				}
				b, err := sc.args(2)
				if err != nil {
					return nil, err
				}
				end := Point{off.X + b[0], off.Y + b[1]}
				ensureOpen()
				p = append(p, Arc(cur, a[0], a[1], a[2], large, sweep, end)...)
				cur, lastCmd = end, 'A'
			}
			first = false
			sc.skipSep()
		}
	}
	return p, nil
}

// Arc converts an SVG elliptical arc from `from` to `to` into line or cubic segments
// (SVG implementation notes F.6.2 out-of-range parameters, F.6.5 conversion to centre
// parameterisation, F.6.6 radii correction).
func Arc(from Point, rx, ry, xAxisRotationDeg float64, largeArc, sweep bool, to Point) []Segment {
	if from == to {
		return nil // F.6.2: identical endpoints omit the arc
	}
	rx, ry = math.Abs(rx), math.Abs(ry)
	if rx == 0 || ry == 0 {
		return []Segment{{Op: LineTo, Pts: [3]Point{to}}}
	}
	phi := math.Mod(xAxisRotationDeg, 360) * math.Pi / 180
	sinPhi, cosPhi := math.Sincos(phi)
	// Step 1: (x1', y1').
	dx, dy := (from.X-to.X)/2, (from.Y-to.Y)/2
	x1p := cosPhi*dx + sinPhi*dy
	y1p := -sinPhi*dx + cosPhi*dy
	// F.6.6: scale up radii that are too small.
	if lambda := x1p*x1p/(rx*rx) + y1p*y1p/(ry*ry); lambda > 1 {
		s := math.Sqrt(lambda)
		rx, ry = rx*s, ry*s
	}
	// Step 2: (cx', cy').
	num := rx*rx*ry*ry - rx*rx*y1p*y1p - ry*ry*x1p*x1p
	den := rx*rx*y1p*y1p + ry*ry*x1p*x1p
	coef := 0.0
	if num > 0 && den > 0 {
		coef = math.Sqrt(num / den)
	}
	if largeArc == sweep {
		coef = -coef
	}
	cxp, cyp := coef*rx*y1p/ry, -coef*ry*x1p/rx
	// Step 3: centre.
	cx := cosPhi*cxp - sinPhi*cyp + (from.X+to.X)/2
	cy := sinPhi*cxp + cosPhi*cyp + (from.Y+to.Y)/2
	// Step 4: start angle and sweep.
	angle := func(ux, uy, vx, vy float64) float64 {
		a := math.Atan2(ux*vy-uy*vx, ux*vx+uy*vy)
		return a
	}
	ux, uy := (x1p-cxp)/rx, (y1p-cyp)/ry
	vx, vy := (-x1p-cxp)/rx, (-y1p-cyp)/ry
	theta1 := angle(1, 0, ux, uy)
	dtheta := angle(ux, uy, vx, vy)
	if !sweep && dtheta > 0 {
		dtheta -= 2 * math.Pi
	} else if sweep && dtheta < 0 {
		dtheta += 2 * math.Pi
	}
	// Split into pieces of at most 90° and approximate each with a cubic Bézier.
	n := int(math.Ceil(math.Abs(dtheta)/(math.Pi/2) - 1e-9))
	if n < 1 {
		n = 1
	}
	delta := dtheta / float64(n)
	k := 4.0 / 3.0 * math.Tan(delta/4)
	ellipse := func(t float64) (Point, Point) { // point and derivative direction
		st, ct := math.Sincos(t)
		px := cx + rx*ct*cosPhi - ry*st*sinPhi
		py := cy + rx*ct*sinPhi + ry*st*cosPhi
		dxdt := -rx*st*cosPhi - ry*ct*sinPhi
		dydt := -rx*st*sinPhi + ry*ct*cosPhi
		return Point{px, py}, Point{dxdt, dydt}
	}
	segs := make([]Segment, 0, n)
	t := theta1
	p0, d0 := ellipse(t)
	p0 = from
	for i := 0; i < n; i++ {
		t2 := t + delta
		p3, d3 := ellipse(t2)
		if i == n-1 {
			p3 = to // exact end point
		}
		c1 := Point{p0.X + k*d0.X, p0.Y + k*d0.Y}
		c2 := Point{p3.X - k*d3.X, p3.Y - k*d3.Y}
		segs = append(segs, Segment{Op: CubicTo, Pts: [3]Point{c1, c2, p3}})
		p0, d0, t = p3, d3, t2
	}
	return segs
}
