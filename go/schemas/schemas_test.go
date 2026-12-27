package schemas

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// repoSchemas is the repository's schemas/ folder, seen from this package.
const repoSchemas = "../../schemas"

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
		t.Fatalf("embedded schemas are out of date; run `go generate ./schemas` in go/ (task generate):\n  %s", strings.Join(problems, "\n  "))
	}
}

func TestEveryEmbeddedSchemaCompiles(t *testing.T) {
	set, err := Embedded()
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{ConfigID, CommonID, KeysetID, CommandEnvelopeID, OverlayCommandID, AnalyticsBatchID, AnalyticsEventID, LogBatchID, LogRecordID, CrashReportID, DiagnosticsBundleID}
	for _, id := range ids {
		if !set.Has(id) {
			t.Errorf("%s is not embedded", id)
		}
	}
	if _, err := set.CompileAll(set.IDs()...); err != nil {
		t.Fatal(err)
	}
	if p := set.Enum(CommonID, "PlatformId"); len(p) < 20 || p[0] != "web" {
		t.Fatalf("PlatformId enum %v", p)
	}
	if _, ok := set.Document(ConfigID); !ok || set.Enum(ConfigID, "Nope") != nil {
		t.Fatal("Document/Enum")
	}
}

func TestValidateIssues(t *testing.T) {
	set, err := Embedded()
	if err != nil {
		t.Fatal(err)
	}
	sch, err := set.Compile(KeysetID)
	if err != nil {
		t.Fatal(err)
	}
	var doc any
	json.Unmarshal([]byte(`{"keys":[{"kty":"OKP"}],"extra":1}`), &doc)
	issues := Validate(sch, doc)
	if len(issues) == 0 {
		t.Fatal("invalid keyset accepted")
	}
	if err := Check(sch, doc); err == nil || !strings.Contains(err.Error(), "more") {
		t.Fatalf("Check: %v", err)
	}
	json.Unmarshal([]byte(`{"keys":[{"kty":"OKP","crv":"Ed25519","x":"cyPHaPxvvSCqVwqi4DUQmFJnfbO0CUPcayOJ2E3QAiI","kid":"cfg-1","alg":"EdDSA","use":"sig","nbf":1,"exp":2,"op":{"purposes":["config"],"tenants":["t"]}}]}`), &doc)
	if issues := Validate(sch, doc); len(issues) != 0 {
		t.Fatalf("valid keyset rejected: %v", issues)
	}
}
