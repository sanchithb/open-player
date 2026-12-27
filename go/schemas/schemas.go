// Package schemas embeds the OpenPlayer JSON Schemas (repository folder schemas/) and compiles
// them with santhosh-tekuri/jsonschema (JSON Schema 2020-12, format assertions on), registering
// the x-* annotation keywords of schemas/README.md rule 10 as a vocabulary.
//
// data/ is a byte-exact copy of ../../schemas/**/*.schema.json. Refresh it with
// `go generate ./schemas` (task generate); TestEmbeddedMatchesRepository fails while the copy
// is stale. The API matches tools/op-cli/internal/schemas, whose own copy it is meant to
// replace once op-cli imports this package.
package schemas

//go:generate go run ./internal/syncschemas -src ../../schemas -dst data

import (
	"bytes"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"golang.org/x/text/language"
	"golang.org/x/text/message"
)

//go:embed data
var embedded embed.FS

// Well-known schema IDs.
const (
	IDPrefix            = "https://openplayer.dev/schemas/"
	ConfigID            = IDPrefix + "config/v1.json"
	CommonID            = IDPrefix + "common/v1.json"
	KeysetID            = IDPrefix + "keyset/v1.json"
	CommandEnvelopeID   = IDPrefix + "command-envelope/v1.json"
	OverlayCommandID    = IDPrefix + "overlay-command/v1.json"
	AnalyticsBatchID    = IDPrefix + "analytics-batch/v1.json"
	AnalyticsEventID    = IDPrefix + "analytics-event/v1.json"
	LogBatchID          = IDPrefix + "log-batch/v1.json"
	LogRecordID         = IDPrefix + "log-record/v1.json"
	CrashReportID       = IDPrefix + "crash-report/v1.json"
	DiagnosticsBundleID = IDPrefix + "diagnostics-bundle/v1.json"
	// VocabularyURL identifies the vocabulary of x-* annotation keywords.
	VocabularyURL = IDPrefix + "vocab/annotations/v1.json"
)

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

// Embedded returns the schemas compiled into the binary.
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
// with the same $id is replaced.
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

// Document returns the parsed schema document with the given $id.
func (s *Set) Document(id string) (any, bool) {
	d, ok := s.docs[id]
	return d, ok
}

// Enum returns the enum of $defs/<name> in the schema with the given $id (for example the
// PlatformId values of the common schema), or nil.
func (s *Set) Enum(id, def string) []string {
	doc, _ := s.docs[id].(map[string]any)
	defs, _ := doc["$defs"].(map[string]any)
	d, _ := defs[def].(map[string]any)
	list, _ := d["enum"].([]any)
	var out []string
	for _, v := range list {
		if str, ok := v.(string); ok {
			out = append(out, str)
		}
	}
	return out
}

// File returns the file a schema was loaded from.
func (s *Set) File(id string) string { return s.files[id] }

// Has reports whether the set contains id.
func (s *Set) Has(id string) bool { _, ok := s.docs[id]; return ok }

// Compiler returns a compiler with every document of the set, the annotation vocabulary
// and format assertions enabled (parity with the Ajv validator of tools/schema-tools).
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

// CompileAll compiles several schemas with one compiler (shared references compile once).
func (s *Set) CompileAll(ids ...string) (map[string]*jsonschema.Schema, error) {
	c, err := s.Compiler()
	if err != nil {
		return nil, err
	}
	out := make(map[string]*jsonschema.Schema, len(ids))
	for _, id := range ids {
		if !s.Has(id) {
			return nil, fmt.Errorf("unknown schema %s", id)
		}
		if out[id], err = c.Compile(id); err != nil {
			return nil, fmt.Errorf("compile %s: %w", id, err)
		}
	}
	return out, nil
}

// Issue is one schema violation.
type Issue struct {
	Pointer string `json:"pointer"` // JSON Pointer into the document; "" is the root
	Message string `json:"message"`
	Keyword string `json:"keyword"` // schema keyword location, e.g. "/properties/ui/…/type"
}

var printer = message.NewPrinter(language.English)

// Validate checks doc (decoded JSON: map[string]any, []any, string, json.Number, float64,
// bool, nil) against sch and returns every violation, sorted by pointer.
func Validate(sch *jsonschema.Schema, doc any) []Issue {
	err := sch.Validate(doc)
	if err == nil {
		return nil
	}
	var ve *jsonschema.ValidationError
	if !errors.As(err, &ve) {
		return []Issue{{Message: err.Error()}}
	}
	var issues []Issue
	collect(ve, &issues)
	seen := map[string]bool{}
	out := issues[:0]
	for _, is := range issues {
		k := is.Pointer + "\x00" + is.Message
		if !seen[k] {
			seen[k] = true
			out = append(out, is)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Pointer < out[j].Pointer })
	return out
}

func collect(e *jsonschema.ValidationError, out *[]Issue) {
	if len(e.Causes) == 0 {
		ptr := ""
		for _, t := range e.InstanceLocation {
			ptr += "/" + strings.ReplaceAll(strings.ReplaceAll(t, "~", "~0"), "/", "~1")
		}
		*out = append(*out, Issue{
			Pointer: ptr,
			Message: e.ErrorKind.LocalizedString(printer),
			Keyword: "/" + strings.Join(e.ErrorKind.KeywordPath(), "/"),
		})
		return
	}
	for _, c := range e.Causes {
		collect(c, out)
	}
}

// IssuesError wraps schema violations as an error.
type IssuesError struct{ Issues []Issue }

func (e *IssuesError) Error() string {
	if len(e.Issues) == 0 {
		return "schema validation failed"
	}
	first := e.Issues[0]
	p := first.Pointer
	if p == "" {
		p = "(root)"
	}
	if len(e.Issues) == 1 {
		return fmt.Sprintf("%s: %s", p, first.Message)
	}
	return fmt.Sprintf("%s: %s (and %d more)", p, first.Message, len(e.Issues)-1)
}

// Check validates doc and returns an *IssuesError when it fails.
func Check(sch *jsonschema.Schema, doc any) error {
	if issues := Validate(sch, doc); len(issues) > 0 {
		return &IssuesError{Issues: issues}
	}
	return nil
}
