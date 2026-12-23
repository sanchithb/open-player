// Package configcheck validates OpenPlayer documents: strict JSON decoding (spec §S4.1)
// followed by JSON Schema validation with readable, flattened errors.
package configcheck

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"golang.org/x/text/language"
	"golang.org/x/text/message"
)

// MaxConfigBytes is the size limit of a configuration document (§S4.1: 256 KB).
const MaxConfigBytes = 256 * 1024

// SyntaxError is a strict-JSON violation with its position.
type SyntaxError struct {
	Line, Column int // 1-based; 0 when unknown
	Msg          string
}

func (e *SyntaxError) Error() string {
	if e.Line > 0 {
		return fmt.Sprintf("line %d, column %d: %s", e.Line, e.Column, e.Msg)
	}
	return e.Msg
}

// Decode parses strict JSON as packages do (§S4.1): UTF-8 without a byte-order mark,
// exactly one value, no comments or trailing commas, and no duplicate object keys
// (duplicates are ambiguous across parsers and unsafe for signed documents). Numbers are
// kept as json.Number so large integers and decimals are not rounded.
func Decode(data []byte) (any, error) {
	if bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}) {
		return nil, &SyntaxError{Line: 1, Column: 1, Msg: "the document starts with a UTF-8 byte-order mark; strict JSON parsers reject it"}
	}
	if !utf8.Valid(data) {
		off := 0
		for off < len(data) {
			r, size := utf8.DecodeRune(data[off:])
			if r == utf8.RuneError && size <= 1 {
				break
			}
			off += size
		}
		l, c := position(data, off)
		return nil, &SyntaxError{Line: l, Column: c, Msg: "invalid UTF-8"}
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	v, err := decodeValue(dec, data, "")
	if err != nil {
		return nil, err
	}
	if tok, err := dec.Token(); err != io.EOF {
		off := int(dec.InputOffset())
		l, c := position(data, off)
		if err != nil {
			return nil, &SyntaxError{Line: l, Column: c, Msg: "unexpected data after the JSON value: " + err.Error()}
		}
		return nil, &SyntaxError{Line: l, Column: c, Msg: fmt.Sprintf("unexpected data after the JSON value: %v", tok)}
	}
	return v, nil
}

func decodeValue(dec *json.Decoder, data []byte, ptr string) (any, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, syntaxError(err, dec, data)
	}
	switch t := tok.(type) {
	case json.Delim:
		switch t {
		case '{':
			obj := map[string]any{}
			for dec.More() {
				kt, err := dec.Token()
				if err != nil {
					return nil, syntaxError(err, dec, data)
				}
				key := kt.(string)
				if _, dup := obj[key]; dup {
					l, c := position(data, keyStart(data, int(dec.InputOffset())))
					return nil, &SyntaxError{Line: l, Column: c, Msg: fmt.Sprintf("duplicate key %q in object %s", key, displayPointer(ptr))}
				}
				val, err := decodeValue(dec, data, ptr+"/"+escapeToken(key))
				if err != nil {
					return nil, err
				}
				obj[key] = val
			}
			if _, err := dec.Token(); err != nil {
				return nil, syntaxError(err, dec, data)
			}
			return obj, nil
		case '[':
			arr := []any{}
			for i := 0; dec.More(); i++ {
				val, err := decodeValue(dec, data, fmt.Sprintf("%s/%d", ptr, i))
				if err != nil {
					return nil, err
				}
				arr = append(arr, val)
			}
			if _, err := dec.Token(); err != nil {
				return nil, syntaxError(err, dec, data)
			}
			return arr, nil
		}
		return nil, &SyntaxError{Msg: fmt.Sprintf("unexpected %v", t)}
	default:
		return tok, nil // string, json.Number, bool, nil
	}
}

func syntaxError(err error, dec *json.Decoder, data []byte) error {
	off := int(dec.InputOffset())
	var se *json.SyntaxError
	if errors.As(err, &se) {
		off = int(se.Offset)
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		off = len(data)
		err = errors.New("unexpected end of input")
	}
	l, c := position(data, off)
	return &SyntaxError{Line: l, Column: c, Msg: err.Error()}
}

// keyStart returns the offset of the opening quote of the string that ends just before
// end (the decoder's offset after reading an object key).
func keyStart(data []byte, end int) int {
	for i := end - 2; i >= 0; i-- {
		if data[i] != '"' {
			continue
		}
		backslashes := 0
		for j := i - 1; j >= 0 && data[j] == '\\'; j-- {
			backslashes++
		}
		if backslashes%2 == 0 {
			return i
		}
	}
	return 0
}

// position converts a byte offset to a 1-based line and column (in characters).
func position(data []byte, off int) (int, int) {
	if off > len(data) {
		off = len(data)
	}
	line, col := 1, 1
	for _, r := range string(data[:off]) {
		if r == '\n' {
			line, col = line+1, 1
		} else {
			col++
		}
	}
	return line, col
}

func escapeToken(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "~", "~0"), "/", "~1")
}

func displayPointer(p string) string {
	if p == "" {
		return "(root)"
	}
	return p
}

// Issue is one schema violation.
type Issue struct {
	Pointer string `json:"pointer"` // JSON Pointer into the document; "" is the root
	Message string `json:"message"`
	Keyword string `json:"keyword"` // schema keyword location, e.g. "/properties/ui/…/type"
}

var printer = message.NewPrinter(language.English)

// Validate checks doc against sch and returns every violation, sorted by pointer.
func Validate(sch *jsonschema.Schema, doc any) []Issue {
	err := sch.Validate(doc)
	if err == nil {
		return nil
	}
	var ve *jsonschema.ValidationError
	if !errors.As(err, &ve) {
		return []Issue{{Message: err.Error()}}
	}
	var issues []Issue
	collect(ve, &issues)
	seen := map[string]bool{}
	out := issues[:0]
	for _, is := range issues {
		k := is.Pointer + "\x00" + is.Message
		if !seen[k] {
			seen[k] = true
			out = append(out, is)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Pointer < out[j].Pointer })
	return out
}

func collect(e *jsonschema.ValidationError, out *[]Issue) {
	if len(e.Causes) == 0 {
		ptr := ""
		for _, t := range e.InstanceLocation {
			ptr += "/" + escapeToken(t)
		}
		*out = append(*out, Issue{
			Pointer: ptr,
			Message: e.ErrorKind.LocalizedString(printer),
			Keyword: "/" + strings.Join(e.ErrorKind.KeywordPath(), "/"),
		})
		return
	}
	for _, c := range e.Causes {
		collect(c, out)
	}
}
