package pdf

import (
	"bytes"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"openplayer.dev/tools/op-cli/internal/svgpath"
)

// parsed is a minimal reader for the PDFs this package writes: it follows startxref to the
// xref table, checks every offset and returns the objects and the content stream.
type parsed struct {
	objects map[int]string
	content string
}

func parsePDF(t *testing.T, data []byte) parsed {
	t.Helper()
	if !bytes.HasPrefix(data, []byte("%PDF-1.4\n")) || !bytes.HasSuffix(data, []byte("%%EOF\n")) {
		t.Fatal("header or trailer missing")
	}
	m := regexp.MustCompile(`startxref\n(\d+)\n%%EOF\n$`).FindSubmatch(data)
	if m == nil {
		t.Fatal("no startxref")
	}
	xref, _ := strconv.Atoi(string(m[1]))
	if !bytes.HasPrefix(data[xref:], []byte("xref\n0 ")) {
		t.Fatalf("startxref %d does not point at the xref table", xref)
	}
	lines := strings.Split(string(data[xref:]), "\n")
	var count int
	fmt.Sscanf(lines[1], "0 %d", &count)
	if lines[2] != "0000000000 65535 f " {
		t.Fatalf("free entry %q", lines[2])
	}
	p := parsed{objects: map[int]string{}}
	for i := 1; i < count; i++ {
		entry := lines[2+i]
		if len(entry)+1 != 20 || !strings.HasSuffix(entry, " 00000 n ") {
			t.Fatalf("xref entry %d %q is not 20 bytes", i, entry)
		}
		off, _ := strconv.Atoi(entry[:10])
		head := fmt.Sprintf("%d 0 obj\n", i)
		if !bytes.HasPrefix(data[off:], []byte(head)) {
			t.Fatalf("object %d not at offset %d", i, off)
		}
		end := bytes.Index(data[off:], []byte("\nendobj\n"))
		p.objects[i] = string(data[off+len(head) : off+end])
	}
	if !strings.Contains(string(data[xref:]), fmt.Sprintf("/Size %d", count)) {
		t.Fatal("trailer /Size does not match the xref table")
	}
	stream := p.objects[4]
	lm := regexp.MustCompile(`^<< /Length (\d+) >>\nstream\n`).FindStringSubmatch(stream)
	if lm == nil {
		t.Fatalf("content object: %q", stream[:min(60, len(stream))])
	}
	length, _ := strconv.Atoi(lm[1])
	body := stream[len(lm[0]):]
	if !strings.HasSuffix(body, "endstream") || len(body)-len("endstream") != length {
		t.Fatalf("/Length %d does not match the stream (%d bytes)", length, len(body)-len("endstream"))
	}
	p.content = body[:length]
	return p
}

// checkContent validates operators and operand counts of the content stream.
func checkContent(t *testing.T, content string, mediaBox float64) {
	t.Helper()
	arity := map[string]int{"q": 0, "Q": 0, "m": 2, "l": 2, "c": 6, "h": 0, "f": 0, "f*": 0, "rg": 3, "gs": 1}
	var operands []string
	depth := 0
	for _, tok := range strings.Fields(content) {
		if _, err := strconv.ParseFloat(tok, 64); err == nil || strings.HasPrefix(tok, "/") {
			operands = append(operands, tok)
			continue
		}
		n, ok := arity[tok]
		if !ok {
			t.Fatalf("unknown operator %q", tok)
		}
		if len(operands) != n {
			t.Fatalf("operator %s with %d operands", tok, len(operands))
		}
		if tok == "m" || tok == "l" || tok == "c" {
			for _, o := range operands {
				v, _ := strconv.ParseFloat(o, 64)
				if v < -0.01 || v > mediaBox+0.01 {
					t.Fatalf("coordinate %v outside the page", v)
				}
			}
		}
		switch tok {
		case "q":
			depth++
		case "Q":
			depth--
		}
		operands = operands[:0]
	}
	if depth != 0 || len(operands) != 0 {
		t.Fatal("unbalanced q/Q or dangling operands")
	}
}

func TestIconPDF(t *testing.T) {
	play, _ := svgpath.Parse("M320-203v-560l440 280-440 280Z")
	ring, _ := svgpath.Parse("M480-880a400 400 0 1 1 0 800a400 400 0 1 1 0-800Zm0 100a300 300 0 1 0 0 600a300 300 0 1 0 0-600Z")
	data := Icon([4]float64{0, -960, 960, 960}, 24, []Fill{
		{Path: play, Alpha: 1},
		{Path: ring, EvenOdd: true, R: 1, G: 0.5, B: 0, Alpha: 0.5},
	}, "test")
	p := parsePDF(t, data)
	if !strings.Contains(p.objects[3], "/MediaBox [0 0 24 24]") || !strings.Contains(p.objects[3], "/GS0 6 0 R") {
		t.Fatalf("page object %q", p.objects[3])
	}
	if p.objects[6] != "<< /Type /ExtGState /ca 0.5 >>" {
		t.Fatalf("ExtGState %q", p.objects[6])
	}
	checkContent(t, p.content, 24)
	for _, want := range []string{"0 0 0 rg", "1 0.5 0 rg", "/GS0 gs", "f*", " c\n"} {
		if !strings.Contains(p.content, want) {
			t.Errorf("content lacks %q", want)
		}
	}
	// (320,-203) in a 960 box at 24 pt: x = 8, y = 24 - (757 * 0.025) = 5.075.
	if !strings.HasPrefix(strings.SplitN(p.content, "rg\n", 2)[1], "8 5.075 m\n") {
		t.Errorf("first moveto: %q", p.content[:40])
	}
	if !bytes.Equal(data, Icon([4]float64{0, -960, 960, 960}, 24, []Fill{{Path: play, Alpha: 1}, {Path: ring, EvenOdd: true, R: 1, G: 0.5, B: 0, Alpha: 0.5}}, "test")) {
		t.Error("output is not deterministic")
	}
}
