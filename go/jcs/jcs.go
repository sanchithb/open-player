// Package jcs implements the JSON Canonicalization Scheme (RFC 8785): the canonical form that
// OpenPlayer signs for commands and overlays (spec §S12.2, "signature profile") and that the
// packages compute with JSON.stringify-compatible serialisation.
//
//   - no whitespace;
//   - literals as null, true, false;
//   - strings escaped as ECMAScript JSON.stringify does (only ", \ and U+0000–U+001F, with
//     \b \t \n \f \r and lower-case \u00xx), everything else as UTF-8;
//   - numbers as ECMAScript Number.prototype.toString (shortest round-trip digits; -0 is 0);
//   - object members sorted by the UTF-16 code units of their names, recursively; array order kept.
//
// Input text is parsed with package strictjson (I-JSON: no duplicate names, no lone surrogates,
// finite doubles).
package jcs

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"

	"openplayer.dev/go/strictjson"
)

// Canonicalize parses JSON text strictly and returns its canonical form.
func Canonicalize(data []byte) ([]byte, error) {
	v, err := strictjson.Decode(data)
	if err != nil {
		return nil, err
	}
	return Append(nil, v)
}

// Marshal returns the canonical form of a decoded JSON value.
func Marshal(v any) ([]byte, error) { return Append(nil, v) }

// Append appends the canonical form of v to dst. v may be nil, bool, string, json.Number,
// float64, float32, any Go integer type (converted to a double, as ECMAScript would hold it),
// map[string]any, []any, or a json.RawMessage (parsed strictly, then canonicalised).
func Append(dst []byte, v any) ([]byte, error) {
	switch x := v.(type) {
	case nil:
		return append(dst, "null"...), nil
	case bool:
		if x {
			return append(dst, "true"...), nil
		}
		return append(dst, "false"...), nil
	case string:
		return AppendString(dst, x)
	case json.Number:
		f, err := strconv.ParseFloat(string(x), 64)
		if err != nil && (!errors.Is(err, strconv.ErrRange) || math.IsInf(f, 0)) {
			return dst, fmt.Errorf("jcs: number %s is not a finite IEEE 754 double", x)
		}
		return AppendNumber(dst, f)
	case float64:
		return AppendNumber(dst, x)
	case float32:
		return AppendNumber(dst, float64(x))
	case int:
		return AppendNumber(dst, float64(x))
	case int8:
		return AppendNumber(dst, float64(x))
	case int16:
		return AppendNumber(dst, float64(x))
	case int32:
		return AppendNumber(dst, float64(x))
	case int64:
		return AppendNumber(dst, float64(x))
	case uint8:
		return AppendNumber(dst, float64(x))
	case uint16:
		return AppendNumber(dst, float64(x))
	case uint32:
		return AppendNumber(dst, float64(x))
	case uint:
		return AppendNumber(dst, float64(x))
	case uint64:
		return AppendNumber(dst, float64(x))
	case json.RawMessage:
		c, err := Canonicalize(x)
		if err != nil {
			return dst, err
		}
		return append(dst, c...), nil
	case []any:
		dst = append(dst, '[')
		for i, e := range x {
			if i > 0 {
				dst = append(dst, ',')
			}
			var err error
			if dst, err = Append(dst, e); err != nil {
				return dst, err
			}
		}
		return append(dst, ']'), nil
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		SortKeys(keys)
		dst = append(dst, '{')
		for i, k := range keys {
			if i > 0 {
				dst = append(dst, ',')
			}
			var err error
			if dst, err = AppendString(dst, k); err != nil {
				return dst, err
			}
			dst = append(dst, ':')
			if dst, err = Append(dst, x[k]); err != nil {
				return dst, err
			}
		}
		return append(dst, '}'), nil
	default:
		return dst, fmt.Errorf("jcs: unsupported value of type %T", v)
	}
}

