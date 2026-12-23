package commands

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"openplayer.dev/tools/op-cli/internal/cli"
	"openplayer.dev/tools/op-cli/internal/iconset"
)

func iconsBuildCommand() *cli.Command {
	return &cli.Command{
		Name:    "build",
		Summary: "Build platform icon assets from an SVG icon set (§S14.3)",
		Usage:   "--src <dir> --manifest <icons.json> --out <dir> [--targets web,android,apple,roku,cpp] [size flags]",
		Help: `Reads the manifest (validated against icon-manifest/v1), checks every file's sha256,
sanitises (icons lint rules) and parses every icon into the renderable subset, then writes:
  web      <out>/web/icons.svg: SVG sprite, <symbol id="op-<key in kebab-case>">, mono fill currentColor
  android  <out>/android/drawable/op_ic_<key in snake_case>.xml: VectorDrawables, mono fill #FFFFFFFF
           (tint with color.onSurface), non-zero viewBox origin as <group translateX/Y>
  apple    <out>/apple/OpenPlayerIcons.xcassets/op-<key>.imageset/: vector PDF + Contents.json,
           template rendering (multicolour icons: original), preserves-vector-representation
  roku     <out>/roku/fhd/op-<key>.png and <out>/roku/hd/op-<key>.png: white on transparent
           (tint with blendColor; multicolour icons keep their colours)
  cpp      <out>/cpp/op_icons.hpp: constexpr std::string_view SVG documents keyed by icon key (lunasvg)
Nothing is written when any icon fails. Existing files in <out> are overwritten.

Exit codes: 0 success, 1 an icon or the manifest is invalid or unsupported, 2 usage, 3 I/O error.`,
		Run: runIconsBuild,
	}
}

func runIconsBuild(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	src := fs.String("src", "", "folder of the SVG files (required)")
	manifestPath := fs.String("manifest", "", "icon manifest, e.g. schemas/icons/icons.json (required)")
	out := fs.String("out", "", "output folder (required)")
	targets := fs.String("targets", strings.Join(iconset.Targets, ","), "comma-separated targets: "+strings.Join(iconset.Targets, ", "))
	androidDp := fs.Int("android-size", 24, "VectorDrawable width/height in dp (size.icon, mobile)")
	applePt := fs.Float64("apple-size", 24, "PDF page size in points (size.icon, mobile)")
	rokuFHD := fs.Int("roku-fhd", 40, "FHD PNG size in px (size.icon, tv)")
	rokuHD := fs.Int("roku-hd", 27, "HD PNG size in px (FHD × 2/3, rounded)")
	pos, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return ctx.UsageErrorf("unexpected argument %q", pos[0])
	}
	if *src == "" || *manifestPath == "" || *out == "" {
		return ctx.UsageErrorf("--src, --manifest and --out are required")
	}
	list := splitList(*targets)
	for _, t := range list {
		if !slices.Contains(iconset.Targets, t) {
			return ctx.UsageErrorf("unknown target %q (targets: %s)", t, strings.Join(iconset.Targets, ", "))
		}
	}
	if *androidDp <= 0 || *applePt <= 0 || *rokuFHD <= 0 || *rokuHD <= 0 {
		return ctx.UsageErrorf("sizes must be positive")
	}
	m, err := iconset.LoadManifest(*manifestPath)
	if err != nil {
		return cli.Errorf(cli.ExitInvalid, "%v", err)
	}
	icons, problems := iconset.Load(m, *src)
	if len(problems) > 0 {
		for _, p := range problems {
			fmt.Fprintf(ctx.Stderr, "%s\n", p)
		}
		return cli.Errorf(cli.ExitInvalid, "%d %s; nothing written", len(problems), plural(len(problems), "problem", "problems"))
	}
	written, err := iconset.Build(icons, iconset.Options{
		OutDir: *out, Targets: list, Source: *manifestPath, Manifest: m,
		AndroidDp: *androidDp, ApplePt: *applePt, RokuFHD: *rokuFHD, RokuHD: *rokuHD,
		GeneratedBy: "op-cli icons build",
	})
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	fmt.Fprintf(ctx.Stdout, "%d icons, %d files -> %s (%s)\n", len(icons), len(written), filepath.ToSlash(*out), strings.Join(list, ", "))
	return nil
}
