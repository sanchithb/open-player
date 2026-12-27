package jcs

import (
	"bufio"
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

// RFC 8785 Appendix B: ECMAScript-compatible number serialisation samples.
var appendixB = []struct{ bits, want string }{
	{"0000000000000000", "0"},
	{"8000000000000000", "0"},
	{"0000000000000001", "5e-324"},
	{"8000000000000001", "-5e-324"},
	{"7fefffffffffffff", "1.7976931348623157e+308"},
	{"ffefffffffffffff", "-1.7976931348623157e+308"},
	{"4340000000000000", "9007199254740992"},
	{"c340000000000000", "-9007199254740992"},
	{"4430000000000000", "295147905179352830000"},
	{"44b52d02c7e14af5", "9.999999999999997e+22"},
	{"44b52d02c7e14af6", "1e+23"},
	{"44b52d02c7e14af7", "1.0000000000000001e+23"},
	{"444b1ae4d6e2ef4e", "999999999999999700000"},
	{"444b1ae4d6e2ef4f", "999999999999999900000"},
	{"444b1ae4d6e2ef50", "1e+21"},
	{"3eb0c6f7a0b5ed8c", "9.999999999999997e-7"},
	{"3eb0c6f7a0b5ed8d", "0.000001"},
	{"41b3de4355555553", "333333333.3333332"},
	{"41b3de4355555554", "333333333.33333325"},
	{"41b3de4355555555", "333333333.3333333"},
	{"41b3de4355555556", "333333333.3333334"},
	{"41b3de4355555557", "333333333.33333343"},
	{"becbf647612f3696", "-0.0000033333333333333333"},
	{"43143ff3c1cb0959", "1424953923781206.2"}, // round to even
}

func fromBits(t *testing.T, h string) float64 {
	t.Helper()
	u, err := strconv.ParseUint(h, 16, 64)
	if err != nil {
		t.Fatal(err)
	}
	return math.Float64frombits(u)
}

func TestAppendixBNumbers(t *testing.T) {
	for _, c := range appendixB {
		got, err := FormatNumber(fromBits(t, c.bits))
		if err != nil || got != c.want {
			t.Errorf("%s: got %q (%v), want %q", c.bits, got, err, c.want)
		}
	}
	for _, bad := range []string{"7fffffffffffffff", "7ff0000000000000", "fff0000000000000"} {
		if _, err := FormatNumber(fromBits(t, bad)); err == nil {
			t.Errorf("%s (NaN/Infinity) accepted", bad)
		}
	}
}

func TestNumberFormsAndRoundTrip(t *testing.T) {
	for in, want := range map[string]string{
		"1": "1", "-1": "-1", "1.0": "1", "100": "100", "1e2": "100", "1E21": "1e+21", "1e20": "100000000000000000000",
		"0.1": "0.1", "1e-6": "0.000001", "1e-7": "1e-7", "123e-9": "1.23e-7", "-0.0": "0", "0.5e-6": "5e-7",
		"9007199254740993": "9007199254740992", "1e-400": "0", "2e-3": "0.002", "4.50": "4.5", "1E30": "1e+30",
	} {
		got, err := Canonicalize([]byte(in))
		if err != nil || string(got) != want {
			t.Errorf("%s: got %q (%v), want %q", in, got, err, want)
		}
	}
	r := rand.New(rand.NewPCG(1, 2))
	for i := 0; i < 100000; i++ {
		f := math.Float64frombits(r.Uint64())
		if math.IsNaN(f) || math.IsInf(f, 0) {
			continue
		}
		s, err := FormatNumber(f)
		if err != nil {
			t.Fatal(err)
		}
		back, err := strconv.ParseFloat(s, 64)
		if err != nil || back != f && !(f == 0 && back == 0) {
			t.Fatalf("%x: %s does not round-trip (%v)", math.Float64bits(f), s, err)
		}
	}
}

// RFC 8785 §3.2.2 and §3.2.3: the sample document, and §3.2.4: its UTF-8 bytes.
func TestRFCSample(t *testing.T) {
	in := `{
  "numbers": [333333333.33333329, 1E30, 4.50,
              2e-3, 0.000000000000000000000000001],
  "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
  "literals": [null, true, false]
}`
	got, err := Canonicalize([]byte(in))
	if err != nil {
		t.Fatal(err)
	}
	wantHex := strings.Join(strings.Fields(`
7b 22 6c 69 74 65 72 61 6c 73 22 3a 5b 6e 75 6c 6c 2c 74 72
75 65 2c 66 61 6c 73 65 5d 2c 22 6e 75 6d 62 65 72 73 22 3a
5b 33 33 33 33 33 33 33 33 33 2e 33 33 33 33 33 33 33 2c 31
65 2b 33 30 2c 34 2e 35 2c 30 2e 30 30 32 2c 31 65 2d 32 37
5d 2c 22 73 74 72 69 6e 67 22 3a 22 e2 82 ac 24 5c 75 30 30
30 66 5c 6e 41 27 42 5c 22 5c 5c 5c 5c 5c 22 2f 22 7d`), "")
	if hex.EncodeToString(got) != wantHex {
		t.Fatalf("got %s\n%x", got, got)
	}
}

func TestRFCSortingExample(t *testing.T) {
	in := `{
  "\u20ac": "Euro Sign",
  "\r": "Carriage Return",
  "\ufb33": "Hebrew Letter Dalet With Dagesh",
  "1": "One",
  "\ud83d\ude00": "Emoji: Grinning Face",
  "\u0080": "Control",
  "\u00f6": "Latin Small Letter O With Diaeresis"
}`
	got, err := Canonicalize([]byte(in))
	if err != nil {
		t.Fatal(err)
	}
	var order []string
	dec := json.NewDecoder(bytes.NewReader(got))
	dec.Token()
	for dec.More() {
		dec.Token() // name
		v, _ := dec.Token()
		order = append(order, v.(string))
	}
	want := []string{"Carriage Return", "One", "Control", "Latin Small Letter O With Diaeresis", "Euro Sign", "Emoji: Grinning Face", "Hebrew Letter Dalet With Dagesh"}
	if fmt.Sprint(order) != fmt.Sprint(want) {
		t.Fatalf("order %q", order)
	}
}

// The input/output pairs of the RFC 8785 reference implementation's test data
// (github.com/cyberphone/json-canonicalization, testdata/input and testdata/output).
var referenceTestData = []struct{ name, in, out string }{
	{"arrays", "[\n  56,\n  {\n    \"d\": true,\n    \"10\": null,\n    \"1\": [ ]\n  }\n]\n",
		`[56,{"1":[],"10":null,"d":true}]`},
	{"french", "{\n  \"peach\": \"This sorting order\",\n  \"p\u00e9ch\u00e9\": \"is wrong according to French\",\n  \"p\u00eache\": \"but canonicalization MUST\",\n  \"sin\":   \"ignore locale\"\n}\n",
		"{\"peach\":\"This sorting order\",\"p\u00e9ch\u00e9\":\"is wrong according to French\",\"p\u00eache\":\"but canonicalization MUST\",\"sin\":\"ignore locale\"}"},
	{"structures", "{\n  \"1\": {\"f\": {\"f\": \"hi\",\"F\": 5} ,\"\\n\": 56.0},\n  \"10\": { },\n  \"\": \"empty\",\n  \"a\": { },\n  \"111\": [ {\"e\": \"yes\",\"E\": \"no\" } ],\n  \"A\": { }\n}",
		`{"":"empty","1":{"\n":56,"f":{"F":5,"f":"hi"}},"10":{},"111":[{"E":"no","e":"yes"}],"A":{},"a":{}}`},
	{"unicode", "{\n  \"Unnormalized Unicode\":\"A\\u030a\"\n}\n",
		"{\"Unnormalized Unicode\":\"A\u030a\"}"},
	{"values", "{\n  \"numbers\": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],\n  \"string\": \"\\u20ac$\\u000F\\u000aA'\\u0042\\u0022\\u005c\\\\\\\"\\/\",\n  \"literals\": [null, true, false]\n}",
		"{\"literals\":[null,true,false],\"numbers\":[333333333.3333333,1e+30,4.5,0.002,1e-27],\"string\":\"\u20ac$\\u000f\\nA'B\\\"\\\\\\\\\\\"/\"}"},
	{"weird", "{\n  \"\\u20ac\": \"Euro Sign\",\n  \"\\r\": \"Carriage Return\",\n  \"\\u000a\": \"Newline\",\n  \"1\": \"One\",\n  \"\\u0080\": \"Control\\u007f\",\n  \"\\ud83d\\ude02\": \"Smiley\",\n  \"\\u00f6\": \"Latin Small Letter O With Diaeresis\",\n  \"\\ufb33\": \"Hebrew Letter Dalet With Dagesh\",\n  \"</script>\": \"Browser Challenge\"\n}\n",
		"{\"\\n\":\"Newline\",\"\\r\":\"Carriage Return\",\"1\":\"One\",\"</script>\":\"Browser Challenge\",\"\u0080\":\"Control\x7f\",\"\u00f6\":\"Latin Small Letter O With Diaeresis\",\"\u20ac\":\"Euro Sign\",\"\U0001F602\":\"Smiley\",\"\ufb33\":\"Hebrew Letter Dalet With Dagesh\"}"},
}

func TestReferenceTestData(t *testing.T) {
	for _, c := range referenceTestData {
		got, err := Canonicalize([]byte(c.in))
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if string(got) != c.out {
			t.Errorf("%s:\n got  %q\n want %q", c.name, got, c.out)
		}
		// Canonical text is a fixed point.
		again, err := Canonicalize(got)
		if err != nil || !bytes.Equal(again, got) {
			t.Errorf("%s: not idempotent: %q (%v)", c.name, again, err)
		}
	}
}

func TestAppendGoValues(t *testing.T) {
	got, err := Marshal(map[string]any{"b": []any{int64(1), uint8(2), float32(0.5), json.Number("1e3")}, "a": json.RawMessage(`{"y":1,"x":[true]}`), "c": nil})
	if err != nil || string(got) != `{"a":{"x":[true],"y":1},"b":[1,2,0.5,1000],"c":null}` {
		t.Fatalf("%s %v", got, err)
	}
	if _, err := Marshal(map[string]any{"x": struct{}{}}); err == nil {
		t.Fatal("unsupported type accepted")
	}
	if _, err := Marshal("\xff"); err == nil {
		t.Fatal("invalid UTF-8 accepted")
	}
	if _, err := Marshal(math.Inf(1)); err == nil {
		t.Fatal("Infinity accepted")
	}
}

func TestLess(t *testing.T) {
	// U+1F600 (a surrogate pair in UTF-16) sorts before U+FB33, although its code point is larger.
	if !Less("\U0001F600", "\uFB33") || Less("\uFB33", "\U0001F600") || !Less("a", "ab") || Less("", "") {
		t.Fatal("UTF-16 order")
	}
}

// TestAgainstNode compares the serialisation with V8 (RFC 8785 Appendix B suggests a live
// ECMAScript reference): random doubles and random documents with names across the BMP and the
// astral planes. Skipped when node is not installed.
func TestAgainstNode(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not installed")
	}
	if testing.Short() {
		t.Skip("short mode")
	}
	r := rand.New(rand.NewPCG(7, 11))
	var in bytes.Buffer
	var want []string
	// Numbers: random bit patterns, integers, short decimals and values around the format boundaries.
	nums := []float64{1e21, 1e-6, 1e-7, 999999999999999900000, 0.1, 0.2 + 0.1, 5e-324, math.MaxFloat64, 9007199254740993, 123456789012345680000}
	for i := 0; i < 60000; i++ {
		switch i % 4 {
		case 0:
			f := math.Float64frombits(r.Uint64())
			if !math.IsNaN(f) && !math.IsInf(f, 0) {
				nums = append(nums, f)
			}
		case 1:
			nums = append(nums, float64(r.Int64N(1<<62))-float64(1<<61))
		case 2:
			nums = append(nums, float64(r.IntN(2000000)-1000000)/math.Pow(10, float64(r.IntN(12))))
		default:
			nums = append(nums, r.NormFloat64()*math.Pow(10, float64(r.IntN(60)-30)))
		}
	}
	for _, f := range nums {
		fmt.Fprintf(&in, "n %016x\n", math.Float64bits(f))
		s, err := FormatNumber(f)
		if err != nil {
			t.Fatal(err)
		}
		want = append(want, s)
	}
	// Documents: canonicalised by V8 as JSON.stringify with members sorted by UTF-16 code units.
	for i := 0; i < 3000; i++ {
		doc := randomValue(r, 0)
		text, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&in, "d %s\n", text)
		c, err := Canonicalize(text)
		if err != nil {
			t.Fatalf("%s: %v", text, err)
		}
		want = append(want, string(c))
	}
	script := `
const lines = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean);
const canon = (v) => {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
};
const out = lines.map((l) => {
  if (l[0] === "n") { const f = Buffer.from(l.slice(2), "hex").readDoubleBE(0); return JSON.stringify(f); }
  return canon(JSON.parse(l.slice(2)));
});
process.stdout.write(out.join("\n") + "\n");`
	cmd := exec.Command(node, "-e", script)
	cmd.Stdin = &in
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("node: %v", err)
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	i := 0
	for sc.Scan() {
		if i >= len(want) {
			t.Fatal("node returned too many lines")
		}
		if sc.Text() != want[i] {
			t.Errorf("line %d: node %q, Go %q", i, sc.Text(), want[i])
			if t.Failed() && i > 20 {
				break
			}
		}
		i++
	}
	if i != len(want) {
		t.Fatalf("node returned %d lines, want %d", i, len(want))
	}
}

