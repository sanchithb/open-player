package commands

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"strings"
	"time"

	"openplayer.dev/go/command"
	"openplayer.dev/go/configsig"
	"openplayer.dev/go/keyset"
	"openplayer.dev/go/strictjson"

	"openplayer.dev/tools/op-cli/internal/cli"
	"openplayer.dev/tools/op-cli/internal/configcheck"
	"openplayer.dev/tools/op-cli/internal/schemas"
	"openplayer.dev/tools/op-cli/internal/signing"
)

// listFlag is a repeatable flag; values may also be comma-separated.
type listFlag []string

func (l *listFlag) String() string { return strings.Join(*l, ",") }
func (l *listFlag) Set(v string) error {
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			*l = append(*l, s)
		}
	}
	return nil
}

// trustFlags are the flags of the verifying commands.
type trustFlags struct {
	trusted, revoked   listFlag
	keyset, keysetJSON *string
}

func addTrustFlags(fs *flag.FlagSet) *trustFlags {
	t := &trustFlags{}
	fs.Var(&t.trusted, "trusted", "public JWK file of a trusted root key (security.trustedKeys); repeatable")
	fs.Var(&t.revoked, "revoked", "revoked kid (security.revokedKids); repeatable or comma-separated")
	t.keyset = fs.String("keyset", "", "keyset.jws with the operational keys, verified with the --trusted keys")
	t.keysetJSON = fs.String("keyset-json", "", "an unsigned keyset document trusted as is (testing only)")
	return t
}

func (t *trustFlags) load(validate func([]byte) error) (*keyset.Trust, error) {
	return signing.LoadTrust(signing.TrustOptions{Trusted: t.trusted, Keyset: *t.keyset, KeysetJSON: *t.keysetJSON, Revoked: t.revoked, ValidateSet: validate})
}

func (t *trustFlags) hasKeyset() bool { return *t.keyset != "" || *t.keysetJSON != "" }

// schemaValidator compiles an embedded schema and returns a check over decoded JSON.
func schemaValidator(id string) (func(doc any) error, error) {
	set, err := schemas.Embedded()
	if err != nil {
		return nil, err
	}
	sch, err := set.Compile(id)
	if err != nil {
		return nil, err
	}
	return func(doc any) error {
		if issues := configcheck.Validate(sch, doc); len(issues) > 0 {
			var b strings.Builder
			for i, is := range issues {
				if i == 5 {
					fmt.Fprintf(&b, "; and %d more", len(issues)-5)
					break
				}
				if i > 0 {
					b.WriteString("; ")
				}
				p := is.Pointer
				if p == "" {
					p = "(root)"
				}
				fmt.Fprintf(&b, "%s: %s", p, is.Message)
			}
			return errors.New(b.String())
		}
		return nil
	}, nil
}

func keysetSchemaCheck() (func([]byte) error, error) {
	v, err := schemaValidator(schemas.IDPrefix + "keyset/v1.json")
	if err != nil {
		return nil, err
	}
	return func(payload []byte) error {
		doc, err := configcheck.Decode(payload)
		if err != nil {
			return err
		}
		return v(doc)
	}, nil
}

func readInput(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, cli.Errorf(cli.ExitOperational, "read: %v", err)
	}
	return data, nil
}

func operational(err error) error {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	return cli.Errorf(cli.ExitInvalid, "%v", err)
}

// ---------------------------------------------------------------- keys keyset

