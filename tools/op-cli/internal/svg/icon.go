package svg

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"strings"

	"openplayer.dev/tools/op-cli/internal/svgpath"
)

// PaintKind is the kind of a fill.
type PaintKind uint8

const (
	PaintNone    PaintKind = iota // fill="none"
	PaintColor                    // an sRGB colour
	PaintCurrent                  // currentColor: the tint (color.onSurface)
)

// Paint is a resolved fill.
type Paint struct {
	Kind       PaintKind
	R, G, B, A uint8
}

// Shape is one filled shape of an icon in viewBox coordinates (transforms applied).
type Shape struct {
	Path    svgpath.Path
	D       string  // the original path data when reusable verbatim (a <path> without transforms), else ""
	EvenOdd bool    // fill-rule="evenodd"
	Fill    Paint   // never PaintNone (unfilled shapes are dropped)
	Opacity float64 // opacity × fill-opacity × colour alpha × ancestor opacity, 0–1
	Element string  // source element name, for messages
	Line    int
}

// Icon is an SVG icon reduced to the subset op-cli renders.
type Icon struct {
	ViewBox [4]float64 // min-x, min-y, width, height
	Shapes  []Shape
}

// UnsupportedError reports SVG content outside the renderable subset. op-cli rejects such
// files instead of rendering them wrongly.
type UnsupportedError struct {
	Line int
	Msg  string
}

func (e *UnsupportedError) Error() string {
	if e.Line > 0 {
		return fmt.Sprintf("line %d: unsupported: %s", e.Line, e.Msg)
	}
	return "unsupported: " + e.Msg
}

// The renderable subset (README "Renderable subset").
var (
	shapeElements = map[string]bool{"path": true, "rect": true, "circle": true, "ellipse": true, "polygon": true, "polyline": true}
	ignoredText   = map[string]bool{"title": true, "desc": true}
	presentation  = map[string]bool{"fill": true, "fill-rule": true, "fill-opacity": true, "opacity": true, "clip-rule": true, "stroke": true}
	commonAttrs   = map[string]bool{"id": true, "class": true, "role": true, "focusable": true, "version": true}
	geometryAttrs = map[string][]string{
		"svg": {"width", "height", "viewBox", "preserveAspectRatio", "x", "y"}, "g": {"transform"},
		"path": {"d", "transform"}, "rect": {"x", "y", "width", "height", "rx", "ry", "transform"},
		"circle": {"cx", "cy", "r", "transform"}, "ellipse": {"cx", "cy", "rx", "ry", "transform"},
		"polygon": {"points", "transform"}, "polyline": {"points", "transform"},
	}
)

type frame struct {
	name        string
	fill        Paint
	evenOdd     bool
	fillOpacity float64
	m           svgpath.Matrix
	opacity     float64 // this element's opacity attribute
	start       int     // index of the first shape emitted inside this element
}

