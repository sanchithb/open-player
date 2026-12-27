package commands

import (
	"crypto/rand"
	"errors"
	"fmt"

	"openplayer.dev/go/jose"

	"openplayer.dev/tools/op-cli/internal/cli"
	"openplayer.dev/tools/op-cli/internal/keys"
)

func keysCommand() *cli.Command {
	return &cli.Command{
		Name:    "keys",
		Summary: "Signing keys (§S16.2)",
		Help:    "Signing keys of OpenPlayer (spec §S16.2): Ed25519 or P-256 key pairs as JSON Web Keys, and the signed keyset of operational keys.",
		Sub: []*cli.Command{
			{
				Name:    "generate",
				Summary: "Generate an Ed25519 (or P-256) key pair as JWK files",
				Usage:   "--kid <kid> --out <dir> [--alg EdDSA|ES256]",
				Help: `Writes <dir>/<kid>.private.jwk.json (mode 0600, contains "d") and
<dir>/<kid>.public.jwk.json: kty OKP, crv Ed25519, alg EdDSA, use sig, base64url without
padding (RFC 8037); with --alg ES256, kty EC, crv P-256, alg ES256 with x and y (for operators
whose KMS lacks Ed25519, §S16.2). <dir> is created when missing. Existing files are never
overwritten: if either file exists, nothing is written and the exit code is 3.

kid: 1-64 characters from [A-Za-z0-9._-], starting with a letter or digit. Prefixes in
use (§S16.2): root keys, cfg-* (configs), cmd-* (commands), ovl-* (in-band overlays).

The private key is the secret of a key ceremony (G0.10): generate operational and root
keys on an offline machine or in a KMS/HSM, never commit them; only test keys belong in
the repository (conformance/fixtures/keys/).`,
				Run: runKeysGenerate,
			},
			keysKeysetCommand(),
		},
	}
}

func runKeysGenerate(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	kid := fs.String("kid", "", "key ID, e.g. cfg-2027-01 (required)")
	out := fs.String("out", "", "output directory (required)")
	alg := fs.String("alg", jose.EdDSA, "EdDSA (Ed25519) or ES256 (P-256)")
	pos, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return ctx.UsageErrorf("unexpected argument %q", pos[0])
	}
	if *kid == "" || *out == "" {
		return ctx.UsageErrorf("--kid and --out are required")
	}
	var privPath, pubPath, thumbprint string
	switch *alg {
	case jose.EdDSA:
		priv, pub, gerr := keys.Generate(*kid, rand.Reader)
		if gerr != nil {
			return cli.Errorf(cli.ExitUsage, "%v", gerr)
		}
		thumbprint = pub.Thumbprint()
		privPath, pubPath, err = keys.WriteFiles(*out, priv, pub)
	case jose.ES256:
		if !keys.KidPattern.MatchString(*kid) {
			return cli.Errorf(cli.ExitUsage, "invalid kid %q: use 1-64 characters from [A-Za-z0-9._-], starting with a letter or digit", *kid)
		}
		priv, gerr := jose.GenerateP256(*kid)
		if gerr != nil {
			return cli.Errorf(cli.ExitOperational, "%v", gerr)
		}
		thumbprint = priv.Thumbprint()
		privPath, pubPath, err = keys.WritePair(*out, *kid, priv.Marshal(), priv.Public().Marshal())
	default:
		return ctx.UsageErrorf("--alg must be EdDSA or ES256")
	}
	if err != nil {
		if errors.Is(err, keys.ErrExists) {
			return cli.Errorf(cli.ExitOperational, "%v", err)
		}
		return cli.Errorf(cli.ExitOperational, "write keys: %v", err)
	}
	fmt.Fprintf(ctx.Stdout, "private key: %s\npublic key:  %s\nthumbprint:  %s (RFC 7638, SHA-256)\n", privPath, pubPath, thumbprint)
	return nil
}