func keysKeysetCommand() *cli.Command {
	return &cli.Command{
		Name:    "keyset",
		Summary: "Build and sign keyset.jws, the JWKS of operational keys (§S16.2)",
		Usage:   "--root <root.private.jwk.json> [--out <keyset.jws>] [--iat <time>] <keyset.json>",
		Help: `Signs the keyset of operational keys with an offline root key (§S16.2): a compact JWS
with an attached payload, protected header {"alg", "kid"} of the root key, and as payload the
canonical JSON (RFC 8785) of the keyset (schemas/security/keyset.schema.json).

<keyset.json> is a keyset document whose keys may name a JWK file instead of listing their
key members, and may give times as RFC 3339 date-times:

  { "keys": [
      { "jwk": "cfg-2027-01.public.jwk.json",
        "nbf": "2027-01-01T00:00:00Z", "exp": "2027-04-01T00:00:00Z",
        "op": { "purposes": ["config"], "tenants": ["example-in"] } },
      { "jwk": "cmd-2027-01.public.jwk.json", "nbf": 1798761600, "exp": 1806537600,
        "op": { "purposes": ["command"], "tenants": ["example-in"],
                "issuers": ["sms.example.com"], "types": ["overlay.*", "message.*", "ping"] } } ] }

File names are relative to <keyset.json>; only public halves are used (kty, crv, x, y, kid, alg;
use is "sig"). iat comes from --iat, else the document, else now ("now", Unix seconds or RFC
3339). The result must pass the keyset schema and the rules of §S16.2 (1–64 keys, unique kids,
exp after nbf, command keys with issuers and types). Privileged command types (player.*,
device.*, config.*, logs.upload, diagnostics.set, parental.update, analytics.set, emergency.alert
with tuneTo) are granted only by patterns that name their first segment (§S12.2 step 3).

--out writes the JWS without a trailing newline (it is served byte for byte); without --out it
goes to stdout. Exit codes: 0 signed, 1 invalid keyset, 2 usage, 3 unreadable file.`,
		Run: runKeysKeyset,
	}
}

func runKeysKeyset(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	root := fs.String("root", "", "private JWK file of the root key (required)")
	out := fs.String("out", "", "output file (default stdout)")
	iat := fs.String("iat", "", `issue time: "now", Unix seconds or RFC 3339 (default: the document's iat, else now)`)
	pos, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 || *root == "" {
		return ctx.UsageErrorf("--root and one keyset document are required")
	}
	now := time.Now()
	signer, rootKey, err := signing.ReadSigner(*root)
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	ks, warnings, err := signing.LoadKeysetSpec(pos[0], *iat, now)
	if err != nil {
		return operational(err)
	}
	for _, w := range warnings {
		fmt.Fprintf(ctx.Stderr, "warning: %s\n", w)
	}
	payload, err := ks.Payload()
	if err != nil {
		return cli.Errorf(cli.ExitInvalid, "%v", err)
	}
	check, err := keysetSchemaCheck()
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	if err := check(payload); err != nil {
		return cli.Errorf(cli.ExitInvalid, "the keyset fails %skeyset/v1.json: %v", schemas.IDPrefix, err)
	}
	jws, err := keyset.Sign(ks, signer)
	if err != nil {
		return cli.Errorf(cli.ExitInvalid, "%v", err)
	}
	if err := signing.WriteOutput(*out, []byte(jws), ctx.Stdout); err != nil {
		return cli.Errorf(cli.ExitOperational, "write: %v", err)
	}
	report := ctx.Stdout
	if *out == "" || *out == "-" {
		report = ctx.Stderr
	}
	fmt.Fprintf(report, "keyset of %d keys signed by root key %s (%s, thumbprint %s), iat %s\n", len(ks.Keys), rootKey.Kid, rootKey.Algorithm(), rootKey.Thumbprint(), time.Unix(*ks.Iat, 0).UTC().Format(time.RFC3339))
	for _, k := range ks.Keys {
		fmt.Fprintf(report, "  %s (%s): %s to %s, purposes %s, tenants %s", k.Kid, k.Algorithm(), time.Unix(k.Nbf, 0).UTC().Format(time.RFC3339), time.Unix(k.Exp, 0).UTC().Format(time.RFC3339), strings.Join(k.Op.Purposes, ","), strings.Join(k.Op.Tenants, ","))
		if len(k.Op.Issuers) > 0 {
			fmt.Fprintf(report, ", issuers %s, types %s", strings.Join(k.Op.Issuers, ","), strings.Join(k.Op.Types, ","))
		}
		fmt.Fprintln(report)
	}
	return nil
}

