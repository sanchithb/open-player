package iconset

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"image"
	"image/draw"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"openplayer.dev/tools/op-cli/internal/svgpath"
)

const (
	setDir       = "../../../../schemas/icons/default"
	manifestPath = "../../../../schemas/icons/icons.json"
)

func loadDefault(t *testing.T) (*Manifest, []Icon) {
	t.Helper()
	if _, err := os.Stat(manifestPath); err != nil {
		t.Skip("default icon set not available")
	}
	m, err := LoadManifest(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	icons, problems := Load(m, setDir)
	if len(problems) > 0 {
		t.Fatalf("default set problems: %v", problems)
	}
	return m, icons
}

func TestDefaultSetCoversSpecKeys(t *testing.T) {
	m, icons := loadDefault(t)
	want := []string{"icon.play", "icon.pause", "icon.replay", "icon.rewind", "icon.forward", "icon.previous", "icon.next",
		"icon.volume.high", "icon.volume.low", "icon.volume.muted", "icon.captions.on", "icon.captions.off", "icon.audioDescription",
		"icon.signLanguage", "icon.audio", "icon.quality", "icon.speed", "icon.settings", "icon.chapters", "icon.pip.enter", "icon.pip.exit",
		"icon.cast", "icon.cast.connected", "icon.airplay", "icon.fullscreen.enter", "icon.fullscreen.exit", "icon.live", "icon.lock",
		"icon.close", "icon.back", "icon.check", "icon.chevron", "icon.spinner", "icon.error", "icon.info", "icon.ad.info", "icon.ad.skip"}
	for _, n := range strings.Split("football cricket basketball tennis hockey goal-net card-yellow card-red trophy star flag clock chapter ad info warning live replay highlight", " ") {
		want = append(want, "marker."+n)
	}
	for _, k := range want {
		if _, ok := m.Icons[k]; !ok {
			t.Errorf("missing %s", k)
		}
	}
	if len(icons) != len(m.Icons) {
		t.Errorf("%d icons loaded of %d", len(icons), len(m.Icons))
	}
}

func TestNames(t *testing.T) {
	cases := map[string][4]string{
		"icon.play":             {"op-icon-play", "op_ic_icon_play", "op-icon-play", "op-icon-play.png"},
		"icon.audioDescription": {"op-icon-audio-description", "op_ic_icon_audio_description", "op-icon-audio-description", "op-icon-audio-description.png"},
		"marker.goal-net":       {"op-marker-goal-net", "op_ic_marker_goal_net", "op-marker-goal-net", "op-marker-goal-net.png"},
	}
	for k, w := range cases {
		if got := [4]string{SpriteID(k), DrawableName(k), AppleAssetName(k), PNGName(k)}; got != w {
			t.Errorf("%s: %v", k, got)
		}
	}
}

func TestSprite(t *testing.T) {
	m, icons := loadDefault(t)
	data := Sprite(icons, Options{Manifest: m, Source: manifestPath})
	var doc struct {
		Symbols []struct {
			ID      string `xml:"id,attr"`
			ViewBox string `xml:"viewBox,attr"`
			Paths   []struct {
				Fill string `xml:"fill,attr"`
				D    string `xml:"d,attr"`
			} `xml:"path"`
		} `xml:"symbol"`
	}
	if err := xml.Unmarshal(data, &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Symbols) != len(icons) {
		t.Fatalf("%d symbols for %d icons", len(doc.Symbols), len(icons))
	}
	seen := map[string]bool{}
	for i, s := range doc.Symbols {
		if s.ID != SpriteID(icons[i].Key) || seen[s.ID] || s.ViewBox != "0 -960 960 960" || len(s.Paths) == 0 {
			t.Errorf("symbol %+v", s)
		}
		seen[s.ID] = true
		for _, p := range s.Paths {
			if _, err := svgpath.Parse(p.D); err != nil {
				t.Errorf("%s: %v", s.ID, err)
			}
			if !icons[i].Entry.Multicolor && p.Fill != "currentColor" {
				t.Errorf("%s: mono fill %q", s.ID, p.Fill)
			}
		}
	}
	if !strings.Contains(string(data), `<path fill="#E53935"`) {
		t.Error("card-red keeps its colour")
	}
}

func TestVectorDrawables(t *testing.T) {
	m, icons := loadDefault(t)
	for _, ic := range icons {
		data := VectorDrawable(ic, Options{Manifest: m, Source: manifestPath})
		var v struct {
			XMLName  xml.Name
			Width    string `xml:"http://schemas.android.com/apk/res/android width,attr"`
			Viewport string `xml:"http://schemas.android.com/apk/res/android viewportWidth,attr"`
			Mirrored string `xml:"http://schemas.android.com/apk/res/android autoMirrored,attr"`
			Group    struct {
				TranslateY string `xml:"http://schemas.android.com/apk/res/android translateY,attr"`
				Paths      []struct {
					Fill string `xml:"http://schemas.android.com/apk/res/android fillColor,attr"`
					Data string `xml:"http://schemas.android.com/apk/res/android pathData,attr"`
				} `xml:"path"`
			} `xml:"group"`
		}
		if err := xml.Unmarshal(data, &v); err != nil {
			t.Fatalf("%s: %v", ic.Key, err)
		}
		if v.XMLName.Local != "vector" || v.Width != "24dp" || v.Viewport != "960" || v.Group.TranslateY != "960" || len(v.Group.Paths) == 0 {
			t.Fatalf("%s: %+v", ic.Key, v)
		}
		if (v.Mirrored == "true") != ic.Entry.RTLMirror {
			t.Errorf("%s: autoMirrored %q", ic.Key, v.Mirrored)
		}
		for _, p := range v.Group.Paths {
			if _, err := svgpath.Parse(p.Data); err != nil {
				t.Errorf("%s: pathData: %v", ic.Key, err)
			}
			if !ic.Entry.Multicolor && p.Fill != "#FFFFFFFF" {
				t.Errorf("%s: fill %s", ic.Key, p.Fill)
			}
		}
	}
}

func TestBuildAllTargets(t *testing.T) {
	m, icons := loadDefault(t)
	out := t.TempDir()
	written, err := Build(icons, Options{OutDir: out, Targets: Targets, Manifest: m, Source: manifestPath})
	if err != nil {
		t.Fatal(err)
	}
	if want := 1 + len(icons) + (1 + 2*len(icons)) + 2*len(icons) + 1; len(written) != want {
		t.Errorf("%d files written, want %d", len(written), want)
	}
	// Apple: template vs original rendering, vector preservation, RTL mirroring.
	for _, key := range []string{"icon.play", "marker.card-red", "icon.back"} {
		var c struct {
			Images []struct {
				Filename  string `json:"filename"`
				Direction string `json:"language-direction"`
			} `json:"images"`
			Properties map[string]any `json:"properties"`
		}
		data, err := os.ReadFile(filepath.Join(out, "apple/OpenPlayerIcons.xcassets", AppleAssetName(key)+".imageset", "Contents.json"))
		if err != nil || json.Unmarshal(data, &c) != nil {
			t.Fatalf("%s Contents.json: %v", key, err)
		}
		intent := map[string]string{"icon.play": "template", "marker.card-red": "original", "icon.back": "template"}[key]
		if c.Properties["template-rendering-intent"] != intent || c.Properties["preserves-vector-representation"] != true || c.Images[0].Filename != AppleAssetName(key)+".pdf" {
			t.Errorf("%s: %+v", key, c)
		}
		if (c.Images[0].Direction == "left-to-right") != (key == "icon.back") {
			t.Errorf("%s: language-direction %q", key, c.Images[0].Direction)
		}
		pdf, _ := os.ReadFile(filepath.Join(out, "apple/OpenPlayerIcons.xcassets", AppleAssetName(key)+".imageset", AppleAssetName(key)+".pdf"))
		if !bytes.HasPrefix(pdf, []byte("%PDF-1.4")) || !bytes.Contains(pdf, []byte("/MediaBox [0 0 24 24]")) {
			t.Errorf("%s: PDF", key)
		}
	}
	// Roku: sizes and colours.
	for dir, size := range map[string]int{"fhd": 40, "hd": 27} {
		img := decodePNG(t, filepath.Join(out, "roku", dir, PNGName("icon.play")))
		if img.Bounds().Dx() != size {
			t.Errorf("%s size %d", dir, img.Bounds().Dx())
		}
	}
	red := decodePNG(t, filepath.Join(out, "roku/fhd", PNGName("marker.card-red")))
	if c := red.At(20, 20); !isColor(c, 0xE5, 0x39, 0x35) {
		t.Errorf("card-red centre %v", c)
	}
	// C++: compiles and finds icons.
	if _, err := exec.LookPath("g++"); err == nil {
		tu := filepath.Join(out, "check.cpp")
		os.WriteFile(tu, []byte(`#include "op_icons.hpp"
namespace i = openplayer::icons;
static_assert(i::find("icon.play") != nullptr);
static_assert(i::find("marker.card-red")->multicolor);
static_assert(i::find("icon.back")->rtl_mirror);
static_assert(i::find("icon.nope") == nullptr);
static_assert(i::find("icon.play")->svg.substr(0, 4) == "<svg");
int main() { return 0; }
`), 0o644)
		cmd := exec.Command("g++", "-std=c++20", "-Wall", "-Wextra", "-pedantic", "-Werror", "-fsyntax-only", "-I", filepath.Join(out, "cpp"), tu)
		if msg, err := cmd.CombinedOutput(); err != nil {
			t.Errorf("g++: %v\n%s", err, msg)
		}
	}
	if p := os.Getenv("OP_ICONS_CONTACT_SHEET"); p != "" {
		writeContactSheet(t, out, icons, p)
	}
}

func TestLoadReportsProblems(t *testing.T) {
	dir := t.TempDir()
	good := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>`)
	bad := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script/></svg>`)
	stroke := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path stroke="#000" d="M0 0h24"/></svg>`)
	os.WriteFile(filepath.Join(dir, "a.svg"), good, 0o644)
	os.WriteFile(filepath.Join(dir, "b.svg"), bad, 0o644)
	os.WriteFile(filepath.Join(dir, "c.svg"), stroke, 0o644)
	os.WriteFile(filepath.Join(dir, "extra.svg"), good, 0o644)
	sum := func(b []byte) string { return sha(b) }
	m := &Manifest{Set: "t", Icons: map[string]Entry{
		"icon.a": {File: "a.svg", SHA256: sum(good)},
		"icon.b": {File: "b.svg", SHA256: sum(bad)},
		"icon.c": {File: "c.svg", SHA256: sum(stroke)},
		"icon.d": {File: "a.svg", SHA256: strings.Repeat("0", 64)},
		"icon.e": {File: "missing.svg", SHA256: sum(good)},
	}}
	icons, problems := Load(m, dir)
	text := ""
	for _, p := range problems {
		text += p.String() + "\n"
	}
	for _, want := range []string{"icon.b (b.svg): line 1: script", "icon.c (c.svg)", "stroke", "icon.d (a.svg): sha256", "icon.e (missing.svg)", "extra.svg): not listed"} {
		if !strings.Contains(text, want) {
			t.Errorf("missing problem %q in:\n%s", want, text)
		}
	}
	if len(icons) != 1 || icons[0].Key != "icon.a" {
		t.Errorf("loaded %v", icons)
	}
}

func decodePNG(t *testing.T, path string) image.Image {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	return img
}

func isColor(c interface{ RGBA() (r, g, b, a uint32) }, r, g, b uint8) bool {
	cr, cg, cb, ca := c.RGBA()
	return ca == 0xffff && uint8(cr>>8) == r && uint8(cg>>8) == g && uint8(cb>>8) == b
}

// writeContactSheet renders every FHD PNG on a grey grid for visual review:
// OP_ICONS_CONTACT_SHEET=/tmp/sheet.png go test ./internal/iconset -run TestBuildAllTargets
func writeContactSheet(t *testing.T, out string, icons []Icon, path string) {
	const cell, cols = 56, 8
	rows := (len(icons) + cols - 1) / cols
	sheet := image.NewNRGBA(image.Rect(0, 0, cols*cell, rows*cell))
	draw.Draw(sheet, sheet.Bounds(), &image.Uniform{C: image.NewUniform(image.Black).C}, image.Point{}, draw.Src)
	for i, ic := range icons {
		img := decodePNG(t, filepath.Join(out, "roku/fhd", PNGName(ic.Key)))
		x, y := (i%cols)*cell+8, (i/cols)*cell+8
		draw.Draw(sheet, image.Rect(x, y, x+40, y+40), img, image.Point{}, draw.Over)
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	png.Encode(f, sheet)
}
