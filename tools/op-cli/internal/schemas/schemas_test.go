package schemas

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// repoSchemas is the repository's schemas/ folder, seen from this package.
const repoSchemas = "../../../../schemas"

func TestEmbeddedMatchesRepository(t *testing.T) {
	if _, err := os.Stat(filepath.Join(repoSchemas, "common.schema.json")); err != nil {
		t.Skip("repository schemas/ folder not available")
	}
	repo := map[string][]byte{}
	filepath.WalkDir(repoSchemas, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.HasSuffix(p, ".schema.json") && !strings.Contains(filepath.ToSlash(p), "/node_modules/") {
			rel, _ := filepath.Rel(repoSchemas, p)
			repo[filepath.ToSlash(rel)], _ = os.ReadFile(p)
		}
		return nil
	})
	emb := map[string][]byte{}
	fs.WalkDir(embedded, "data", func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.HasSuffix(p, ".schema.json") {
			emb[strings.TrimPrefix(p, "data/")], _ = embedded.ReadFile(p)
		}
		return nil
	})
	var problems []string
	for rel, data := range repo {
		if e, ok := emb[rel]; !ok {
			problems = append(problems, "missing: "+rel)
		} else if !bytes.Equal(e, data) {
			problems = append(problems, "differs: "+rel)
		}
	}
	for rel := range emb {
		if _, ok := repo[rel]; !ok {
			problems = append(problems, "stale: "+rel)
		}
	}
	if len(problems) > 0 {
		t.Fatalf("embedded schemas are out of date; run `go generate ./internal/schemas` (task generate):\n  %s", strings.Join(problems, "\n  "))
	}
}

func TestEveryEmbeddedSchemaCompiles(t *testing.T) {
	set, err := Embedded()
	if err != nil {
		t.Fatal(err)
	}
	if !set.Has(ConfigID) || !set.Has(CommonID) {
		t.Fatal("config and common schemas must be embedded")
	}
	c, err := set.Compiler()
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range set.IDs() {
		if _, err := c.Compile(id); err != nil {
			t.Errorf("%s (%s): %v", id, set.File(id), err)
		}
	}
}

func TestAnnotationVocabulary(t *testing.T) {
	compile := func(schema string) error {
		s := NewSet()
		if _, err := s.Add("test", []byte(schema), false); err != nil {
			return err
		}
		_, err := s.Compile("https://openplayer.dev/schemas/test/v1.json")
		return err
	}
	ok := `{"$schema":"https://json-schema.org/draft/2020-12/schema","$id":"https://openplayer.dev/schemas/test/v1.json",
	  "type":"object","x-apply":"hot","x-codegen":"json","x-keyed":true,"x-unit":"ms","x-platforms":["web"],"x-spec":"S4.6"}`
	if err := compile(ok); err != nil {
		t.Fatalf("valid annotations rejected: %v", err)
	}
	for _, bad := range []string{`"x-apply":"sometimes"`, `"x-codegen":"typed"`, `"x-unit":"furlong"`, `"x-keyed":"yes"`} {
		s := `{"$schema":"https://json-schema.org/draft/2020-12/schema","$id":"https://openplayer.dev/schemas/test/v1.json",` + bad + `}`
		if err := compile(s); err == nil {
			t.Errorf("invalid annotation accepted: %s", bad)
		}
	}
	if len(Annotations) != 11 {
		t.Errorf("README rule 10 lists 11 annotation keywords, got %d", len(Annotations))
	}
}
