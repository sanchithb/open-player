package configcheck

import (
	"encoding/json"
	"strings"
	"testing"

	"openplayer.dev/tools/op-cli/internal/schemas"
)

func TestDecodeStrict(t *testing.T) {
	v, err := Decode([]byte(`{"version":1,"big":12345678901234567890,"a":[1.5,{"b":null}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if n := v.(map[string]any)["big"].(json.Number); n.String() != "12345678901234567890" {
		t.Fatalf("number not preserved: %s", n)
	}
	cases := map[string]string{
		`{"a":1,"a":2}`:               "duplicate key \"a\"",
		`{"x":{"b":1,"b":1}}`:         "/x",
		`{"a":1,}`:                    "invalid character",
		`{"a":1} // comment`:          "after the JSON value",
		`{"a":1}{}`:                   "after the JSON value",
		"\xEF\xBB\xBF{}":              "byte-order mark",
		"{\"a\":\"\xff\"}":            "invalid UTF-8",
		`{"a":`:                       "unexpected end of input",
		"{\n  \"a\": 1,\n  \"a\": 2}": "line 3",
	}
	for in, want := range cases {
		if _, err := Decode([]byte(in)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("Decode(%q) = %v, want error containing %q", in, err, want)
		}
	}
}

func TestValidateFlattensErrors(t *testing.T) {
	set, err := schemas.Embedded()
	if err != nil {
		t.Fatal(err)
	}
	id, err := set.Add("t", []byte(`{"$schema":"https://json-schema.org/draft/2020-12/schema","$id":"https://openplayer.dev/schemas/t/v1.json",
	  "type":"object","required":["version"],"properties":{"version":{"const":1},
	  "color":{"$ref":"https://openplayer.dev/schemas/common/v1.json#/$defs/Color"}},"additionalProperties":false}`), false)
	if err != nil {
		t.Fatal(err)
	}
	sch, err := set.Compile(id)
	if err != nil {
		t.Fatal(err)
	}
	doc, _ := Decode([]byte(`{"color":"white","extra":true}`))
	issues := Validate(sch, doc)
	got := map[string]bool{}
	for _, is := range issues {
		got[is.Pointer] = true
	}
	if !got[""] || !got["/color"] {
		t.Fatalf("expected root (missing version, extra key) and /color issues, got %+v", issues)
	}
	ok, _ := Decode([]byte(`{"version":1,"color":"#3D7EFF80"}`))
	if issues := Validate(sch, ok); len(issues) != 0 {
		t.Fatalf("valid document rejected: %+v", issues)
	}
}
