// Package strictjson parses JSON text the strict way OpenPlayer documents require: the RFC 8259
// grammar plus the I-JSON rules of RFC 7493 that RFC 8785 (JCS) relies on.
//
//   - UTF-8 without a byte-order mark; invalid UTF-8 is an error;
//   - exactly one value, surrounded by optional whitespace;
//   - no duplicate member names in an object (ambiguous across parsers, unsafe for signed data);
//   - no lone surrogates in strings (a \uD800–\uDFFF escape must be a valid pair);
//   - numbers must be finite IEEE 754 doubles (1e400 is rejected; values that underflow become 0,
//     as in ECMAScript);
//   - nesting deeper than MaxDepth is rejected.
//
// Decode returns map[string]any, []any, string, json.Number (the literal text, so schema
// validation sees the exact value), bool or nil.
package strictjson

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// MaxDepth is the deepest nesting of arrays and objects Decode accepts.
const MaxDepth = 512

// SyntaxError is a violation with its position (1-based line and column, in characters).
type SyntaxError struct {
	Offset int // byte offset
	Line   int
	Column int
	Msg    string
}

func (e *SyntaxError) Error() string {
	return fmt.Sprintf("line %d, column %d: %s", e.Line, e.Column, e.Msg)
}

// Decode parses data strictly.
func Decode(data []byte) (any, error) {
	p := &parser{data: data}
	if bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}) {
		return nil, p.errAt(0, "the document starts with a UTF-8 byte-order mark")
	}
	v, err := p.value("")
	if err != nil {
		return nil, err
	}
	p.skipWS()
	if p.pos != len(data) {
		return nil, p.errAt(p.pos, "unexpected data after the JSON value")
	}
	return v, nil
}

// DecodeObject parses data strictly and requires an object at the root.
func DecodeObject(data []byte) (map[string]any, error) {
	v, err := Decode(data)
	if err != nil {
		return nil, err
	}
	obj, ok := v.(map[string]any)
	if !ok {
		return nil, &SyntaxError{Line: 1, Column: 1, Msg: "the root must be a JSON object"}
	}
	return obj, nil
}

type parser struct {
	data  []byte
	pos   int
	depth int
}

func (p *parser) errAt(off int, format string, args ...any) error {
	if off > len(p.data) {
		off = len(p.data)
	}
	line, col := 1, 1
	for _, r := range string(p.data[:off]) {
		if r == '\n' {
			line, col = line+1, 1
		} else {
			col++
		}
	}
	return &SyntaxError{Offset: off, Line: line, Column: col, Msg: fmt.Sprintf(format, args...)}
}

func (p *parser) skipWS() {
	for p.pos < len(p.data) {
		switch p.data[p.pos] {
		case ' ', '\t', '\n', '\r':
			p.pos++
		default:
			return
		}
	}
}

func (p *parser) value(ptr string) (any, error) {
	p.skipWS()
	if p.pos >= len(p.data) {
		return nil, p.errAt(p.pos, "unexpected end of input")
	}
	switch c := p.data[p.pos]; {
	case c == '{':
		return p.object(ptr)
	case c == '[':
		return p.array(ptr)
	case c == '"':
		return p.str()
	case c == 't':
		return true, p.literal("true")
	case c == 'f':
		return false, p.literal("false")
	case c == 'n':
		return nil, p.literal("null")
	case c == '-' || (c >= '0' && c <= '9'):
		return p.number()
	default:
		return nil, p.errAt(p.pos, "unexpected character %s", quoteByte(c))
	}
}

func quoteByte(c byte) string {
	if c >= 0x20 && c < 0x7f {
		return strconv.QuoteRune(rune(c))
	}
	return fmt.Sprintf("0x%02x", c)
}

func (p *parser) literal(word string) error {
	if !bytes.HasPrefix(p.data[p.pos:], []byte(word)) {
		return p.errAt(p.pos, "invalid literal (expected %s)", word)
	}
	p.pos += len(word)
	return nil
}