// ---------------------------------------------------------------- config sign / verify

func configSignCommand() *cli.Command {
	return &cli.Command{
		Name:    "sign",
		Summary: "Sign a configuration as a detached JWS (§S4.3)",
		Usage:   "--key <private.jwk.json> [--out <file.jws>] [--no-validate] [--schemas <dir>] [--max-bytes <n>] <config.json>",
		Help: `Signs the exact bytes of a configuration document (§S4.3): a compact JWS with a detached,
unencoded payload (RFC 7515 Appendix F, RFC 7797), protected header
{"alg", "kid", "b64": false, "crit": ["b64"]}, alg EdDSA (Ed25519) or ES256 (P-256, deterministic
RFC 6979 signatures). Serve the result in the X-OpenPlayer-Signature header or at <url>.jws.

The document is first checked as 'config validate' checks it (strict JSON, at most --max-bytes,
the config schema); --no-validate signs any bytes. The key must be an operational key with
purpose config for the app's tenant in the keyset (§S16.2), or a root key when the keyset is
unavailable.

--out writes the JWS without a trailing newline; without --out it goes to stdout. Exit codes:
0 signed, 1 invalid document, 2 usage, 3 unreadable file or key.`,
		Run: runConfigSign,
	}
}

func runConfigSign(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	keyFile := fs.String("key", "", "private JWK file of the signing key (required)")
	out := fs.String("out", "", "output file (default stdout)")
	noValidate := fs.Bool("no-validate", false, "sign without checking the document")
	schemasDir := fs.String("schemas", "", "load schemas from this folder instead of the embedded copy")
	maxBytes := fs.Int("max-bytes", configcheck.MaxConfigBytes, "maximum document size in bytes (0 = unlimited)")
	pos, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 || *keyFile == "" {
		return ctx.UsageErrorf("--key and one configuration file are required")
	}
	signer, key, err := signing.ReadSigner(*keyFile)
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	if !*noValidate {
		sch, id, err := loadSchema("", *schemasDir)
		if err != nil {
			return cli.Errorf(cli.ExitOperational, "%v", err)
		}
		r := validateFile(ctx, sch, id, pos[0], *maxBytes)
		if r.Error != "" && strings.HasPrefix(r.Error, "read: ") {
			return cli.Errorf(cli.ExitOperational, "%s: %s", pos[0], r.Error)
		}
		if !r.Valid {
			fmt.Fprintf(ctx.Stderr, "%s: not signed: ", pos[0])
			if r.Error != "" {
				fmt.Fprintln(ctx.Stderr, r.Error)
			} else {
				fmt.Fprintf(ctx.Stderr, "invalid (%d %s)\n", len(r.Issues), plural(len(r.Issues), "error", "errors"))
				for _, is := range r.Issues {
					p := is.Pointer
					if p == "" {
						p = "(root)"
					}
					fmt.Fprintf(ctx.Stderr, "  %s: %s\n", p, is.Message)
				}
			}
			return cli.Exit(cli.ExitInvalid)
		}
	}
	body, err := readInput(pos[0])
	if err != nil {
		return err
	}
	jws, err := configsig.Sign(body, signer)
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "sign: %v", err)
	}
	if err := signing.WriteOutput(*out, []byte(jws), ctx.Stdout); err != nil {
		return cli.Errorf(cli.ExitOperational, "write: %v", err)
	}
	if *out != "" && *out != "-" {
		fmt.Fprintf(ctx.Stdout, "%s: signed %s (%d bytes) with %s (%s)\n", *out, pos[0], len(body), key.Kid, key.Algorithm())
	}
	return nil
}

type verifyResult struct {
	File     string   `json:"file"`
	Valid    bool     `json:"valid"`
	Held     bool     `json:"held,omitempty"`
	Kid      string   `json:"kid,omitempty"`
	KeyKind  string   `json:"key,omitempty"` // root | keyset
	Reason   string   `json:"reason,omitempty"`
	Code     int      `json:"code,omitempty"`
	Error    string   `json:"error,omitempty"`
	Warnings []string `json:"warnings,omitempty"`
}