func randomValue(r *rand.Rand, depth int) any {
	k := r.IntN(8)
	if depth > 3 {
		k = r.IntN(5)
	}
	switch k {
	case 0:
		return nil
	case 1:
		return r.IntN(2) == 0
	case 2:
		return randomString(r)
	case 3:
		return math.Float64frombits(r.Uint64()&^(0x7ff<<52) | uint64(r.IntN(0x7fe))<<52)
	case 4:
		return float64(r.IntN(1000)) / 8
	case 5, 6:
		m := map[string]any{}
		for n := r.IntN(6); n > 0; n-- {
			m[randomString(r)] = randomValue(r, depth+1)
		}
		return m
	default:
		a := []any{}
		for n := r.IntN(5); n > 0; n-- {
			a = append(a, randomValue(r, depth+1))
		}
		return a
	}
}

func randomString(r *rand.Rand) string {
	var b []rune
	for n := r.IntN(6); n > 0; n-- {
		var c rune
		switch r.IntN(5) {
		case 0:
			c = rune(r.IntN(0x80)) // ASCII, controls included
		case 1:
			c = rune(0x80 + r.IntN(0x780))
		case 2:
			c = rune(0xE000 + r.IntN(0x2000)) // above the surrogates
		case 3:
			c = rune(0x10000 + r.IntN(0x10000)) // astral: a surrogate pair in UTF-16
		default:
			c = rune(0x800 + r.IntN(0xD000))
		}
		if utf8.ValidRune(c) {
			b = append(b, c)
		}
	}
	return string(b)
}