func (p *parser) enter() error {
	p.depth++
	if p.depth > MaxDepth {
		return p.errAt(p.pos, "nesting deeper than %d levels", MaxDepth)
	}
	return nil
}

func (p *parser) object(ptr string) (any, error) {
	if err := p.enter(); err != nil {
		return nil, err
	}
	defer func() { p.depth-- }()
	p.pos++ // '{'
	obj := map[string]any{}
	p.skipWS()
	if p.pos < len(p.data) && p.data[p.pos] == '}' {
		p.pos++
		return obj, nil
	}
	for {
		p.skipWS()
		if p.pos >= len(p.data) {
			return nil, p.errAt(p.pos, "unexpected end of input in object %s", display(ptr))
		}
		if p.data[p.pos] != '"' {
			return nil, p.errAt(p.pos, "expected a member name in object %s", display(ptr))
		}
		keyStart := p.pos
		key, err := p.str()
		if err != nil {
			return nil, err
		}
		if _, dup := obj[key]; dup {
			return nil, p.errAt(keyStart, "duplicate member %q in object %s", key, display(ptr))
		}
		p.skipWS()
		if p.pos >= len(p.data) || p.data[p.pos] != ':' {
			return nil, p.errAt(p.pos, "expected ':' after member name %q", key)
		}
		p.pos++
		v, err := p.value(ptr + "/" + escapeToken(key))
		if err != nil {
			return nil, err
		}
		obj[key] = v
		p.skipWS()
		if p.pos >= len(p.data) {
			return nil, p.errAt(p.pos, "unexpected end of input in object %s", display(ptr))
		}
		switch p.data[p.pos] {
		case ',':
			p.pos++
		case '}':
			p.pos++
			return obj, nil
		default:
			return nil, p.errAt(p.pos, "expected ',' or '}' in object %s", display(ptr))
		}
	}
}

func (p *parser) array(ptr string) (any, error) {
	if err := p.enter(); err != nil {
		return nil, err
	}
	defer func() { p.depth-- }()
	p.pos++ // '['
	arr := []any{}
	p.skipWS()
	if p.pos < len(p.data) && p.data[p.pos] == ']' {
		p.pos++
		return arr, nil
	}
	for i := 0; ; i++ {
		v, err := p.value(fmt.Sprintf("%s/%d", ptr, i))
		if err != nil {
			return nil, err
		}
		arr = append(arr, v)
		p.skipWS()
		if p.pos >= len(p.data) {
			return nil, p.errAt(p.pos, "unexpected end of input in array %s", display(ptr))
		}
		switch p.data[p.pos] {
		case ',':
			p.pos++
		case ']':
			p.pos++
			return arr, nil
		default:
			return nil, p.errAt(p.pos, "expected ',' or ']' in array %s", display(ptr))
		}
	}
}