func printVerify(ctx *cli.Context, r verifyResult, asJSON bool) error {
	if asJSON {
		enc := json.NewEncoder(ctx.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(r); err != nil {
			return err
		}
	} else {
		for _, w := range r.Warnings {
			fmt.Fprintf(ctx.Stderr, "%s: warning: %s\n", r.File, w)
		}
		if r.Valid {
			held := ""
			if r.Held {
				held = "; held until notBefore"
			}
			signer := "unsigned"
			if r.Kid != "" {
				signer = fmt.Sprintf("signed by %s (%s key)", r.Kid, r.KeyKind)
			}
			fmt.Fprintf(ctx.Stdout, "%s: valid, %s%s\n", r.File, signer, held)
		} else {
			code := ""
			if r.Code != 0 {
				code = fmt.Sprintf(" (%d)", r.Code)
			}
			fmt.Fprintf(ctx.Stdout, "%s: rejected: %s%s: %s\n", r.File, r.Reason, code, r.Error)
		}
	}
	if !r.Valid {
		return cli.Exit(cli.ExitInvalid)
	}
	return nil
}

func configVerifyCommand() *cli.Command {
	return &cli.Command{
		Name:    "verify",
		Summary: "Verify the detached JWS of a configuration (§S4.3)",
		Usage:   "[--sig <file.jws>] [--trusted <root.jwk.json>]... [--keyset <keyset.jws> | --keyset-json <file>] [--revoked <kid>]... [--tenant <id>] [--now <time>] [--json] <config.json>",
		Help: `Verifies a configuration signature as a package does (§S4.3, §S16.2): the JWS (default
<config.json>.jws) is a detached compact JWS over the exact bytes; its kid must not be revoked
and must name a trusted root key (--trusted, security.trustedKeys) or a key of the keyset
(--keyset, verified with the trusted keys). A keyset key must be valid at --now (nbf ≤ now <
exp) and grant purpose config for --tenant (app.tenantId).

Reasons: signature-missing, signature-invalid, key-unknown, key-revoked, key-expired,
key-not-authorised (packages raise 7002 for all of them). Exit codes: 0 valid, 1 rejected,
2 usage, 3 unreadable file.`,
		Run: runConfigVerify,
	}
}

func runConfigVerify(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	sigFile := fs.String("sig", "", "detached JWS file (default <config.json>.jws)")
	tenant := fs.String("tenant", "", "app.tenantId the keyset key must grant")
	nowFlag := fs.String("now", "now", `verification time: "now", Unix seconds or RFC 3339`)
	asJSON := fs.Bool("json", false, "print the result as JSON")
	tf := addTrustFlags(fs)
	pos, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return ctx.UsageErrorf("one configuration file is required")
	}
	if len(tf.trusted) == 0 && !tf.hasKeyset() {
		return ctx.UsageErrorf("give the trusted keys (--trusted) and/or a keyset")
	}
	if tf.hasKeyset() && *tenant == "" {
		return ctx.UsageErrorf("--tenant is required to check the claims of keyset keys")
	}
	now, err := signing.ParseTime(*nowFlag, time.Now())
	if err != nil {
		return ctx.UsageErrorf("--now: %v", err)
	}
	if *sigFile == "" {
		*sigFile = pos[0] + ".jws"
	}
	body, err := readInput(pos[0])
	if err != nil {
		return err
	}
	sig, err := readInput(*sigFile)
	if err != nil {
		return err
	}
	check, err := keysetSchemaCheck()
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	trust, err := tf.load(check)
	if err != nil {
		return operational(err)
	}
	r := configsig.Verify(body, strings.TrimSpace(string(sig)), trust, *tenant, now)
	out := verifyResult{File: pos[0], Valid: r.OK(), Kid: r.Kid, Reason: r.Reason, Warnings: r.Warnings}
	if r.OK() {
		out.KeyKind = "keyset"
		if r.Root {
			out.KeyKind = "root"
		}
	} else if r.Err != nil {
		out.Error = r.Err.Error()
	}
	return printVerify(ctx, out, *asJSON)
}

