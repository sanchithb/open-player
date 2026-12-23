// Package schemas embeds the OpenPlayer JSON Schemas (repository folder schemas/) and
// compiles them with santhosh-tekuri/jsonschema (JSON Schema 2020-12), registering the
// x-* annotation keywords of schemas/README.md rule 10 as a vocabulary.
//
// data/ is a byte-exact copy of ../../../../schemas/**/*.schema.json. Refresh it with
// `go generate ./internal/schemas` (task generate); TestEmbeddedMatchesRepository fails
// while the copy is stale.
package schemas

//go:generate go run ./cmd/syncschemas -src ../../../../schemas -dst data

import (
	"bytes"
	"embed"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

//go:embed data
var embedded embed.FS

// Well-known schema IDs.
const (
	IDPrefix       = "https://openplayer.dev/schemas/"
	ConfigID       = IDPrefix + "config/v1.json"
	CommonID       = IDPrefix + "common/v1.json"
	IconManifestID = IDPrefix + "icon-manifest/v1.json"
	// VocabularyURL identifies the vocabulary of x-* annotation keywords.
	VocabularyURL = IDPrefix + "vocab/annotations/v1.json"
)

// Annotations lists the annotation keywords of schemas/README.md rule 10. They never
// change validation; their values are checked when a schema is compiled.
var Annotations = []string{
	"x-apply", "x-keyed", "x-macros", "x-unit", "x-spec", "x-since", "x-deprecated",
	"x-enum-descriptions", "x-platforms", "x-locked-by", "x-codegen",
}

// vocabularySchema validates the values of the annotation keywords (README rule 10).
const vocabularySchema = `{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "` + VocabularyURL + `",
  "properties": {
    "x-apply": { "enum": ["hot", "next-load", "restart"] },
    "x-keyed": { "type": "boolean" },
    "x-macros": { "type": "boolean" },
    "x-unit": { "enum": ["ms", "s", "min", "h", "days", "kbps", "bytes", "KB", "MB", "px", "fraction", "percent", "Hz", "dB", "LUFS", "deg"] },
    "x-spec": { "anyOf": [{ "type": "string" }, { "type": "array", "items": { "type": "string" }, "minItems": 1 }] },
    "x-since": { "type": "string" },
    "x-deprecated": { "type": "string" },
    "x-enum-descriptions": { "type": "object", "additionalProperties": { "type": "string" } },
    "x-platforms": { "type": "array", "items": { "type": "string" } },
    "x-locked-by": { "type": "array", "items": { "type": "string" } },
    "x-codegen": { "enum": ["json"] }
  }
}`

var (
	vocabOnce sync.Once
	vocab     *jsonschema.Vocabulary
	vocabErr  error
)

// Vocabulary returns the annotation vocabulary (compiled once).
func Vocabulary() (*jsonschema.Vocabulary, error) {
	vocabOnce.Do(func() {
		doc, err := jsonschema.UnmarshalJSON(strings.NewReader(vocabularySchema))
		if err != nil {
			vocabErr = err
			return
		}
		c := jsonschema.NewCompiler()
		if err := c.AddResource(VocabularyURL, doc); err != nil {
			vocabErr = err
			return
		}
		sch, err := c.Compile(VocabularyURL)
		if err != nil {
			vocabErr = err
			return
		}
		vocab = &jsonschema.Vocabulary{
			URL:    VocabularyURL,
			Schema: sch,
			// Annotations only: nothing to validate in instances.
			Compile: func(*jsonschema.CompilerContext, map[string]any) (jsonschema.SchemaExt, error) { return nil, nil },
		}
	})
	return vocab, vocabErr
}

// Set is a collection of schema documents keyed by $id.
type Set struct {
	docs  map[string]any
	files map[string]string
}

// NewSet returns an empty set.
func NewSet() *Set { return &Set{docs: map[string]any{}, files: map[string]string{}} }

// Embedded returns the schemas compiled into op-cli.
func Embedded() (*Set, error) {
	s := NewSet()
	err := fs.WalkDir(embedded, "data", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".schema.json") {
			return err
		}
		data, err := embedded.ReadFile(p)
		if err != nil {
			return err
		}
		_, err = s.Add(strings.TrimPrefix(p, "data/"), data, false)
		return err
	})
	return s, err
}

// Dir loads every *.schema.json below dir (for example the repository's schemas/).
func Dir(dir string) (*Set, error) {
	s := NewSet()
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && (d.Name() == "node_modules" || (strings.HasPrefix(d.Name(), ".") && p != dir)) {
			return filepath.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(p, ".schema.json") {
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		_, err = s.Add(p, data, false)
		return err
	})
	if err == nil && len(s.docs) == 0 {
		err = fmt.Errorf("no *.schema.json files under %s", dir)
	}
	return s, err
}

// Add parses a schema document and registers it under its $id. With replace, a document
// with the same $id is replaced (used by --schema to test a modified schema).
func (s *Set) Add(name string, data []byte, replace bool) (string, error) {
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
	if err != nil {
		return "", fmt.Errorf("%s: %w", name, err)
	}
	obj, ok := doc.(map[string]any)
	if !ok {
		return "", fmt.Errorf("%s: a schema document must be a JSON object", name)
	}
	id, _ := obj["$id"].(string)
	if id == "" {
		return "", fmt.Errorf("%s: missing $id", name)
	}
	if prev, dup := s.files[id]; dup && !replace {
		return "", fmt.Errorf("%s: duplicate $id %s (also in %s)", name, id, prev)
	}
	s.docs[id] = doc
	s.files[id] = name
	return id, nil
}

// IDs returns the $id of every document, sorted.
func (s *Set) IDs() []string {
	ids := make([]string, 0, len(s.docs))
	for id := range s.docs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// File returns the file a schema was loaded from.
func (s *Set) File(id string) string { return s.files[id] }

// Has reports whether the set contains id.
func (s *Set) Has(id string) bool { _, ok := s.docs[id]; return ok }

// Compiler returns a compiler with every document of the set, the annotation vocabulary
// and format assertions enabled (parity with the ajv validator of tools/schema-tools).
func (s *Set) Compiler() (*jsonschema.Compiler, error) {
	v, err := Vocabulary()
	if err != nil {
		return nil, err
	}
	c := jsonschema.NewCompiler()
	c.DefaultDraft(jsonschema.Draft2020)
	c.RegisterVocabulary(v)
	c.AssertVocabs()
	c.AssertFormat()
	for _, id := range s.IDs() {
		if err := c.AddResource(id, s.docs[id]); err != nil {
			return nil, fmt.Errorf("%s: %w", s.files[id], err)
		}
	}
	return c, nil
}

// Compile compiles the schema with the given $id.
func (s *Set) Compile(id string) (*jsonschema.Schema, error) {
	if !s.Has(id) {
		return nil, fmt.Errorf("unknown schema %s", id)
	}
	c, err := s.Compiler()
	if err != nil {
		return nil, err
	}
	return c.Compile(id)
}