// str parses a string starting at the opening quote.
func (p *parser) str() (string, error) {
	start := p.pos
	p.pos++ // opening quote
	var buf []byte
	seg := p.pos
	for {
		if p.pos >= len(p.data) {
			return "", p.errAt(start, "unterminated string")
		}
		c := p.data[p.pos]
		switch {
		case c == '"':
			var s string
			if buf == nil {
				s = string(p.data[seg:p.pos])
			} else {
				s = string(append(buf, p.data[seg:p.pos]...))
			}
			p.pos++
			return s, nil
		case c == '\\':
			buf = append(buf, p.data[seg:p.pos]...)
			escStart := p.pos
			p.pos++
			if p.pos >= len(p.data) {
				return "", p.errAt(start, "unterminated string")
			}
			switch e := p.data[p.pos]; e {
			case '"', '\\', '/':
				buf = append(buf, e)
				p.pos++
			case 'b':
				buf = append(buf, '\b')
				p.pos++
			case 'f':
				buf = append(buf, '\f')
				p.pos++
			case 'n':
				buf = append(buf, '\n')
				p.pos++
			case 'r':
				buf = append(buf, '\r')
				p.pos++
			case 't':
				buf = append(buf, '\t')
				p.pos++
			case 'u':
				r, ok := p.hex4(p.pos + 1)
				if !ok {
					return "", p.errAt(escStart, "invalid \\u escape")
				}
				p.pos += 5
				if utf16.IsSurrogate(r) {
					if r >= 0xDC00 {
						return "", p.errAt(escStart, "lone low surrogate \\u%04x", r)
					}
					var r2 rune = -1
					if p.pos+1 < len(p.data) && p.data[p.pos] == '\\' && p.data[p.pos+1] == 'u' {
						r2, ok = p.hex4(p.pos + 2)
						if !ok {
							return "", p.errAt(p.pos, "invalid \\u escape")
						}
					}
					if r2 < 0xDC00 || r2 > 0xDFFF {
						return "", p.errAt(escStart, "lone high surrogate \\u%04x", r)
					}
					p.pos += 6
					r = utf16.DecodeRune(r, r2)
				}
				buf = utf8.AppendRune(buf, r)
			default:
				return "", p.errAt(escStart, "invalid escape \\%c", e)
			}
			seg = p.pos
		case c < 0x20:
			return "", p.errAt(p.pos, "unescaped control character 0x%02x in string", c)
		case c < 0x80:
			p.pos++
		default:
			r, size := utf8.DecodeRune(p.data[p.pos:])
			if r == utf8.RuneError && size <= 1 {
				return "", p.errAt(p.pos, "invalid UTF-8")
			}
			p.pos += size
		}
	}
}

func (p *parser) hex4(at int) (rune, bool) {
	if at+4 > len(p.data) {
		return 0, false
	}
	var r rune
	for _, c := range p.data[at : at+4] {
		r <<= 4
		switch {
		case c >= '0' && c <= '9':
			r |= rune(c - '0')
		case c >= 'a' && c <= 'f':
			r |= rune(c-'a') + 10
		case c >= 'A' && c <= 'F':
			r |= rune(c-'A') + 10
		default:
			return 0, false
		}
	}
	return r, true
}

func (p *parser) number() (any, error) {
	start := p.pos
	d := p.data
	if p.pos < len(d) && d[p.pos] == '-' {
		p.pos++
	}
	switch {
	case p.pos < len(d) && d[p.pos] == '0':
		p.pos++
	case p.pos < len(d) && d[p.pos] >= '1' && d[p.pos] <= '9':
		for p.pos < len(d) && d[p.pos] >= '0' && d[p.pos] <= '9' {
			p.pos++
		}
	default:
		return nil, p.errAt(start, "invalid number")
	}
	if p.pos < len(d) && d[p.pos] == '.' {
		p.pos++
		n := p.pos
		for p.pos < len(d) && d[p.pos] >= '0' && d[p.pos] <= '9' {
			p.pos++
		}
		if p.pos == n {
			return nil, p.errAt(start, "invalid number: digits expected after '.'")
		}
	}
	if p.pos < len(d) && (d[p.pos] == 'e' || d[p.pos] == 'E') {
		p.pos++
		if p.pos < len(d) && (d[p.pos] == '+' || d[p.pos] == '-') {
			p.pos++
		}
		n := p.pos
		for p.pos < len(d) && d[p.pos] >= '0' && d[p.pos] <= '9' {
			p.pos++
		}
		if p.pos == n {
			return nil, p.errAt(start, "invalid number: digits expected in the exponent")
		}
	}
	lit := string(d[start:p.pos])
	f, err := strconv.ParseFloat(lit, 64)
	if err != nil && (!errors.Is(err, strconv.ErrRange) || math.IsInf(f, 0)) {
		return nil, p.errAt(start, "number %s is outside the range of IEEE 754 doubles", lit)
	}
	return json.Number(lit), nil
}

func escapeToken(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "~", "~0"), "/", "~1")
}

func display(ptr string) string {
	if ptr == "" {
		return "(root)"
	}
	return ptr
}
