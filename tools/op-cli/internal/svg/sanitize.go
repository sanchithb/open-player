// Package svg implements the icon rules of spec §S14.3: the sanitiser that packages apply to
// remote SVG icons (Lint) and the subset of SVG that op-cli icons build renders (ParseIcon).
package svg

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"
)

// MaxBytes is the size limit of an icon file (§S14.3: 16 KB).
const MaxBytes = 16 * 1024

// Rule identifiers reported by Lint (README "Sanitising rules").
const (
	RuleXML           = "xml"                // well-formed UTF-8 XML, root <svg>, no DTD or processing instructions
	RuleSize          = "size"               // at most MaxBytes
	RuleScript        = "script"             // no <script>
	RuleForeignObject = "foreign-object"     // no <foreignObject>
	RuleEventAttr     = "event-attribute"    // no on* attributes (nor animations that set them)
	RuleExternalRef   = "external-reference" // href/xlink:href must start with "#"; no xml-stylesheet, no @import
	RuleCSSURL        = "css-url"            // CSS url() only as url(#id); no image-set()/image()/cross-fade()/element(); no CSS escapes
	RuleViewBox       = "viewbox"            // root viewBox with four numbers and positive width and height
)

// Finding is one violation of a sanitising rule.
type Finding struct {
	Rule string `json:"rule"`
	Line int    `json:"line"` // 1-based; 0 when not tied to a position
	Msg  string `json:"message"`
}

func (f Finding) String() string {
	if f.Line > 0 {
		return fmt.Sprintf("line %d: %s: %s", f.Line, f.Rule, f.Msg)
	}
	return fmt.Sprintf("%s: %s", f.Rule, f.Msg)
}

var animationElements = map[string]bool{"animate": true, "set": true, "animatetransform": true, "animatemotion": true, "animatecolor": true, "discard": true}

// Lint applies the §S14.3 sanitising rules and returns every violation (none = safe).
func Lint(data []byte) []Finding {
	var out []Finding
	add := func(rule string, line int, format string, args ...any) {
		out = append(out, Finding{Rule: rule, Line: line, Msg: fmt.Sprintf(format, args...)})
	}
	if len(data) > MaxBytes {
		add(RuleSize, 0, "%d bytes exceeds the limit of %d bytes", len(data), MaxBytes)
	}
	body := bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	if !utf8.Valid(body) {
		add(RuleXML, 0, "not valid UTF-8")
		return out
	}
	d := xml.NewDecoder(bytes.NewReader(body))
	d.Strict = true
	d.CharsetReader = func(label string, input io.Reader) (io.Reader, error) {
		if strings.EqualFold(label, "utf-8") || strings.EqualFold(label, "utf8") {
			return input, nil
		}
		return nil, fmt.Errorf("encoding %q is not allowed (UTF-8 only)", label)
	}
	depth := 0
	sawRoot := false
	var stack []string
	for {
		tok, err := d.Token()
		line, _ := d.InputPos()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			add(RuleXML, line, "not well-formed XML: %v", err)
			return out
		}
		switch t := tok.(type) {
		case xml.ProcInst:
			if t.Target == "xml" {
				continue
			}
			if strings.EqualFold(t.Target, "xml-stylesheet") {
				add(RuleExternalRef, line, "<?xml-stylesheet?> references an external style sheet")
			} else {
				add(RuleXML, line, "processing instruction <?%s?> is not allowed", t.Target)
			}
		case xml.Directive:
			add(RuleXML, line, "<!%s> is not allowed (DTDs and entities can expand or load external content)", firstWord(string(t)))
		case xml.StartElement:
			name := strings.ToLower(t.Name.Local)
			if depth == 0 {
				if sawRoot {
					add(RuleXML, line, "more than one root element")
				}
				sawRoot = true
				if name != "svg" {
					add(RuleXML, line, "the root element must be <svg>, got <%s>", t.Name.Local)
				} else {
					checkViewBox(t, line, add)
				}
			}
			switch name {
			case "script":
				add(RuleScript, line, "<script> is not allowed")
			case "foreignobject":
				add(RuleForeignObject, line, "<foreignObject> is not allowed")
			}
			for _, a := range t.Attr {
				an := strings.ToLower(a.Name.Local)
				switch {
				case strings.HasPrefix(an, "on"):
					add(RuleEventAttr, line, "event attribute %s on <%s> is not allowed", qname(a.Name), t.Name.Local)
				case an == "href":
					if !strings.HasPrefix(strings.TrimSpace(a.Value), "#") {
						add(RuleExternalRef, line, "%s=%q on <%s> is not a same-document reference (#id)", qname(a.Name), truncate(a.Value), t.Name.Local)
					}
				case an == "style":
					checkCSS(a.Value, line, add)
				default:
					if strings.Contains(strings.ToLower(a.Value), "url(") {
						checkCSS(a.Value, line, add)
					}
				}
				if animationElements[name] && (an == "attributename") {
					target := strings.ToLower(strings.TrimSpace(a.Value))
					if i := strings.LastIndex(target, ":"); i >= 0 {
						target = target[i+1:]
					}
					if strings.HasPrefix(target, "on") {
						add(RuleEventAttr, line, "<%s> animates the event attribute %s", t.Name.Local, a.Value)
					} else if target == "href" {
						add(RuleExternalRef, line, "<%s> animates %s, which can load external content", t.Name.Local, a.Value)
					}
				}
			}
			stack = append(stack, name)
			depth++
		case xml.EndElement:
			depth--
			stack = stack[:len(stack)-1]
		case xml.CharData:
			if len(stack) > 0 && stack[len(stack)-1] == "style" {
				checkCSS(string(t), line, add)
			}
		}
	}
	if !sawRoot {
		add(RuleXML, 0, "no root element")
	}
	return out
}

