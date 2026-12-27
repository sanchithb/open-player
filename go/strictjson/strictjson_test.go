package strictjson

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestDecodeValues(t *testing.T) {
	v, err := Decode([]byte(` {"a": [1, -0.5e+2, true, false, null, "x\u00e9\n\ud83d\ude00\/"], "b": {}} `))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"a": []any{json.Number("1"), json.Number("-0.5e+2"), true, false, nil, "xé\n😀/"},
		"b": map[string]any{},
	}
	if !reflect.DeepEqual(v, want) {
		t.Fatalf("got %#v", v)
	}
}

func TestDecodeRejects(t *testing.T) {
	cases := map[string]string{
		"bom":              "\xEF\xBB\xBF{}",
		"duplicate":        `{"a": 1, "a": 2}`,
		"nested duplicate": `{"x": [{"k": 1, "k": 1}]}`,
		"lone high":        `"\ud800"`,
		"lone high + text": `"\ud800x"`,
		"high + non-low":   `"\ud800\u0041"`,
		"lone low":         `"\udc00"`,
		"invalid utf-8":    "\"\xff\"",
		"utf-8 surrogate":  "\"\xed\xa0\x80\"",
		"overlong":         "\"\xc0\xaf\"",
		"control char":     "\"a\tb\"",
		"bad escape":       `"\x"`,
		"short \\u":        `"\u12"`,
		"trailing data":    `{} {}`,
		"trailing comma":   `[1,]`,
		"comment":          `{} // x`,
		"leading zero":     `01`,
		"bare dot":         `1.`,
		"leading dot":      `.5`,
		"plus":             `+1`,
		"empty exponent":   `1e`,
		"overflow":         `1e400`,
		"NaN":              `NaN`,
		"single quotes":    `{'a': 1}`,
		"unterminated":     `"abc`,
		"empty":            ``,
		"truncated object": `{"a":`,
		"missing colon":    `{"a" 1}`,
		"non-string key":   `{1: 2}`,
	}
	for name, in := range cases {
		if _, err := Decode([]byte(in)); err == nil {
			t.Errorf("%s: %q accepted", name, in)
		} else {
			var se *SyntaxError
			if !errors.As(err, &se) {
				t.Errorf("%s: not a SyntaxError: %v", name, err)
			}
		}
	}
}

func TestDecodeAccepts(t *testing.T) {
	for _, in := range []string{`0`, `-0`, `1e-400`, `1.7976931348623157e308`, `"\u0000"`, `"\uDBFF\uDFFF"`, "\"\uFFFD\"", `[]`, `[[[]]]`, "\t{\r\n}\n"} {
		if _, err := Decode([]byte(in)); err != nil {
			t.Errorf("%q: %v", in, err)
		}
	}
}

func TestPositions(t *testing.T) {
	_, err := Decode([]byte("{\n  \"a\": 1,\n  \"a\": 2\n}"))
	var se *SyntaxError
	if !errors.As(err, &se) || se.Line != 3 || se.Column != 3 || !strings.Contains(se.Msg, `duplicate member "a"`) {
		t.Fatalf("got %v", err)
	}
}

func TestDepthLimit(t *testing.T) {
	deep := strings.Repeat("[", MaxDepth) + strings.Repeat("]", MaxDepth)
	if _, err := Decode([]byte(deep)); err != nil {
		t.Fatalf("depth %d rejected: %v", MaxDepth, err)
	}
	deeper := strings.Repeat("[", MaxDepth+1) + strings.Repeat("]", MaxDepth+1)
	if _, err := Decode([]byte(deeper)); err == nil {
		t.Fatal("depth limit not enforced")
	}
}

func TestDecodeObject(t *testing.T) {
	if _, err := DecodeObject([]byte(`[]`)); err == nil {
		t.Fatal("array accepted as object")
	}
	if o, err := DecodeObject([]byte(`{"a":"b"}`)); err != nil || o["a"] != "b" {
		t.Fatalf("%v %v", o, err)
	}
}
