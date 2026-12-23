package svg

import (
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const defaultSet = "../../../../schemas/icons/default"

func wrap(inner string) string {
	return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">` + inner + `</svg>`
}

func rules(fs []Finding) string {
	var r []string
	for _, f := range fs {
		r = append(r, f.Rule)
	}
	return strings.Join(r, ",")
}

func TestLintAcceptsSafeIcons(t *testing.T) {
	for _, s := range []string{
		wrap(`<path d="M0 0h24v24H0z"/>`),
		wrap(`<defs><linearGradient id="g"/></defs><use href="#a"/><use xlink:href="#b"/><path fill="url(#g)" style="fill:url( '#g' )" d="M0 0h1v1z"/>`),
		`<?xml version="1.0" encoding="UTF-8"?>` + "\n<!-- comment -->\n" + wrap(`<style>.a{fill:url(#g)}</style><g class="a"/>`),
		"\xEF\xBB\xBF" + wrap(`<title>t</title>`),
	} {
		if fs := Lint([]byte(s)); len(fs) != 0 {
			t.Errorf("safe icon rejected: %v\n%s", fs, s)
		}
	}
}

func TestLintRejectsEachForbiddenConstruct(t *testing.T) {
	cases := map[string]string{
		wrap(`<script>alert(1)</script>`):                                            RuleScript,
		wrap(`<SCRIPT/>`):                                                            RuleScript,
		wrap(`<x:script xmlns:x="http://www.w3.org/2000/svg"/>`):                     RuleScript,
		wrap(`<foreignObject><div/></foreignObject>`):                                RuleForeignObject,
		wrap(`<path onload="x()" d="M0 0"/>`):                                        RuleEventAttr,
		wrap(`<g ONCLICK="x()"/>`):                                                   RuleEventAttr,
		wrap(`<set attributeName="onclick" to="x()"/>`):                              RuleEventAttr,
		wrap(`<a><animate attributeName="xlink:href" values="javascript:x()"/></a>`): RuleExternalRef,
		wrap(`<image href="https://evil.example/x.png"/>`):                           RuleExternalRef,
		wrap(`<use xlink:href="other.svg#a"/>`):                                      RuleExternalRef,
		wrap(`<image href="data:image/png;base64,AAAA"/>`):                           RuleExternalRef,
		wrap(`<a href="javascript:alert(1)"/>`):                                      RuleExternalRef,
		`<?xml-stylesheet href="https://evil.example/a.css"?>` + wrap(``):            RuleExternalRef,
		wrap(`<style>@import url(#x);</style>`):                                      RuleExternalRef,
		wrap(`<path style="fill:url(https://evil.example/p.svg#g)" d="M0 0"/>`):      RuleCSSURL,
		wrap(`<path fill="url('http://e.example/x')" d="M0 0"/>`):                    RuleCSSURL,
		wrap(`<style>path{background:url(x.png)}</style>`):                           RuleCSSURL,
		wrap(`<style>path{background:image-set("x.png" 1x)}</style>`):                RuleCSSURL,
		wrap(`<path style="fill:u\72l(x)" d="M0 0"/>`):                               RuleCSSURL,
		`<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>`:             RuleViewBox,
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 24"/>`:               RuleViewBox,
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24"/>`:                 RuleViewBox,
		`<!DOCTYPE svg [<!ENTITY x "y">]>` + wrap(``):                                RuleXML,
		wrap(`<path d="M0 0">`):                                                      RuleXML,
		`<html/>`:                                                                    RuleXML,
		`<?xml version="1.0" encoding="ISO-8859-1"?>` + wrap(``):                     RuleXML,
		wrap(`<?php echo 1 ?>`):                                                      RuleXML,
		"\xff" + wrap(``):                                                            RuleXML,
	}
	for in, want := range cases {
		fs := Lint([]byte(in))
		if !strings.Contains(rules(fs), want) {
			t.Errorf("expected rule %s for %s, got %v", want, in, fs)
		}
	}
	big := wrap(`<!--` + strings.Repeat("x", MaxBytes) + `-->`)
	if got := rules(Lint([]byte(big))); got != RuleSize {
		t.Errorf("oversized: %s", got)
	}
}

func TestDefaultSetIsSafeAndRenderable(t *testing.T) {
	files, _ := filepath.Glob(filepath.Join(defaultSet, "*.svg"))
	if len(files) == 0 {
		t.Skip("default icon set not available")
	}
	for _, f := range files {
		data, _ := os.ReadFile(f)
		if fs := Lint(data); len(fs) > 0 {
			t.Errorf("%s: %v", f, fs)
		}
		icon, err := ParseIcon(data)
		if err != nil {
			t.Errorf("%s: %v", f, err)
			continue
		}
		if len(icon.Shapes) == 0 || icon.ViewBox != [4]float64{0, -960, 960, 960} {
			t.Errorf("%s: %d shapes, viewBox %v", f, len(icon.Shapes), icon.ViewBox)
		}
	}
}

func TestParseIconSubset(t *testing.T) {
	icon, err := ParseIcon([]byte(wrap(`<title>x</title><g fill="#FF000080" transform="translate(2 3)"><rect x="1" y="1" width="4" height="2" rx="1"/>` +
		`<circle cx="10" cy="10" r="2" fill-opacity="0.5"/><path d="M0 0h1v1z" fill="none"/></g><polygon points="0,0 4,0 4,4" fill-rule="evenodd" fill="currentColor"/>` +
		`<path d="M1 1h2v2z" opacity="50%"/>`)))
	if err != nil {
		t.Fatal(err)
	}
	if len(icon.Shapes) != 4 {
		t.Fatalf("%d shapes", len(icon.Shapes))
	}
	r := icon.Shapes[0]
	if r.Fill.R != 255 || math.Abs(r.Opacity-128.0/255) > 1e-9 || r.D != "" {
		t.Errorf("rect paint %+v opacity %v", r.Fill, r.Opacity)
	}
	minP, maxP := r.Path.Bounds()
	if minP.X != 3 || minP.Y != 4 || maxP.X != 7 || maxP.Y != 6 {
		t.Errorf("translated rect bounds %v %v", minP, maxP)
	}
	if c := icon.Shapes[1]; math.Abs(c.Opacity-0.5*128.0/255) > 1e-9 {
		t.Errorf("circle opacity %v", c.Opacity)
	}
	if p := icon.Shapes[2]; !p.EvenOdd || p.Fill.Kind != PaintCurrent {
		t.Errorf("polygon %+v", p)
	}
	if p := icon.Shapes[3]; p.D != "M1 1h2v2z" || p.Opacity != 0.5 || p.Fill.Kind != PaintColor || p.Fill.A != 255 {
		t.Errorf("path %+v", p)
	}
}

func TestParseIconRejectsUnsupported(t *testing.T) {
	for in, want := range map[string]string{
		wrap(`<path d="M0 0h1v1z" stroke="#000"/>`):                                                "stroke",
		wrap(`<linearGradient id="g"/>`):                                                           "renderable subset",
		wrap(`<path d="M0 0h1v1z" fill="url(#g)"/>`):                                               "gradients",
		wrap(`<path d="M0 0h1v1z" style="fill:red"/>`):                                             "attribute style",
		wrap(`<text>hi</text>`):                                                                    "renderable subset",
		wrap(`<g opacity="0.5"><path d="M0 0h1v1z"/><path d="M2 2h1v1z"/></g>`):                    "group opacity",
		wrap(`<path d="M0 0 Q"/>`):                                                                 "path data",
		wrap(`<path d="M0 0h1v1z" fill="papayawhip"/>`):                                            "#RRGGBB",
		wrap(`<svg viewBox="0 0 1 1"/>`):                                                           "nested",
		wrap(`<path d="M0 0h1v1z" transform="perspective(2)"/>`):                                   "transform function",
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" preserveAspectRatio="none"/>`: "preserveAspectRatio",
	} {
		if _, err := ParseIcon([]byte(in)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("ParseIcon(%s) = %v, want %q", in, err, want)
		}
	}
}

func TestTransformsAndPaints(t *testing.T) {
	m, err := ParseTransform("translate(10,20) rotate(90) scale(2)")
	if err != nil {
		t.Fatal(err)
	}
	p := m.Apply(struct{ X, Y float64 }{1, 0})
	if math.Abs(p.X-10) > 1e-9 || math.Abs(p.Y-22) > 1e-9 {
		t.Errorf("composed transform: %v", p)
	}
	rc, _ := ParseTransform("rotate(180 5 5)")
	if q := rc.Apply(struct{ X, Y float64 }{0, 0}); math.Abs(q.X-10) > 1e-9 || math.Abs(q.Y-10) > 1e-9 {
		t.Errorf("rotate about a point: %v", q)
	}
	for in, want := range map[string]Paint{
		"#fff": {PaintColor, 255, 255, 255, 255}, "#11223344": {PaintColor, 0x11, 0x22, 0x33, 0x44},
		"rgb(255, 0, 0)": {PaintColor, 255, 0, 0, 255}, "rgba(0,0,255,0.5)": {PaintColor, 0, 0, 255, 128},
		"none": {Kind: PaintNone}, "currentColor": {PaintCurrent, 0, 0, 0, 255}, "white": {PaintColor, 255, 255, 255, 255},
	} {
		if got, err := ParsePaint(in); err != nil || got != want {
			t.Errorf("ParsePaint(%q) = %+v, %v", in, got, err)
		}
	}
}