// ParseIcon parses an SVG icon within the renderable subset. Call Lint first: ParseIcon
// checks renderability, not safety.
func ParseIcon(data []byte) (*Icon, error) {
	d := xml.NewDecoder(bytes.NewReader(bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})))
	d.Strict = true
	icon := &Icon{}
	var stack []frame
	skip := 0 // depth inside <title>/<desc>
	for {
		tok, err := d.Token()
		line, _ := d.InputPos()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("line %d: not well-formed XML: %w", line, err)
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if skip > 0 {
				skip++
				continue
			}
			name := t.Name.Local
			if t.Name.Space != "" && t.Name.Space != "http://www.w3.org/2000/svg" {
				return nil, &UnsupportedError{line, fmt.Sprintf("element <%s> in namespace %s", name, t.Name.Space)}
			}
			if ignoredText[name] {
				skip = 1
				continue
			}
			switch {
			case len(stack) == 0 && name != "svg":
				return nil, &UnsupportedError{line, "the root element must be <svg>"}
			case len(stack) > 0 && name == "svg":
				return nil, &UnsupportedError{line, "nested <svg> elements"}
			case name != "svg" && name != "g" && !shapeElements[name]:
				return nil, &UnsupportedError{line, fmt.Sprintf("<%s> is not in the renderable subset (svg, g, path, rect, circle, ellipse, polygon, polyline, title, desc)", name)}
			}
			fr := frame{name: name, fill: Paint{Kind: PaintColor, A: 255}, fillOpacity: 1, m: svgpath.Identity, opacity: 1, start: len(icon.Shapes)}
			if len(stack) > 0 {
				p := stack[len(stack)-1]
				fr.fill, fr.evenOdd, fr.fillOpacity, fr.m = p.fill, p.evenOdd, p.fillOpacity, p.m
			}
			attrs := map[string]string{}
			for _, a := range t.Attr {
				key := a.Name.Local
				switch {
				case a.Name.Space == "xmlns" || (a.Name.Space == "" && key == "xmlns"):
					continue
				case a.Name.Space == "http://www.w3.org/XML/1998/namespace" && key == "space":
					continue
				case a.Name.Space != "":
					return nil, &UnsupportedError{line, fmt.Sprintf("attribute %s:%s on <%s>", a.Name.Space, key, name)}
				case !allowedAttr(name, key):
					return nil, &UnsupportedError{line, fmt.Sprintf("attribute %s on <%s> (supported: fill, fill-rule, fill-opacity, opacity, transform and geometry)", key, name)}
				}
				attrs[key] = strings.TrimSpace(a.Value)
			}
			if err := applyPresentation(&fr, attrs); err != nil {
				return nil, &UnsupportedError{line, fmt.Sprintf("<%s>: %v", name, err)}
			}
			if name == "svg" {
				vb, ok := attrs["viewBox"]
				if !ok {
					return nil, &UnsupportedError{line, "the root <svg> has no viewBox"}
				}
				v, err := ParseViewBox(vb)
				if err != nil {
					return nil, &UnsupportedError{line, err.Error()}
				}
				icon.ViewBox = v
				if par, ok := attrs["preserveAspectRatio"]; ok && par != "xMidYMid meet" && par != "xMidYMid" {
					return nil, &UnsupportedError{line, fmt.Sprintf("preserveAspectRatio=%q (only the default xMidYMid meet)", par)}
				}
			}
			if tr, ok := attrs["transform"]; ok {
				m, err := ParseTransform(tr)
				if err != nil {
					return nil, &UnsupportedError{line, err.Error()}
				}
				fr.m = fr.m.Mul(m)
			}
			if shapeElements[name] {
				p, verbatim, err := shapePath(name, attrs)
				if err != nil {
					return nil, &UnsupportedError{line, fmt.Sprintf("<%s>: %v", name, err)}
				}
				if fr.fill.Kind != PaintNone && len(p) > 0 {
					opacity := fr.opacity * fr.fillOpacity
					if fr.fill.Kind == PaintColor {
						opacity *= float64(fr.fill.A) / 255
					}
					for _, anc := range stack {
						opacity *= anc.opacity
					}
					sh := Shape{Path: p.Transform(fr.m), EvenOdd: fr.evenOdd, Fill: fr.fill, Opacity: opacity, Element: name, Line: line}
					if verbatim && fr.m.IsIdentity() {
						sh.D = attrs["d"]
					}
					icon.Shapes = append(icon.Shapes, sh)
				}
			}
			stack = append(stack, fr)
		case xml.EndElement:
			if skip > 0 {
				skip--
				continue
			}
			fr := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if fr.name == "g" && fr.opacity < 1 && len(icon.Shapes)-fr.start > 1 {
				return nil, &UnsupportedError{line, "opacity on a <g> with more than one shape (group opacity needs compositing; put opacity on the shapes)"}
			}
		case xml.CharData:
			if skip == 0 && len(bytes.TrimSpace(t)) > 0 && len(stack) > 0 {
				return nil, &UnsupportedError{line, fmt.Sprintf("text content in <%s>", stack[len(stack)-1].name)}
			}
		case xml.Directive:
			return nil, &UnsupportedError{line, "DTD or entity declaration"}
		}
	}
	if icon.ViewBox[2] == 0 {
		return nil, &UnsupportedError{0, "no <svg> root with a viewBox"}
	}
	return icon, nil
}

func allowedAttr(element, attr string) bool {
	if presentation[attr] || commonAttrs[attr] || strings.HasPrefix(attr, "aria-") || strings.HasPrefix(attr, "data-") || strings.HasPrefix(attr, "stroke-") {
		return true // stroke-* is irrelevant while stroke is none; stroke itself is checked
	}
	for _, a := range geometryAttrs[element] {
		if a == attr {
			return true
		}
	}
	return false
}

func applyPresentation(fr *frame, attrs map[string]string) error {
	if v, ok := attrs["fill"]; ok && v != "inherit" {
		p, err := ParsePaint(v)
		if err != nil {
			return err
		}
		fr.fill = p
	}
	switch v := attrs["fill-rule"]; v {
	case "", "inherit":
	case "nonzero":
		fr.evenOdd = false
	case "evenodd":
		fr.evenOdd = true
	default:
		return fmt.Errorf("fill-rule %q", v)
	}
	if v, ok := attrs["fill-opacity"]; ok && v != "inherit" {
		f, err := parseFraction(v)
		if err != nil {
			return fmt.Errorf("fill-opacity: %v", err)
		}
		fr.fillOpacity = f
	}
	if v, ok := attrs["opacity"]; ok {
		f, err := parseFraction(v)
		if err != nil {
			return fmt.Errorf("opacity: %v", err)
		}
		fr.opacity = f
	}
	if v, ok := attrs["stroke"]; ok && v != "none" && v != "transparent" {
		return fmt.Errorf("stroke=%q: strokes are not supported; convert them to filled outlines", v)
	}
	return nil
}

