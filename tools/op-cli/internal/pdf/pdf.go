// Package pdf writes single-page vector PDFs (PDF 1.4) of filled paths, as used for Xcode
// asset-catalog images ("preserves-vector-representation"). The output is deterministic:
// no dates, uncompressed content, fixed object order.
package pdf

import (
	"bytes"
	"fmt"
	"sort"

	"openplayer.dev/tools/op-cli/internal/svgpath"
)

// Fill is one filled path in viewBox coordinates.
type Fill struct {
	Path    svgpath.Path
	EvenOdd bool
	R, G, B float64 // 0–1
	Alpha   float64 // 0–1
}

const decimals = 4

// Icon returns a PDF whose page is size×size points and shows the viewBox content fitted and
// centred (xMidYMid meet), with the y axis flipped to PDF's bottom-up coordinates.
func Icon(viewBox [4]float64, size float64, fills []Fill, comment string) []byte {
	minX, minY, w, h := viewBox[0], viewBox[1], viewBox[2], viewBox[3]
	s := size / max(w, h)
	ox, oy := (size-w*s)/2, (size-h*s)/2
	m := svgpath.Matrix{A: s, D: -s, E: ox - minX*s, F: size - oy + minY*s}

	// ExtGState per distinct alpha below 1.
	alphas := map[string]float64{}
	for _, f := range fills {
		if f.Alpha < 1 {
			alphas[svgpath.FormatNumber(f.Alpha, decimals)] = f.Alpha
		}
	}
	keys := make([]string, 0, len(alphas))
	for k := range alphas {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	gsName := map[string]string{}
	for i, k := range keys {
		gsName[k] = fmt.Sprintf("GS%d", i)
	}

	var content bytes.Buffer
	n := func(v float64) string { return svgpath.FormatNumber(v, decimals) }
	for _, f := range fills {
		if f.Alpha <= 0 || len(f.Path) == 0 {
			continue
		}
		content.WriteString("q\n")
		if f.Alpha < 1 {
			fmt.Fprintf(&content, "/%s gs\n", gsName[n(f.Alpha)])
		}
		fmt.Fprintf(&content, "%s %s %s rg\n", n(f.R), n(f.G), n(f.B))
		for _, seg := range f.Path.Cubics().Transform(m) {
			switch seg.Op {
			case svgpath.MoveTo:
				fmt.Fprintf(&content, "%s %s m\n", n(seg.Pts[0].X), n(seg.Pts[0].Y))
			case svgpath.LineTo:
				fmt.Fprintf(&content, "%s %s l\n", n(seg.Pts[0].X), n(seg.Pts[0].Y))
			case svgpath.CubicTo:
				fmt.Fprintf(&content, "%s %s %s %s %s %s c\n", n(seg.Pts[0].X), n(seg.Pts[0].Y), n(seg.Pts[1].X), n(seg.Pts[1].Y), n(seg.Pts[2].X), n(seg.Pts[2].Y))
			case svgpath.Close:
				content.WriteString("h\n")
			}
		}
		if f.EvenOdd {
			content.WriteString("f*\n")
		} else {
			content.WriteString("f\n")
		}
		content.WriteString("Q\n")
	}

	var objs []string
	objs = append(objs, "<< /Type /Catalog /Pages 2 0 R >>")
	objs = append(objs, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	var res bytes.Buffer
	res.WriteString("<< /ExtGState <<")
	for i, k := range keys {
		fmt.Fprintf(&res, " /%s %d 0 R", gsName[k], 6+i)
	}
	res.WriteString(" >> >>")
	objs = append(objs, fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %s %s] /Resources %s /Contents 4 0 R >>", n(size), n(size), res.String()))
	objs = append(objs, fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", content.Len(), content.String()))
	objs = append(objs, "<< /Producer (op-cli icons build) >>")
	for _, k := range keys {
		objs = append(objs, fmt.Sprintf("<< /Type /ExtGState /ca %s >>", k))
	}

	var out bytes.Buffer
	out.WriteString("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")
	if comment != "" {
		fmt.Fprintf(&out, "%% %s\n", comment)
	}
	offsets := make([]int, len(objs))
	for i, o := range objs {
		offsets[i] = out.Len()
		fmt.Fprintf(&out, "%d 0 obj\n%s\nendobj\n", i+1, o)
	}
	xref := out.Len()
	fmt.Fprintf(&out, "xref\n0 %d\n0000000000 65535 f \n", len(objs)+1)
	for _, off := range offsets {
		fmt.Fprintf(&out, "%010d 00000 n \n", off)
	}
	fmt.Fprintf(&out, "trailer\n<< /Size %d /Root 1 0 R /Info 5 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objs)+1, xref)
	return out.Bytes()
}
