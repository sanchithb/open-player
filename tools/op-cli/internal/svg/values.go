package svg

import (
	"fmt"
	"math"
	"strconv"
	"strings"

	"openplayer.dev/tools/op-cli/internal/svgpath"
)

// namedColors are the CSS colour keywords accepted in fills (CSS Color 3 basic set plus a
// few common names). Other names are rejected with a hint to use #RRGGBB.
var namedColors = map[string][3]uint8{
	"black": {0, 0, 0}, "silver": {192, 192, 192}, "gray": {128, 128, 128}, "grey": {128, 128, 128},
	"white": {255, 255, 255}, "maroon": {128, 0, 0}, "red": {255, 0, 0}, "purple": {128, 0, 128},
	"fuchsia": {255, 0, 255}, "magenta": {255, 0, 255}, "green": {0, 128, 0}, "lime": {0, 255, 0},
	"olive": {128, 128, 0}, "yellow": {255, 255, 0}, "navy": {0, 0, 128}, "blue": {0, 0, 255},
	"teal": {0, 128, 128}, "aqua": {0, 255, 255}, "cyan": {0, 255, 255}, "orange": {255, 165, 0},
}

// ParsePaint parses a fill value: none, currentColor, #rgb, #rgba, #rrggbb, #rrggbbaa,
// rgb(r, g, b), rgba(r, g, b, a) or a basic colour keyword. url(…) paints (gradients,
// patterns) are outside the renderable subset.
func ParsePaint(v string) (Paint, error) {
	s := strings.TrimSpace(v)
	ls := strings.ToLower(s)
	switch {
	case ls == "none":
		return Paint{Kind: PaintNone}, nil
	case ls == "currentcolor":
		return Paint{Kind: PaintCurrent, A: 255}, nil
	case ls == "transparent":
		return Paint{Kind: PaintColor}, nil
	case strings.HasPrefix(ls, "url("):
		return Paint{}, fmt.Errorf("paint %q: gradients and patterns are not supported", v)
	case strings.HasPrefix(s, "#"):
		h := s[1:]
		if len(h) == 3 || len(h) == 4 {
			var b strings.Builder
			for _, c := range h {
				b.WriteRune(c)
				b.WriteRune(c)
			}
			h = b.String()
		}
		if len(h) != 6 && len(h) != 8 {
			return Paint{}, fmt.Errorf("colour %q", v)
		}
		n, err := strconv.ParseUint(h, 16, 32)
		if err != nil {
			return Paint{}, fmt.Errorf("colour %q", v)
		}
		if len(h) == 6 {
			return Paint{Kind: PaintColor, R: uint8(n >> 16), G: uint8(n >> 8), B: uint8(n), A: 255}, nil
		}
		return Paint{Kind: PaintColor, R: uint8(n >> 24), G: uint8(n >> 16), B: uint8(n >> 8), A: uint8(n)}, nil
	case strings.HasPrefix(ls, "rgb(") || strings.HasPrefix(ls, "rgba("):
		inner := ls[strings.IndexByte(ls, '(')+1:]
		if !strings.HasSuffix(inner, ")") {
			return Paint{}, fmt.Errorf("colour %q", v)
		}
		parts := strings.FieldsFunc(strings.TrimSuffix(inner, ")"), func(r rune) bool { return r == ',' || r == ' ' || r == '/' })
		if len(parts) != 3 && len(parts) != 4 {
			return Paint{}, fmt.Errorf("colour %q", v)
		}
		var ch [4]uint8
		ch[3] = 255
		for i, p := range parts {
			var f float64
			var err error
			if strings.HasSuffix(p, "%") {
				f, err = strconv.ParseFloat(strings.TrimSuffix(p, "%"), 64)
				f = f / 100 * 255
				if i == 3 {
					f = f / 255 * 255
				}
			} else {
				f, err = strconv.ParseFloat(p, 64)
				if i == 3 {
					f *= 255
				}
			}
			if err != nil || f < 0 || f > 255.0001 {
				return Paint{}, fmt.Errorf("colour %q", v)
			}
			ch[i] = uint8(math.Round(f))
		}
		return Paint{Kind: PaintColor, R: ch[0], G: ch[1], B: ch[2], A: ch[3]}, nil
	}
	if c, ok := namedColors[ls]; ok {
		return Paint{Kind: PaintColor, R: c[0], G: c[1], B: c[2], A: 255}, nil
	}
	return Paint{}, fmt.Errorf("colour %q is not supported; use #RRGGBB", v)
}

