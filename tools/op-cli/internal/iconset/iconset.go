// Package iconset builds platform assets from an icon set (spec §S14.3): an SVG sprite
// (web), VectorDrawables (Android), PDF template images in an asset catalog (Apple), PNGs at
// HD and FHD sizes (Roku) and a C++ header of sanitised SVGs (lunasvg). Every icon is
// sanitised (svg.Lint) and parsed into the renderable subset (svg.ParseIcon) first.
package iconset

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode"

	"openplayer.dev/tools/op-cli/internal/configcheck"
	"openplayer.dev/tools/op-cli/internal/schemas"
	"openplayer.dev/tools/op-cli/internal/svg"
)

// Manifest is schemas/icons/icons.json (schema icon-manifest/v1).
type Manifest struct {
	Schema      string           `json:"$schema"`
	Set         string           `json:"set"`
	License     string           `json:"license"`
	Attribution string           `json:"attribution"`
	Icons       map[string]Entry `json:"icons"`
}

// Entry is one icon of the manifest.
type Entry struct {
	File        string          `json:"file"`
	Description string          `json:"description"`
	Multicolor  bool            `json:"multicolor"`
	RTLMirror   bool            `json:"rtlMirror"`
	SHA256      string          `json:"sha256"`
	Source      json.RawMessage `json:"source"`
}

// Icon is a loaded, sanitised and parsed icon.
type Icon struct {
	Key   string
	Entry Entry
	Data  []byte // file content
	Icon  *svg.Icon
}

// LoadManifest reads a manifest and validates it against the embedded icon-manifest schema.
func LoadManifest(path string) (*Manifest, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	doc, err := configcheck.Decode(data)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	set, err := schemas.Embedded()
	if err != nil {
		return nil, err
	}
	sch, err := set.Compile(schemas.IconManifestID)
	if err != nil {
		return nil, fmt.Errorf("compile %s: %w", schemas.IconManifestID, err)
	}
	if issues := configcheck.Validate(sch, doc); len(issues) > 0 {
		var b strings.Builder
		for _, is := range issues {
			fmt.Fprintf(&b, "\n  %s: %s", is.Pointer, is.Message)
		}
		return nil, fmt.Errorf("%s does not match %s:%s", path, schemas.IconManifestID, b.String())
	}
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// Problem is a per-icon failure (unsafe, unsupported, missing or changed file).
type Problem struct {
	Key, File, Msg string
}

func (p Problem) String() string { return fmt.Sprintf("%s (%s): %s", p.Key, p.File, p.Msg) }

// Load reads, verifies, sanitises and parses every icon of the manifest from srcDir.
// SVG files in srcDir that the manifest does not list are reported as problems too.
func Load(m *Manifest, srcDir string) ([]Icon, []Problem) {
	keys := make([]string, 0, len(m.Icons))
	for k := range m.Icons {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var icons []Icon
	var problems []Problem
	listed := map[string]bool{}
	for _, k := range keys {
		e := m.Icons[k]
		listed[e.File] = true
		data, err := os.ReadFile(filepath.Join(srcDir, e.File))
		if err != nil {
			problems = append(problems, Problem{k, e.File, err.Error()})
			continue
		}
		sum := sha256.Sum256(data)
		if got := hex.EncodeToString(sum[:]); got != e.SHA256 {
			problems = append(problems, Problem{k, e.File, fmt.Sprintf("sha256 %s does not match the manifest (%s); re-run the import or update the manifest", got, e.SHA256)})
			continue
		}
		if fs := svg.Lint(data); len(fs) > 0 {
			for _, f := range fs {
				problems = append(problems, Problem{k, e.File, f.String()})
			}
			continue
		}
		parsed, err := svg.ParseIcon(data)
		if err != nil {
			problems = append(problems, Problem{k, e.File, err.Error()})
			continue
		}
		icons = append(icons, Icon{Key: k, Entry: e, Data: data, Icon: parsed})
	}
	files, _ := filepath.Glob(filepath.Join(srcDir, "*.svg"))
	for _, f := range files {
		if !listed[filepath.Base(f)] {
			problems = append(problems, Problem{"-", filepath.Base(f), "not listed in the manifest"})
		}
	}
	return icons, problems
}

// Words splits an icon key into lower-case words at ".", "-" and lower→upper case
// boundaries: icon.audioDescription → [icon audio description].
func Words(key string) []string {
	var words []string
	var cur []rune
	flush := func() {
		if len(cur) > 0 {
			words = append(words, strings.ToLower(string(cur)))
			cur = cur[:0]
		}
	}
	runes := []rune(key)
	for i, r := range runes {
		switch {
		case r == '.' || r == '-' || r == '_':
			flush()
		case unicode.IsUpper(r) && i > 0 && (unicode.IsLower(runes[i-1]) || unicode.IsDigit(runes[i-1])):
			flush()
			cur = append(cur, r)
		default:
			cur = append(cur, r)
		}
	}
	flush()
	return words
}

// Kebab returns the kebab-case name of a key: icon.volume.high → icon-volume-high.
func Kebab(key string) string { return strings.Join(Words(key), "-") }

// Snake returns the snake_case name of a key: icon.volume.high → icon_volume_high.
func Snake(key string) string { return strings.Join(Words(key), "_") }

// Names of the outputs of one icon (README "Output names").
func SpriteID(key string) string       { return "op-" + Kebab(key) }
func DrawableName(key string) string   { return "op_ic_" + Snake(key) }
func AppleAssetName(key string) string { return "op-" + Kebab(key) }
func PNGName(key string) string        { return "op-" + Kebab(key) + ".png" }
