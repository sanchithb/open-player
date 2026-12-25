# Static analysis per language

Plan reference: §S16.9 (supply chain and vulnerability handling), Appendix C C14.

Every language in the repository has an automated analyser in CI. CodeQL covers most of them; BrightScript and ArkTS are not supported by CodeQL, so they get their linters with security rules plus a mandatory review checklist.

| Language / files | Automated analysis (CI) | Extra rules |
|---|---|---|
| TypeScript / JavaScript | CodeQL `security-extended` (`.github/workflows/codeql.yml`); ESLint with `typescript-eslint` strict type-checked rules | No `eval`, `new Function`, `innerHTML` with operator text (§S16.10); Trusted Types test page (WEB-7) |
| Kotlin / Java | CodeQL `java-kotlin` (paused: in December 2026 CodeQL's Kotlin extractor accepts only Kotlin below 2.4.30, and the project uses Kotlin 2.5.0; `.github/workflows/codeql.yml` keeps the line to re-enable); detekt; Android Lint (security category as errors) | `SurfaceView` only for L1 (§S6.9); no cleartext traffic (Network Security Config) |
| Swift | CodeQL `swift` (macOS runner); SwiftLint | ATS stays on; Keychain access classes per §S16.5 |
| C / C++ | CodeQL `c-cpp`; clang-tidy (`bugprone-*`, `cert-*`, `cppcoreguidelines-*`, `clang-analyzer-*`); ASan and UBSan test runs; libFuzzer targets for every parser (OSS-Fuzz) | `-fstack-protector-strong`, `_FORTIFY_SOURCE=3`, bounds-checked readers (§S16.10) |
| C# (Windows projection) | CodeQL `csharp` (added when `packages/windows` gains code in WINDOWS-1) | — |
| Go | CodeQL `go`; `go vet`; golangci-lint with `gosec` | — |
| GitHub Actions workflows | CodeQL `actions`; actionlint (`repo-hygiene.yml`) | Actions pinned by commit SHA; `permissions` minimal per job; `persist-credentials: false` on checkout |
| BrightScript (Roku) | bslint with all rules as errors; rooibos tests | **Security checklist below, second reviewer required** |
| ArkTS (HarmonyOS) | ArkTS linter (DevEco Studio code linter) in strict mode; Hypium tests | **Security checklist below, second reviewer required** |

## Security review checklist for BrightScript and ArkTS pull requests

A pull request that changes `packages/roku/**` or `packages/harmony/**` needs approval from a second maintainer who confirms each item in the review:

**Both**
1. No dynamic code execution: BrightScript `Eval()` and `Run()` on downloaded content are forbidden; in ArkTS no `eval`, `Function`, or string-built code; web components (`Web`) never get a JavaScript proxy that exposes player internals.
2. Every network request uses HTTPS (`security.allowInsecure` aside); hosts are checked against `security.allowedHosts` when set (§S16.3).
3. No secret (token, licence challenge, key) is logged, persisted in plain text or placed in a URL unless the server requires a URL token (§S16.10, §S11 redaction rules).
4. Untrusted input (manifests, JSON from the command channel or ad servers, deep-link parameters) is size-limited and validated before use; parsing errors are caught and mapped to §S13 codes.
5. Identifier macros never appear in URLs (§S4.5); consent gates hold for every event (§S10.10).

**BrightScript**
6. Every `roUrlTransfer` calls `SetCertificatesFile("common:/certs/ca-bundle.crt")` and `InitClientCertificates()`; no `EnablePeerVerification(false)` or `EnableHostVerification(false)`.
7. The registry stores no secrets; critical queues carry an HMAC only (§S16.5).
8. Deep-link and ECP input (`roInput`, launch parameters) is validated against an allow-list before it reaches the player.
9. Task nodes do all networking; no blocking network call runs on the render thread.

**ArkTS**
10. Permissions are the minimum the feature needs (`module.json5` reviewed); `ohos.permission.PRIVACY_WINDOW` only when capture protection is on.
11. Persistent secrets use HUKS (§S16.5); preferences/RDB hold no tokens.
12. The NAPI boundary (when `libopenplayer` is used) validates every buffer length and never passes ArkTS strings to C without length checks.

Findings from the checklist are recorded in the pull-request review. Repeated findings become automated rules (custom bslint or linter rules) and are added to this page.
