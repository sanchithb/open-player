package svgpath

import (
	"math"
	"strings"
	"testing"
)

func near(a, b Point, eps float64) bool { return math.Abs(a.X-b.X) <= eps && math.Abs(a.Y-b.Y) <= eps }

func ops(p Path) string {
	var b strings.Builder
	for _, s := range p {
		b.WriteByte("MLQCZ"[s.Op])
	}
	return b.String()
}

func mustParse(t *testing.T, d string) Path {
	t.Helper()
	p, err := Parse(d)
	if err != nil {
		t.Fatalf("Parse(%q): %v", d, err)
	}
	return p
}

func TestMaterialPlayArrow(t *testing.T) {
	// play_arrow (FILL 0) from Material Symbols: compact syntax, implicit repetition.
	p := mustParse(t, "M320-203v-560l440 280-440 280Zm60-280Zm0 171 269-171-269-171v342Z")
	if got := ops(p); got != "MLLLZMZMLLLZ" {
		t.Fatalf("ops %s", got)
	}
	want := []Point{{320, -203}, {320, -763}, {760, -483}, {320, -203}}
	for i, w := range want {
		if !near(p[i].End(), w, 1e-9) {
			t.Errorf("segment %d ends at %v, want %v", i, p[i].End(), w)
		}
	}
	// "Zm60-280" is relative to the subpath start (320,-203).
	if !near(p[5].Pts[0], Point{380, -483}, 1e-9) {
		t.Errorf("relative moveto after Z: %v", p[5].Pts[0])
	}
	if !near(p[10].Pts[0], Point{380, -312}, 1e-9) {
		t.Errorf("v342: %v", p[10].Pts[0])
	}
}

func TestNumbersAndRepetition(t *testing.T) {
	p := mustParse(t, "m1e1,2E-1l.5.5-1-1h+2v3e0")
	want := []Point{{10, 0.2}, {10.5, 0.7}, {9.5, -0.3}, {11.5, -0.3}, {11.5, 2.7}}
	if ops(p) != "MLLLL" {
		t.Fatalf("ops %s", ops(p))
	}
	for i, w := range want {
		if !near(p[i].End(), w, 1e-12) {
			t.Errorf("%d: %v want %v", i, p[i].End(), w)
		}
	}
	p = mustParse(t, "M0 0 10 0 10 10z")
	if ops(p) != "MLLZ" {
		t.Fatalf("implicit lineto after moveto: %s", ops(p))
	}
	p = mustParse(t, "M10 10 L20 10 Z l 5 5")
	if ops(p) != "MLZML" || !near(p[3].Pts[0], Point{10, 10}, 0) || !near(p[4].Pts[0], Point{15, 15}, 0) {
		t.Fatalf("drawing after Z must restart at the subpath start: %s %v", ops(p), p)
	}
}

func TestSmoothCurves(t *testing.T) {
	p := mustParse(t, "M0 0 C0 10 10 10 10 0 S20 -10 20 0")
	if !near(p[2].Pts[0], Point{10, -10}, 1e-12) {
		t.Errorf("S reflected control: %v", p[2].Pts[0])
	}
	p = mustParse(t, "M0 0 Q5 10 10 0 T20 0 t10 0")
	if !near(p[2].Pts[0], Point{15, -10}, 1e-12) || !near(p[3].Pts[0], Point{25, 10}, 1e-12) {
		t.Errorf("T reflected controls: %v %v", p[2].Pts[0], p[3].Pts[0])
	}
	p = mustParse(t, "M0 0 L5 5 S10 10 20 0")
	if !near(p[2].Pts[0], Point{5, 5}, 0) {
		t.Errorf("S without a preceding C uses the current point: %v", p[2].Pts[0])
	}
}

func checkCircle(t *testing.T, p Path, c Point, r float64) {
	t.Helper()
	for _, poly := range p.Flatten(0.001) {
		for _, q := range poly {
			if d := math.Hypot(q.X-c.X, q.Y-c.Y); math.Abs(d-r) > r*0.001 {
				t.Fatalf("point %v is %.5f from the centre, want %.5f", q, d, r)
			}
		}
	}
}