// parseFraction parses an opacity: a number (clamped to 0–1) or a percentage.
func parseFraction(v string) (float64, error) {
	s := strings.TrimSpace(v)
	pct := strings.HasSuffix(s, "%")
	f, err := strconv.ParseFloat(strings.TrimSuffix(s, "%"), 64)
	if err != nil || math.IsNaN(f) {
		return 0, fmt.Errorf("%q is not a number", v)
	}
	if pct {
		f /= 100
	}
	return math.Max(0, math.Min(1, f)), nil
}

// parseLength parses a user-unit length (a number, optionally with "px").
func parseLength(v string) (float64, error) {
	s := strings.TrimSuffix(strings.TrimSpace(v), "px")
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
		return 0, fmt.Errorf("length %q (only user units or px)", v)
	}
	return f, nil
}

// parseNumberList parses numbers separated by whitespace and/or commas.
func parseNumberList(s string) ([]float64, error) {
	fields := strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' || r == '\t' || r == '\n' || r == '\r' })
	out := make([]float64, 0, len(fields))
	for _, f := range fields {
		v, err := strconv.ParseFloat(f, 64)
		if err != nil || math.IsInf(v, 0) || math.IsNaN(v) {
			return nil, fmt.Errorf("%q is not a number", f)
		}
		out = append(out, v)
	}
	return out, nil
}

// ParseTransform parses an SVG transform list: matrix, translate, scale, rotate, skewX, skewY.
func ParseTransform(s string) (svgpath.Matrix, error) {
	m := svgpath.Identity
	rest := strings.TrimSpace(s)
	for rest != "" {
		open := strings.IndexByte(rest, '(')
		closeIdx := strings.IndexByte(rest, ')')
		if open <= 0 || closeIdx < open {
			return m, fmt.Errorf("transform %q", s)
		}
		name := strings.TrimSpace(rest[:open])
		args, err := parseNumberList(rest[open+1 : closeIdx])
		if err != nil {
			return m, fmt.Errorf("transform %q: %v", s, err)
		}
		rest = strings.TrimLeft(rest[closeIdx+1:], " \t\r\n,")
		var t svgpath.Matrix
		bad := func() error { return fmt.Errorf("transform %s(%v): wrong number of arguments", name, args) }
		switch name {
		case "matrix":
			if len(args) != 6 {
				return m, bad()
			}
			t = svgpath.Matrix{A: args[0], B: args[1], C: args[2], D: args[3], E: args[4], F: args[5]}
		case "translate":
			if len(args) != 1 && len(args) != 2 {
				return m, bad()
			}
			t = svgpath.Matrix{A: 1, D: 1, E: args[0]}
			if len(args) == 2 {
				t.F = args[1]
			}
		case "scale":
			if len(args) != 1 && len(args) != 2 {
				return m, bad()
			}
			sx, sy := args[0], args[0]
			if len(args) == 2 {
				sy = args[1]
			}
			t = svgpath.Matrix{A: sx, D: sy}
		case "rotate":
			if len(args) != 1 && len(args) != 3 {
				return m, bad()
			}
			sin, cos := math.Sincos(args[0] * math.Pi / 180)
			t = svgpath.Matrix{A: cos, B: sin, C: -sin, D: cos}
			if len(args) == 3 {
				cx, cy := args[1], args[2]
				t = svgpath.Matrix{A: 1, D: 1, E: cx, F: cy}.Mul(t).Mul(svgpath.Matrix{A: 1, D: 1, E: -cx, F: -cy})
			}
		case "skewX", "skewY":
			if len(args) != 1 {
				return m, bad()
			}
			k := math.Tan(args[0] * math.Pi / 180)
			if name == "skewX" {
				t = svgpath.Matrix{A: 1, C: k, D: 1}
			} else {
				t = svgpath.Matrix{A: 1, B: k, D: 1}
			}
		default:
			return m, fmt.Errorf("transform function %q", name)
		}
		m = m.Mul(t)
	}
	return m, nil
}
