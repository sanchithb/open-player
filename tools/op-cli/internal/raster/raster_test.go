package raster

import (
	"bytes"
	"errors"
	"image/png"
	"os"
	"testing"

	"openplayer.dev/tools/op-cli/internal/svg"
)

const defaultSet = "../../../../schemas/icons/default"

func load(t *testing.T, src string) *svg.Icon {
	t.Helper()
	icon, err := svg.ParseIcon([]byte(src))
	if err != nil {
		t.Fatal(err)
	}
	return icon
}

func TestPlayIconPixels(t *testing.T) {
	data, err := os.ReadFile(defaultSet + "/icon-play.svg")
	if err != nil {
		t.Skip("default icon set not available")
	}
	icon, _ := svg.ParseIcon(data)
	for _, size := range []int{40, 27} {
		img, err := Render(icon, size, true)
		if err != nil {
			t.Fatal(err)
		}
		if img.Bounds().Dx() != size || img.Bounds().Dy() != size {
			t.Fatalf("size %v", img.Bounds())
		}
		// Inside the triangle (left-centre of play_arrow-fill): opaque white.
		c := img.NRGBAAt(size*45/100, size/2)
		if c.A < 250 || c.R != 255 || c.G != 255 || c.B != 255 {
			t.Errorf("%d px: pixel inside the triangle = %v", size, c)
		}
		// Corners: transparent.
		for _, p := range [][2]int{{0, 0}, {size - 1, 0}, {0, size - 1}, {size - 1, size - 1}} {
			if a := img.NRGBAAt(p[0], p[1]).A; a != 0 {
				t.Errorf("%d px: corner %v alpha %d", size, p, a)
			}
		}
		// Antialiasing: partially covered edge pixels exist.
		partial := 0
		for i := 3; i < len(img.Pix); i += 4 {
			if img.Pix[i] > 0 && img.Pix[i] < 255 {
				partial++
			}
		}
		if partial == 0 {
			t.Errorf("%d px: no antialiased edge pixels", size)
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			t.Fatal(err)
		}
		back, err := png.Decode(&buf)
		if err != nil || back.Bounds() != img.Bounds() {
			t.Fatalf("PNG round trip: %v", err)
		}
	}
}

func TestEvenOddAndNonZero(t *testing.T) {
	// Two concentric squares drawn in the same direction: nonzero fills the hole, evenodd keeps it.
	square := `M2 2H18V18H2ZM6 6H14V14H6Z`
	nz, _ := Render(load(t, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="`+square+`"/></svg>`), 20, true)
	eo, _ := Render(load(t, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path fill-rule="evenodd" d="`+square+`"/></svg>`), 20, true)
	if nz.NRGBAAt(10, 10).A != 255 || eo.NRGBAAt(10, 10).A != 0 || eo.NRGBAAt(4, 4).A != 255 {
		t.Errorf("centre: nonzero %d, evenodd %d; ring evenodd %d", nz.NRGBAAt(10, 10).A, eo.NRGBAAt(10, 10).A, eo.NRGBAAt(4, 4).A)
	}
	// A self-intersecting star under evenodd is rejected.
	star := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M10 1L15 19L1 7H19L5 19Z"/></svg>`
	if _, err := Render(load(t, star), 20, true); !errors.Is(err, ErrSelfIntersection) {
		t.Errorf("self-intersecting evenodd: %v", err)
	}
}

func TestMulticolourAndOpacity(t *testing.T) {
	src := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#FF0000"/><rect x="5" width="5" height="10" fill="#0000FF" opacity="0.5"/></svg>`
	img, err := Render(load(t, src), 10, false)
	if err != nil {
		t.Fatal(err)
	}
	if c := img.NRGBAAt(2, 5); c.R != 255 || c.G != 0 || c.B != 0 || c.A != 255 {
		t.Errorf("red half %v", c)
	}
	if c := img.NRGBAAt(7, 5); c.R < 125 || c.R > 130 || c.B < 125 || c.B > 130 || c.A != 255 {
		t.Errorf("blended half %v", c)
	}
	mono, _ := Render(load(t, src), 10, true)
	if c := mono.NRGBAAt(7, 5); c.R != 255 || c.G != 255 || c.B != 255 || c.A != 255 {
		t.Errorf("mono %v", c)
	}
}
