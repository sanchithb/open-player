// Command syncschemas copies the repository's JSON Schemas into the embed folder of package
// openplayer.dev/go/schemas (a copy of tools/op-cli/internal/schemas/cmd/syncschemas).
//
//	go run ./internal/syncschemas -src ../../schemas -dst data   (run by go generate)
//
// Every *.schema.json below -src is copied byte for byte to the same relative path below
// -dst; *.schema.json files in -dst that no longer exist in -src are removed. Nothing else
// in -dst is touched.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func main() {
	src := flag.String("src", "", "repository schemas/ folder")
	dst := flag.String("dst", "", "embed folder (must be named data)")
	flag.Parse()
	if err := run(*src, *dst); err != nil {
		fmt.Fprintln(os.Stderr, "syncschemas:", err)
		os.Exit(1)
	}
}

func run(src, dst string) error {
	if src == "" || dst == "" {
		return fmt.Errorf("-src and -dst are required")
	}
	if filepath.Base(filepath.Clean(dst)) != "data" {
		return fmt.Errorf("-dst must be the embed folder named data, got %s", dst)
	}
	want := map[string][]byte{}
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && p != src && (d.Name() == "node_modules" || strings.HasPrefix(d.Name(), ".")) {
			return filepath.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), ".schema.json") {
			return nil
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		want[filepath.ToSlash(rel)] = data
		return nil
	})
	if err != nil {
		return err
	}
	if len(want) == 0 {
		return fmt.Errorf("no *.schema.json files under %s", src)
	}
	removed, written := 0, 0
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	err = filepath.WalkDir(dst, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".schema.json") {
			return err
		}
		rel, err := filepath.Rel(dst, p)
		if err != nil {
			return err
		}
		if _, ok := want[filepath.ToSlash(rel)]; !ok {
			removed++
			return os.Remove(p)
		}
		return nil
	})
	if err != nil {
		return err
	}
	for rel, data := range want {
		target := filepath.Join(dst, filepath.FromSlash(rel))
		if old, err := os.ReadFile(target); err == nil && bytes.Equal(old, data) {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(target, data, 0o644); err != nil {
			return err
		}
		written++
	}
	pruneEmptyDirs(dst)
	fmt.Printf("syncschemas: %d schemas (%d written, %d removed)\n", len(want), written, removed)
	return nil
}

// pruneEmptyDirs removes empty subfolders left behind by removed schemas.
func pruneEmptyDirs(root string) {
	var dirs []string
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() && p != root {
			dirs = append(dirs, p)
		}
		return nil
	})
	for i := len(dirs) - 1; i >= 0; i-- {
		if entries, err := os.ReadDir(dirs[i]); err == nil && len(entries) == 0 {
			_ = os.Remove(dirs[i])
		}
	}
}
