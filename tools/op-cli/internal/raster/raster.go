// Package raster renders icons to antialiased RGBA images with golang.org/x/image/vector.
//
// The vector rasteriser accumulates signed area, which yields the nonzero fill rule. The
// evenodd rule is rendered as the XOR of the subpaths' coverages, which is exact when no
// subpath intersects itself; self-intersecting subpaths under evenodd are rejected rather
// than rendered wrongly.
package raster

import (
	"errors"
	"fmt"
	"image"
	"image/draw"
	"math"

	"golang.org/x/image/vector"

	"openplayer.dev/tools/op-cli/internal/svg"
	"openplayer.dev/tools/op-cli/internal/svgpath"
)

// ErrSelfIntersection reports an evenodd subpath that crosses itself.
var ErrSelfIntersection = errors.New("evenodd fill of a self-intersecting subpath is not supported")

// Render draws icon into a size×size image, fitted and centred (xMidYMid meet). With mono,
// every shape is white (an alpha mask to tint, §S14.3); otherwise shapes keep their colours
// (currentColor is white).
func Render(icon *svg.Icon, size int, mono bool) (*image.NRGBA, error) {
	minX, minY, w, h := icon.ViewBox[0], icon.ViewBox[1], icon.ViewBox[2], icon.ViewBox[3]
	s := float64(size) / max(w, h)
	m := svgpath.Matrix{A: s, D: s, E: (float64(size)-w*s)/2 - minX*s, F: (float64(size)-h*s)/2 - minY*s}
	acc := make([]float64, size*size*4) // premultiplied RGBA, 0–1
	for i, sh := range icon.Shapes {
		cov, err := coverage(sh.Path.Transform(m), sh.EvenOdd, size)
		if err != nil {
			return nil, fmt.Errorf("shape %d (<%s>, line %d): %w", i+1, sh.Element, sh.Line, err)
		}
		r, g, b := 1.0, 1.0, 1.0
		if !mono && sh.Fill.Kind == svg.PaintColor {
			r, g, b = float64(sh.Fill.R)/255, float64(sh.Fill.G)/255, float64(sh.Fill.B)/255
		}
		for p, c := range cov {
			a := c * sh.Opacity
			if a <= 0 {
				continue
			}
			o := p * 4
			acc[o] = r*a + acc[o]*(1-a)
			acc[o+1] = g*a + acc[o+1]*(1-a)
			acc[o+2] = b*a + acc[o+2]*(1-a)
			acc[o+3] = a + acc[o+3]*(1-a)
		}
	}
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	for p := 0; p < size*size; p++ {
		o := p * 4
		a := acc[o+3]
		if a <= 0 {
			continue
		}
		img.Pix[o] = to8(acc[o] / a)
		img.Pix[o+1] = to8(acc[o+1] / a)
		img.Pix[o+2] = to8(acc[o+2] / a)
		img.Pix[o+3] = to8(a)
	}
	return img, nil
}

func to8(v float64) uint8 { return uint8(math.Round(math.Max(0, math.Min(1, v)) * 255)) }

// coverage returns per-pixel coverage (0–1) of a path in pixel coordinates.
func coverage(p svgpath.Path, evenOdd bool, size int) ([]float64, error) {
	if !evenOdd {
		return mask(p, size), nil
	}
	out := make([]float64, size*size)
	for _, sub := range p.Subpaths() {
		if selfIntersects(sub) {
			return nil, ErrSelfIntersection
		}
		c := mask(sub, size)
		for i := range out {
			out[i] = out[i] + c[i] - 2*out[i]*c[i] // XOR of coverages
		}
	}
	return out, nil
}

func mask(p svgpath.Path, size int) []float64 {
	r := vector.NewRasterizer(size, size)
	r.DrawOp = draw.Src
	open := false
	for _, s := range p {
		f := func(q svgpath.Point) (float32, float32) { return float32(q.X), float32(q.Y) }
		switch s.Op {
		case svgpath.MoveTo:
			if open {
				r.ClosePath()
			}
			x, y := f(s.Pts[0])
			r.MoveTo(x, y)
			open = true
		case svgpath.LineTo:
			x, y := f(s.Pts[0])
			r.LineTo(x, y)
		case svgpath.QuadTo:
			bx, by := f(s.Pts[0])
			cx, cy := f(s.Pts[1])
			r.QuadTo(bx, by, cx, cy)
		case svgpath.CubicTo:
			bx, by := f(s.Pts[0])
			cx, cy := f(s.Pts[1])
			dx, dy := f(s.Pts[2])
			r.CubeTo(bx, by, cx, cy, dx, dy)
		case svgpath.Close:
			r.ClosePath()
			open = false
		}
	}
	if open {
		r.ClosePath() // fills close open subpaths implicitly
	}
	a := image.NewAlpha(image.Rect(0, 0, size, size))
	r.Draw(a, a.Bounds(), image.Opaque, image.Point{})
	out := make([]float64, size*size)
	for i, v := range a.Pix {
		out[i] = float64(v) / 255
	}
	return out
}

// selfIntersects reports whether a closed subpath crosses itself (flattened to 1/16 px).
func selfIntersects(sub svgpath.Path) bool {
	polys := sub.Flatten(1.0 / 16)
	if len(polys) == 0 {
		return false
	}
	pts := polys[0]
	if len(pts) > 1 && pts[0] != pts[len(pts)-1] {
		pts = append(pts, pts[0])
	}
	n := len(pts) - 1
	for i := 0; i < n; i++ {
		for j := i + 2; j < n; j++ {
			if i == 0 && j == n-1 {
				continue // adjacent through the closing segment
			}
			if properIntersect(pts[i], pts[i+1], pts[j], pts[j+1]) {
				return true
			}
		}
	}
	return false
}

func cross(o, a, b svgpath.Point) float64 { return (a.X-o.X)*(b.Y-o.Y) - (a.Y-o.Y)*(b.X-o.X) }

// properIntersect reports whether segments ab and cd cross at a single interior point.
func properIntersect(a, b, c, d svgpath.Point) bool {
	d1, d2 := cross(c, d, a), cross(c, d, b)
	d3, d4 := cross(a, b, c), cross(a, b, d)
	const eps = 1e-9
	return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
}