// ---------------------------------------------------------------- command sign / verify

func commandSignCommand() *cli.Command {
	return &cli.Command{
		Name:    "sign",
		Summary: "Sign a command envelope (§S12.2)",
		Usage:   "--key <private.jwk.json> [--out <file>] [--no-validate] [--keyset <keyset.jws> --trusted <root.jwk.json>... | --keyset-json <file>] [--tenant <id>] <envelope.json>",
		Help: `Signs a command envelope (§S12.2): sig becomes a compact JWS with a detached, unencoded
payload (b64 false, crit ["b64"]) over JCS (RFC 8785) of the envelope without sig; an existing
sig is replaced. The output is the canonical JSON of the signed envelope.

The signed envelope must pass the command-envelope schema (--no-validate skips the check).
With a keyset, the key must be in it and its claims must authorise the command for --tenant:
purpose command, the envelope's issuer, and a type pattern that matches its type (privileged
types only by patterns naming their first segment) — the checks of §S12.2 steps 2 and 3.

Exit codes: 0 signed, 1 invalid envelope or key not authorised, 2 usage, 3 unreadable file.`,
		Run: runCommandSign,
	}
}

func runCommandSign(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	keyFile := fs.String("key", "", "private JWK file of the signing key (required)")
	out := fs.String("out", "", "output file (default stdout)")
	noValidate := fs.Bool("no-validate", false, "skip the command-envelope schema")
	tenant := fs.String("tenant", "", "app.tenantId the key must grant (required with a keyset)")
	tf := addTrustFlags(fs)
	pos, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 || *keyFile == "" {
		return ctx.UsageErrorf("--key and one envelope file are required")
	}
	if tf.hasKeyset() && *tenant == "" {
		return ctx.UsageErrorf("--tenant is required to check the key's claims")
	}
	signer, key, err := signing.ReadSigner(*keyFile)
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	data, err := readInput(pos[0])
	if err != nil {
		return err
	}
	doc, err := strictjson.DecodeObject(data)
	if err != nil {
		return cli.Errorf(cli.ExitInvalid, "%s: not strict JSON: %v", pos[0], err)
	}
	if tf.hasKeyset() {
		check, err := keysetSchemaCheck()
		if err != nil {
			return cli.Errorf(cli.ExitOperational, "%v", err)
		}
		trust, err := tf.load(check)
		if err != nil {
			return operational(err)
		}
		k := trust.Keyset.Find(key.Kid)
		if k == nil || !k.SamePublicKey(key) {
			return cli.Errorf(cli.ExitInvalid, "key %s is not in the keyset (or differs from it): devices would reject the command (key-unknown)", key.Kid)
		}
		typ, _ := doc["type"].(string)
		issuer, _ := doc["issuer"].(string)
		payload, _ := doc["payload"].(map[string]any)
		if err := k.Op.AuthorizeCommand(*tenant, issuer, typ, keyset.IsPrivileged(typ, payload)); err != nil {
			return cli.Errorf(cli.ExitInvalid, "%v", err)
		}
		if !k.ValidAt(time.Now()) {
			fmt.Fprintf(ctx.Stderr, "warning: key %s is not valid now (nbf %d, exp %d)\n", k.Kid, k.Nbf, k.Exp)
		}
	}
	signed, err := command.SignDocument(data, signer)
	if err != nil {
		return cli.Errorf(cli.ExitInvalid, "%v", err)
	}
	if !*noValidate {
		// The signed envelope is validated: the schema requires sig for player.*, device.* and config.*.
		v, err := schemaValidator(schemas.IDPrefix + "command-envelope/v1.json")
		if err != nil {
			return cli.Errorf(cli.ExitOperational, "%v", err)
		}
		signedDoc, err := strictjson.Decode(signed)
		if err != nil {
			return cli.Errorf(cli.ExitInvalid, "%v", err)
		}
		if err := v(signedDoc); err != nil {
			return cli.Errorf(cli.ExitInvalid, "%s: schema-invalid, not signed: %v", pos[0], err)
		}
	}
	if *out != "" && *out != "-" {
		signed = append(signed, '\n')
	}
	if err := signing.WriteOutput(*out, signed, ctx.Stdout); err != nil {
		return cli.Errorf(cli.ExitOperational, "write: %v", err)
	}
	if *out != "" && *out != "-" {
		fmt.Fprintf(ctx.Stdout, "%s: signed with %s (%s)\n", *out, key.Kid, key.Algorithm())
	}
	return nil
}

