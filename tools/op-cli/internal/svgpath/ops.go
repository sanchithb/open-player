package svgpath

import (
	"math"
	"strconv"
	"strings"
)

// Matrix is an affine transform: x' = A·x + C·y + E, y' = B·x + D·y + F (SVG matrix(a,b,c,d,e,f)).
type Matrix struct{ A, B, C, D, E, F float64 }

// Identity is the identity transform.
var Identity = Matrix{A: 1, D: 1}

// Apply transforms a point.
func (m Matrix) Apply(p Point) Point {
	return Point{m.A*p.X + m.C*p.Y + m.E, m.B*p.X + m.D*p.Y + m.F}
}

// Mul returns m·n (apply n first, then m).
func (m Matrix) Mul(n Matrix) Matrix {
	return Matrix{
		A: m.A*n.A + m.C*n.B, B: m.B*n.A + m.D*n.B,
		C: m.A*n.C + m.C*n.D, D: m.B*n.C + m.D*n.D,
		E: m.A*n.E + m.C*n.F + m.E, F: m.B*n.E + m.D*n.F + m.F,
	}
}

// IsIdentity reports whether m is the identity.
func (m Matrix) IsIdentity() bool { return m == Identity }

// Transform returns the path transformed by m. Lines and Béziers are affine-invariant, and
// arcs are already cubics, so the result is exact.
func (p Path) Transform(m Matrix) Path {
	out := make(Path, len(p))
	for i, s := range p {
		out[i] = s
		for j := range s.Pts {
			out[i].Pts[j] = m.Apply(s.Pts[j])
		}
	}
	return out
}

// Cubics returns the path with every QuadTo raised to an equivalent CubicTo (PDF has no
// quadratic curves).
func (p Path) Cubics() Path {
	out := make(Path, 0, len(p))
	var cur, start Point
	for _, s := range p {
		switch s.Op {
		case MoveTo:
			cur, start = s.Pts[0], s.Pts[0]
		case LineTo:
			cur = s.Pts[0]
		case QuadTo:
			q, e := s.Pts[0], s.Pts[1]
			c1 := Point{cur.X + 2.0/3.0*(q.X-cur.X), cur.Y + 2.0/3.0*(q.Y-cur.Y)}
			c2 := Point{e.X + 2.0/3.0*(q.X-e.X), e.Y + 2.0/3.0*(q.Y-e.Y)}
			s = Segment{Op: CubicTo, Pts: [3]Point{c1, c2, e}}
			cur = e
		case CubicTo:
			cur = s.Pts[2]
		case Close:
			cur = start
		}
		out = append(out, s)
	}
	return out
}

// Subpaths splits the path at every MoveTo.
func (p Path) Subpaths() []Path {
	var out []Path
	for _, s := range p {
		if s.Op == MoveTo || len(out) == 0 {
			out = append(out, Path{})
		}
		out[len(out)-1] = append(out[len(out)-1], s)
	}
	return out
}

// Flatten approximates each subpath by a closed polyline whose distance from the curve is
// below tolerance (curves are subdivided uniformly by a conservative segment count).
func (p Path) Flatten(tolerance float64) [][]Point {
	var polys [][]Point
	var cur Point
	for _, s := range p {
		switch s.Op {
		case MoveTo:
			polys = append(polys, []Point{s.Pts[0]})
			cur = s.Pts[0]
			continue
		case Close:
			continue
		}
		if len(polys) == 0 {
			polys = append(polys, []Point{cur})
		}
		last := &polys[len(polys)-1]
		switch s.Op {
		case LineTo:
			*last = append(*last, s.Pts[0])
		case QuadTo:
			n := segments(math.Hypot(cur.X-2*s.Pts[0].X+s.Pts[1].X, cur.Y-2*s.Pts[0].Y+s.Pts[1].Y), tolerance)
			for i := 1; i <= n; i++ {
				t := float64(i) / float64(n)
				mt := 1 - t
				*last = append(*last, Point{mt*mt*cur.X + 2*mt*t*s.Pts[0].X + t*t*s.Pts[1].X, mt*mt*cur.Y + 2*mt*t*s.Pts[0].Y + t*t*s.Pts[1].Y})
			}
		case CubicTo:
			c1, c2, e := s.Pts[0], s.Pts[1], s.Pts[2]
			dd := math.Max(math.Hypot(cur.X-2*c1.X+c2.X, cur.Y-2*c1.Y+c2.Y), math.Hypot(c1.X-2*c2.X+e.X, c1.Y-2*c2.Y+e.Y))
			n := segments(1.5*dd, tolerance)
			for i := 1; i <= n; i++ {
				t := float64(i) / float64(n)
				mt := 1 - t
				a, b, c, d := mt*mt*mt, 3*mt*mt*t, 3*mt*t*t, t*t*t
				*last = append(*last, Point{a*cur.X + b*c1.X + c*c2.X + d*e.X, a*cur.Y + b*c1.Y + c*c2.Y + d*e.Y})
			}
		}
		cur = s.End()
	}
	return polys
}

// segments returns the number of line segments that keep the flattening error of a curve
// with second-difference magnitude dd below tol.
func segments(dd, tol float64) int {
	if tol <= 0 {
		tol = 0.1
	}
	n := int(math.Ceil(math.Sqrt(dd / (4 * tol))))
	return max(1, min(n, 1000))
}

// Bounds returns the bounding box of every point and control point.
func (p Path) Bounds() (minP, maxP Point) {
	minP = Point{math.Inf(1), math.Inf(1)}
	maxP = Point{math.Inf(-1), math.Inf(-1)}
	for _, s := range p {
		n := map[Op]int{MoveTo: 1, LineTo: 1, QuadTo: 2, CubicTo: 3}[s.Op]
		for i := 0; i < n; i++ {
			minP.X, minP.Y = math.Min(minP.X, s.Pts[i].X), math.Min(minP.Y, s.Pts[i].Y)
			maxP.X, maxP.Y = math.Max(maxP.X, s.Pts[i].X), math.Max(maxP.Y, s.Pts[i].Y)
		}
	}
	return minP, maxP
}

// FormatNumber prints v with at most `decimals` fraction digits, without trailing zeros or
// an exponent ("-0" becomes "0").
func FormatNumber(v float64, decimals int) string {
	s := strconv.FormatFloat(v, 'f', decimals, 64)
	if strings.Contains(s, ".") {
		s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	}
	if s == "-0" {
		s = "0"
	}
	return s
}

// String serialises the path as absolute SVG path data using only M, L, Q, C and Z, with
// three fraction digits (accepted by every SVG and VectorDrawable parser).
func (p Path) String() string { return p.Format(3) }

// Format serialises the path with the given number of fraction digits.
func (p Path) Format(decimals int) string {
	var b strings.Builder
	n := func(v float64) string { return FormatNumber(v, decimals) }
	pt := func(q Point) { b.WriteString(n(q.X)); b.WriteByte(','); b.WriteString(n(q.Y)) }
	for _, s := range p {
		switch s.Op {
		case MoveTo:
			b.WriteByte('M')
			pt(s.Pts[0])
		case LineTo:
			b.WriteByte('L')
			pt(s.Pts[0])
		case QuadTo:
			b.WriteByte('Q')
			pt(s.Pts[0])
			b.WriteByte(' ')
			pt(s.Pts[1])
		case CubicTo:
			b.WriteByte('C')
			pt(s.Pts[0])
			b.WriteByte(' ')
			pt(s.Pts[1])
			b.WriteByte(' ')
			pt(s.Pts[2])
		case Close:
			b.WriteByte('Z')
		}
	}
	return b.String()
}