// AppendString appends s as a JSON string in the JCS form. s must be valid UTF-8.
func AppendString(dst []byte, s string) ([]byte, error) {
	if !utf8.ValidString(s) {
		return dst, errors.New("jcs: string is not valid UTF-8")
	}
	const hex = "0123456789abcdef"
	dst = append(dst, '"')
	start := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 0x20 && c != '"' && c != '\\' {
			continue
		}
		dst = append(dst, s[start:i]...)
		switch c {
		case '"':
			dst = append(dst, '\\', '"')
		case '\\':
			dst = append(dst, '\\', '\\')
		case '\b':
			dst = append(dst, '\\', 'b')
		case '\t':
			dst = append(dst, '\\', 't')
		case '\n':
			dst = append(dst, '\\', 'n')
		case '\f':
			dst = append(dst, '\\', 'f')
		case '\r':
			dst = append(dst, '\\', 'r')
		default:
			dst = append(dst, '\\', 'u', '0', '0', hex[c>>4], hex[c&0xf])
		}
		start = i + 1
	}
	dst = append(dst, s[start:]...)
	return append(dst, '"'), nil
}

// AppendNumber appends f as ECMAScript Number.prototype.toString(10) writes it (ECMA-262
// Number::toString, which JSON.stringify uses). NaN and infinities are errors.
func AppendNumber(dst []byte, f float64) ([]byte, error) {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return dst, errors.New("jcs: NaN and Infinity are not valid JSON numbers")
	}
	if f == 0 { // also -0
		return append(dst, '0'), nil
	}
	if f < 0 {
		dst = append(dst, '-')
		f = -f
	}
	// Shortest digits that round-trip, closest to the exact value (ECMA-262 Note 2), from the
	// 'e' format: d.dddde±xx.
	var buf [32]byte
	b := strconv.AppendFloat(buf[:0], f, 'e', -1, 64)
	ePos := slices.Index(b, 'e')
	exp, err := strconv.Atoi(string(b[ePos+1:]))
	if err != nil {
		return dst, err
	}
	digits := make([]byte, 0, 17)
	for _, c := range b[:ePos] {
		if c != '.' {
			digits = append(digits, c)
		}
	}
	k := len(digits) // number of significant digits
	n := exp + 1     // the value is 0.digits × 10^n
	switch {
	case k <= n && n <= 21:
		dst = append(dst, digits...)
		for i := 0; i < n-k; i++ {
			dst = append(dst, '0')
		}
	case 0 < n && n <= 21:
		dst = append(dst, digits[:n]...)
		dst = append(dst, '.')
		dst = append(dst, digits[n:]...)
	case -6 < n && n <= 0:
		dst = append(dst, '0', '.')
		for i := 0; i < -n; i++ {
			dst = append(dst, '0')
		}
		dst = append(dst, digits...)
	default:
		dst = append(dst, digits[0])
		if k > 1 {
			dst = append(dst, '.')
			dst = append(dst, digits[1:]...)
		}
		dst = append(dst, 'e')
		if n-1 >= 0 {
			dst = append(dst, '+')
		} else {
			dst = append(dst, '-')
		}
		e := n - 1
		if e < 0 {
			e = -e
		}
		dst = strconv.AppendInt(dst, int64(e), 10)
	}
	return dst, nil
}

// FormatNumber returns f as ECMAScript Number.prototype.toString writes it.
func FormatNumber(f float64) (string, error) {
	b, err := AppendNumber(nil, f)
	return string(b), err
}

// SortKeys sorts member names by their UTF-16 code units (RFC 8785 §3.2.3).
func SortKeys(keys []string) {
	units := make(map[string][]uint16, len(keys))
	for _, k := range keys {
		units[k] = utf16.Encode([]rune(k))
	}
	sort.Slice(keys, func(i, j int) bool { return slices.Compare(units[keys[i]], units[keys[j]]) < 0 })
}

// Less reports whether a sorts before b in JCS member order.
func Less(a, b string) bool {
	return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b))) < 0
}