func commandVerifyCommand() *cli.Command {
	return &cli.Command{
		Name:    "verify",
		Summary: "Verify a command envelope (§S12.2 steps 1–4)",
		Usage:   "[--trusted <root.jwk.json>]... [--keyset <keyset.jws> | --keyset-json <file>] [--revoked <kid>]... --tenant <id> [--now <time>] [--max-skew <sec>] [--require-signature] [--no-validate] [--json] <envelope.json>",
		Help: `Runs the verification steps of §S12.2 that need no device state: 1 schema and version,
2 signature (kid not revoked, in the trusted keys or the keyset, valid at --now), 3 key
authorisation (purpose command, issuer, --tenant, type pattern; root keys never sign commands),
4 time (issuedAt ≤ now + skew, expiresAt > now; a later notBefore holds the command). Steps 5–8
(ledger, target, allowed types, dispatch) happen on the device.

Unsigned envelopes are accepted unless --require-signature, except player.*, device.* and
config.*. Reasons and codes are those of schemas/commands/README.md. Exit codes: 0 accepted,
1 rejected, 2 usage, 3 unreadable file.`,
		Run: runCommandVerify,
	}
}

func runCommandVerify(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	tenant := fs.String("tenant", "", "app.tenantId (required)")
	nowFlag := fs.String("now", "now", `verification time: "now", Unix seconds or RFC 3339`)
	skew := fs.Int("max-skew", 300, "commands.maxClockSkewSec")
	requireSig := fs.Bool("require-signature", false, "commands.requireSignature")
	noValidate := fs.Bool("no-validate", false, "skip the command-envelope schema (step 1)")
	asJSON := fs.Bool("json", false, "print the result as JSON")
	tf := addTrustFlags(fs)
	pos, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 || *tenant == "" {
		return ctx.UsageErrorf("--tenant and one envelope file are required")
	}
	now, err := signing.ParseTime(*nowFlag, time.Now())
	if err != nil {
		return ctx.UsageErrorf("--now: %v", err)
	}
	data, err := readInput(pos[0])
	if err != nil {
		return err
	}
	check, err := keysetSchemaCheck()
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	trust, err := tf.load(check)
	if err != nil {
		return operational(err)
	}
	opts := command.Options{Trust: trust, Tenant: *tenant, Now: now, MaxClockSkew: time.Duration(*skew) * time.Second, RequireSignature: *requireSig}
	if *skew == 0 {
		opts.MaxClockSkew = time.Nanosecond
	}
	if !*noValidate {
		if opts.Validate, err = schemaValidator(schemas.IDPrefix + "command-envelope/v1.json"); err != nil {
			return cli.Errorf(cli.ExitOperational, "%v", err)
		}
	}
	r := command.Verify(data, opts)
	out := verifyResult{File: pos[0], Valid: r.Accepted, Held: r.Held, Kid: r.Kid, Reason: r.Reason, Code: r.Code}
	if r.Kid != "" {
		out.KeyKind = "keyset"
	}
	if r.Err != nil {
		out.Error = r.Err.Error()
	}
	return printVerify(ctx, out, *asJSON)
}
