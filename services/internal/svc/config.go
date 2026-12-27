// Package svc is the plumbing shared by the OpenPlayer reference services (plan.md Part IV,
// backend track): configuration from YAML and the environment, structured logs, HTTP servers
// with health and readiness endpoints and graceful shutdown, CORS, client addresses and their
// truncation (§S17.5).
package svc

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"
)

// LoadYAML decodes the YAML file at path into dst; unknown keys are errors (they are typos).
// An empty path leaves dst unchanged.
func LoadYAML(path string, dst any) error {
	if path == "" {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(dst); err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

// EnvVar is an environment variable that overrides one setting.
type EnvVar struct {
	Name  string
	Apply func(value string) error
}

// ApplyEnv applies every variable that getenv returns non-empty.
func ApplyEnv(getenv func(string) string, vars []EnvVar) error {
	for _, v := range vars {
		if s := getenv(v.Name); s != "" {
			if err := v.Apply(s); err != nil {
				return fmt.Errorf("%s: %w", v.Name, err)
			}
		}
	}
	return nil
}

// String overrides a string.
func String(name string, dst *string) EnvVar {
	return EnvVar{name, func(s string) error { *dst = s; return nil }}
}

// Int overrides an integer.
func Int(name string, dst *int) EnvVar {
	return EnvVar{name, func(s string) error {
		n, err := strconv.Atoi(s)
		if err == nil {
			*dst = n
		}
		return err
	}}
}

// Int64 overrides a 64-bit integer.
func Int64(name string, dst *int64) EnvVar {
	return EnvVar{name, func(s string) error {
		n, err := strconv.ParseInt(s, 10, 64)
		if err == nil {
			*dst = n
		}
		return err
	}}
}

// Duration overrides a duration ("15s", "2m").
func Duration(name string, dst *time.Duration) EnvVar {
	return EnvVar{name, func(s string) error {
		d, err := time.ParseDuration(s)
		if err == nil {
			*dst = d
		}
		return err
	}}
}

// Bool overrides a boolean.
func Bool(name string, dst *bool) EnvVar {
	return EnvVar{name, func(s string) error {
		b, err := strconv.ParseBool(s)
		if err == nil {
			*dst = b
		}
		return err
	}}
}

// List overrides a list given as comma-separated values.
func List(name string, dst *[]string) EnvVar {
	return EnvVar{name, func(s string) error {
		var out []string
		for _, p := range strings.Split(s, ",") {
			if p = strings.TrimSpace(p); p != "" {
				out = append(out, p)
			}
		}
		*dst = out
		return nil
	}}
}
