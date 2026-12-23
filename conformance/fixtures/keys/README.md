# Test signing keys — TEST ONLY

**Never trust these keys in a real configuration.** They exist so conformance vectors can test signed configurations, commands and overlays (§S4.3, §S12.2, §S7.4 rule 9, §S16.2). The private halves are published on purpose: anyone can sign with them.

Generated on 2026-12-22 with `op-cli keys generate --kid <kid> --out conformance/fixtures/keys` (Ed25519, `alg: EdDSA`). Procedure and the production ceremony: [docs/security/key-ceremony.md](../../../docs/security/key-ceremony.md).

| Kid | Role (§S16.2) | RFC 7638 thumbprint (SHA-256) |
|---|---|---|
| `test-root-2026` | root key: signs the test keyset | `rtOip2KiJNyRG8lVoIN4A3TmW2OXCmHWrmI-WWSJe94` |
| `test-cfg-2026` | operational key, purpose `config` | `8n7iNzm5dHwdUFQ7LsUaTfTWXKZH5Q8Vtj-ykcDN82U` |
| `test-cmd-2026` | operational key, purpose `command` | `mul_DriiC7sN6y4Qhq_f489S0CchRREpPBgR9I29uvQ` |
| `test-ovl-2026` | operational key, purpose `overlay` | `DStG8zkchFB19ftp4ap8n1dE38Z3Wz380mhEmk8zMRE` |

The signed test keyset (`keyset.jws` with the operational keys and their `op` claims) is produced when `op-cli keyset` is implemented (BE-1).
