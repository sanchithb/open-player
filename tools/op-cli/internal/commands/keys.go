package commands

import (
	"crypto/rand"
	"errors"
	"fmt"

	"openplayer.dev/tools/op-cli/internal/cli"
	"openplayer.dev/tools/op-cli/internal/keys"
)

func keysCommand() *cli.Command {
	return &cli.Command{
		Name:    "keys",
		Summary: "Signing keys (§S16.2)",
		Help:    "Signing keys of OpenPlayer (spec §S16.2): Ed25519 key pairs as JSON Web Keys.",
		Sub: []*cli.Command{
			{
				Name:    "generate",
				Summary: "Generate an Ed25519 key pair as JWK files",
				Usage:   "--kid <kid> --out <dir>",
				Help: `Writes <dir>/<kid>.private.jwk.json (mode 0600, contains "d") and
<dir>/<kid>.public.jwk.json: kty OKP, crv Ed25519, alg EdDSA, use sig, base64url without
padding (RFC 8037). <dir> is created when missing. Existing files are never overwritten:
if either file exists, nothing is written and the exit code is 3.

kid: 1-64 characters from [A-Za-z0-9._-], starting with a letter or digit. Prefixes in
use (§S16.2): root keys, cfg-* (configs), cmd-* (commands), ovl-* (in-band overlays).

The private key is the secret of a key ceremony (G0.10): generate operational and root
keys on an offline machine or in a KMS/HSM, never commit them; only test keys belong in
the repository (conformance/fixtures/keys/).`,
				Run: runKeysGenerate,
			},
			planned("keyset", "Build and sign keyset.jws, the JWKS of operational keys (§S16.2)", "BE-1"),
		},
	}
}

func runKeysGenerate(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	kid := fs.String("kid", "", "key ID, e.g. cfg-2027-01 (required)")
	out := fs.String("out", "", "output directory (required)")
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
	priv, pub, err := keys.Generate(*kid, rand.Reader)
	if err != nil {
		return cli.Errorf(cli.ExitUsage, "%v", err)
	}
	privPath, pubPath, err := keys.WriteFiles(*out, priv, pub)
	if err != nil {
		if errors.Is(err, keys.ErrExists) {
			return cli.Errorf(cli.ExitOperational, "%v", err)
		}
		return cli.Errorf(cli.ExitOperational, "write keys: %v", err)
	}
	fmt.Fprintf(ctx.Stdout, "private key: %s\npublic key:  %s\nthumbprint:  %s (RFC 7638, SHA-256)\n", privPath, pubPath, pub.Thumbprint())
	return nil
}