func TestArcs(t *testing.T) {
	// Semicircle with compact flags "11": large-arc=1, sweep=1.
	p := mustParse(t, "M0 0a5 5 0 1110 0")
	if ops(p) != "MCC" || !near(p[len(p)-1].End(), Point{10, 0}, 1e-12) {
		t.Fatalf("ops %s end %v", ops(p), p[len(p)-1].End())
	}
	checkCircle(t, p, Point{5, 0}, 5)
	minP, _ := p.Bounds()
	if minP.Y > -4.9 { // sweep=1 goes through negative y (positive-angle direction in SVG)
		t.Errorf("sweep direction: min y %v", minP.Y)
	}
	q := mustParse(t, "M0 0A5 5 0 0 0 10 0")
	_, maxP := q.Bounds()
	if maxP.Y < 4.9 {
		t.Errorf("sweep=0 must pass through positive y, max %v", maxP.Y)
	}
	// Radii too small are scaled up (F.6.6) to a semicircle.
	checkCircle(t, mustParse(t, "M0 0 A1 1 0 0 1 10 0"), Point{5, 0}, 5)
	// Large arc (270°) is split into at most 90° pieces.
	big := mustParse(t, "M10 0 A10 10 0 1 1 0 -10")
	if n := strings.Count(ops(big), "C"); n != 3 {
		t.Errorf("270° arc: %d cubics, want 3", n)
	}
	checkCircle(t, big, Point{0, 0}, 10)
	// Rotated ellipse: endpoints exact, every point on the rotated ellipse.
	e := mustParse(t, "M0 0 A20 10 30 1 0 15 5")
	if !near(e[len(e)-1].End(), Point{15, 5}, 1e-9) {
		t.Errorf("rotated arc end %v", e[len(e)-1].End())
	}
	// Zero radius → straight line; identical endpoints → omitted.
	if got := ops(mustParse(t, "M0 0 A0 5 0 0 1 10 0")); got != "ML" {
		t.Errorf("rx=0: %s", got)
	}
	if got := ops(mustParse(t, "M3 3 A5 5 0 0 1 3 3 L4 4")); got != "ML" {
		t.Errorf("identical endpoints: %s", got)
	}
}

func TestArcOnRotatedEllipse(t *testing.T) {
	// Every flattened point must satisfy the ellipse equation in the rotated frame.
	p := mustParse(t, "M-17.3205 -10 A20 10 30 1 1 17.3205 10")
	phi := 30 * math.Pi / 180
	for _, poly := range p.Flatten(0.0005) {
		for _, q := range poly {
			x := math.Cos(phi)*q.X + math.Sin(phi)*q.Y
			y := -math.Sin(phi)*q.X + math.Cos(phi)*q.Y
			if v := x*x/400 + y*y/100; math.Abs(v-1) > 0.003 {
				t.Fatalf("point %v off the ellipse (%.4f)", q, v)
			}
		}
	}
}

func TestErrors(t *testing.T) {
	cases := map[string]string{
		"L1 2":                "must start with a moveto",
		"M1":                  "expected a number",
		"M1 2 X3":             "unknown command",
		"M0 0 A1 1 0 2 0 1 1": "arc flag",
		"M1e 2":               "exponent",
		"M 1 2 L":             "needs parameters",
		"M0 0 C1 1 2 2":       "expected a number",
		"M0 0 Z 5 5":          "unknown command",
		"M1e999 0":            "out of range",
	}
	for in, want := range cases {
		if _, err := Parse(in); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("Parse(%q) = %v, want %q", in, err, want)
		}
	}
	if p, err := Parse("   "); err != nil || len(p) != 0 {
		t.Errorf("blank path: %v %v", p, err)
	}
}

func TestFormatRoundTripAndCubics(t *testing.T) {
	p := mustParse(t, "M0 0 Q10 20 20 0 C25 -5 30 5 35 0 A5 5 0 0 1 45 0 Z")
	q := mustParse(t, p.String())
	if len(p) != len(q) {
		t.Fatalf("round trip: %d vs %d segments", len(p), len(q))
	}
	for i := range p {
		for j := range p[i].Pts {
			if !near(p[i].Pts[j], q[i].Pts[j], 0.001) {
				t.Fatalf("segment %d point %d: %v vs %v", i, j, p[i].Pts[j], q[i].Pts[j])
			}
		}
	}
	c := p.Cubics()
	if strings.Contains(ops(c), "Q") {
		t.Fatal("Cubics left a QuadTo")
	}
	// Quadratic (0,0)-(10,20)-(20,0) at t=0.5 is (10,10); so is the raised cubic.
	c1, c2, e := c[1].Pts[0], c[1].Pts[1], c[1].Pts[2]
	mid := Point{0.125*0 + 0.375*c1.X + 0.375*c2.X + 0.125*e.X, 0.125*0 + 0.375*c1.Y + 0.375*c2.Y + 0.125*e.Y}
	if !near(mid, Point{10, 10}, 1e-9) {
		t.Errorf("raised cubic midpoint %v", mid)
	}
	m := Matrix{A: 2, D: 2, E: 1, F: -1}
	if got := mustParse(t, "M1 1 L2 2").Transform(m); !near(got[1].Pts[0], Point{5, 3}, 0) {
		t.Errorf("transform %v", got)
	}
	if FormatNumber(-0.0001, 3) != "0" || FormatNumber(12.5000, 3) != "12.5" || FormatNumber(1e21, 0) != "1000000000000000000000" {
		t.Error("FormatNumber")
	}
}