func checkViewBox(t xml.StartElement, line int, add func(string, int, string, ...any)) {
	for _, a := range t.Attr {
		if a.Name.Local == "viewBox" && a.Name.Space == "" {
			if _, err := ParseViewBox(a.Value); err != nil {
				add(RuleViewBox, line, "%v", err)
			}
			return
		}
	}
	add(RuleViewBox, line, "the root <svg> has no viewBox")
}

// ParseViewBox parses "min-x min-y width height" (whitespace and/or commas).
func ParseViewBox(s string) ([4]float64, error) {
	var vb [4]float64
	nums, err := parseNumberList(s)
	if err != nil || len(nums) != 4 {
		return vb, fmt.Errorf("viewBox %q must be four numbers", s)
	}
	copy(vb[:], nums)
	if vb[2] <= 0 || vb[3] <= 0 {
		return vb, fmt.Errorf("viewBox %q must have a positive width and height", s)
	}
	return vb, nil
}

// checkCSS enforces the CSS part of the rules on a style attribute, a <style> element or a
// presentation attribute that contains url(.
func checkCSS(css string, line int, add func(string, int, string, ...any)) {
	lower := strings.ToLower(css)
	if strings.Contains(css, `\`) {
		add(RuleCSSURL, line, "CSS escapes (\\) are not allowed: they can hide url() and @import")
	}
	if strings.Contains(lower, "@import") {
		add(RuleExternalRef, line, "CSS @import is not allowed")
	}
	for _, fn := range []string{"image-set(", "-webkit-image-set(", "image(", "cross-fade(", "element("} {
		if idx := strings.Index(lower, fn); idx >= 0 && (idx == 0 || !isIdentChar(lower[idx-1])) {
			add(RuleCSSURL, line, "CSS %s) can load external images", strings.TrimSuffix(fn, "("))
		}
	}
	for i := 0; ; {
		j := strings.Index(lower[i:], "url(")
		if j < 0 {
			break
		}
		start := i + j + len("url(")
		arg := strings.TrimLeft(css[start:], " \t\r\n\f")
		arg = strings.TrimLeft(arg, `"'`)
		if !strings.HasPrefix(arg, "#") {
			end := strings.IndexByte(arg, ')')
			if end < 0 {
				end = len(arg)
			}
			add(RuleCSSURL, line, "url(%s) is not a same-document reference url(#id)", truncate(arg[:end]))
		}
		i = start
	}
}

func isIdentChar(c byte) bool {
	return c == '-' || c == '_' || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
}

func qname(n xml.Name) string {
	if n.Space == "" {
		return n.Local
	}
	if n.Space == "http://www.w3.org/1999/xlink" {
		return "xlink:" + n.Local
	}
	return n.Local
}

func firstWord(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexAny(s, " \t\r\n["); i >= 0 {
		return s[:i]
	}
	return s
}

func truncate(s string) string {
	if len(s) > 60 {
		return s[:57] + "..."
	}
	return s
}