// shapePath converts a shape element to a path; verbatim reports whether the element is a
// <path> whose d attribute can be reused as is.
func shapePath(name string, a map[string]string) (svgpath.Path, bool, error) {
	num := func(key string, def float64) (float64, error) {
		v, ok := a[key]
		if !ok || v == "" {
			return def, nil
		}
		return parseLength(v)
	}
	switch name {
	case "path":
		p, err := svgpath.Parse(a["d"])
		return p, true, err
	case "rect":
		x, err1 := num("x", 0)
		y, err2 := num("y", 0)
		w, err3 := num("width", 0)
		h, err4 := num("height", 0)
		if err := errors.Join(err1, err2, err3, err4); err != nil {
			return nil, false, err
		}
		if w <= 0 || h <= 0 {
			return nil, false, nil // not rendered (SVG 1.1 §9.2)
		}
		rx, rxSet := a["rx"]
		ry, rySet := a["ry"]
		var rxv, ryv float64
		var err error
		if rxSet {
			if rxv, err = parseLength(rx); err != nil {
				return nil, false, err
			}
		}
		if rySet {
			if ryv, err = parseLength(ry); err != nil {
				return nil, false, err
			}
		}
		if !rxSet {
			rxv = ryv
		}
		if !rySet {
			ryv = rxv
		}
		rxv, ryv = min(rxv, w/2), min(ryv, h/2)
		if rxv <= 0 || ryv <= 0 {
			return svgpath.Path{
				{Op: svgpath.MoveTo, Pts: [3]svgpath.Point{{X: x, Y: y}}},
				{Op: svgpath.LineTo, Pts: [3]svgpath.Point{{X: x + w, Y: y}}},
				{Op: svgpath.LineTo, Pts: [3]svgpath.Point{{X: x + w, Y: y + h}}},
				{Op: svgpath.LineTo, Pts: [3]svgpath.Point{{X: x, Y: y + h}}},
				{Op: svgpath.Close},
			}, false, nil
		}
		d := fmt.Sprintf("M%g %gH%gA%g %g 0 0 1 %g %gV%gA%g %g 0 0 1 %g %gH%gA%g %g 0 0 1 %g %gV%gA%g %g 0 0 1 %g %gZ",
			x+rxv, y, x+w-rxv, rxv, ryv, x+w, y+ryv, y+h-ryv, rxv, ryv, x+w-rxv, y+h, x+rxv, rxv, ryv, x, y+h-ryv, y+ryv, rxv, ryv, x+rxv, y)
		p, err := svgpath.Parse(d)
		return p, false, err
	case "circle", "ellipse":
		cx, err1 := num("cx", 0)
		cy, err2 := num("cy", 0)
		var rx, ry float64
		var err3, err4 error
		if name == "circle" {
			rx, err3 = num("r", 0)
			ry = rx
		} else {
			rx, err3 = num("rx", 0)
			ry, err4 = num("ry", 0)
		}
		if err := errors.Join(err1, err2, err3, err4); err != nil {
			return nil, false, err
		}
		if rx <= 0 || ry <= 0 {
			return nil, false, nil
		}
		d := fmt.Sprintf("M%g %gA%g %g 0 0 1 %g %gA%g %g 0 0 1 %g %gA%g %g 0 0 1 %g %gA%g %g 0 0 1 %g %gZ",
			cx+rx, cy, rx, ry, cx, cy+ry, rx, ry, cx-rx, cy, rx, ry, cx, cy-ry, rx, ry, cx+rx, cy)
		p, err := svgpath.Parse(d)
		return p, false, err
	case "polygon", "polyline":
		nums, err := parseNumberList(a["points"])
		if err != nil || len(nums)%2 != 0 {
			return nil, false, fmt.Errorf("points must be pairs of numbers")
		}
		if len(nums) < 4 {
			return nil, false, nil
		}
		var b strings.Builder
		for i := 0; i < len(nums); i += 2 {
			if i == 0 {
				b.WriteString("M")
			} else {
				b.WriteString("L")
			}
			fmt.Fprintf(&b, "%g %g", nums[i], nums[i+1])
		}
		b.WriteString("Z") // a filled polyline is closed implicitly for filling
		p, err := svgpath.Parse(b.String())
		return p, false, err
	}
	return nil, false, fmt.Errorf("unknown shape")
}
