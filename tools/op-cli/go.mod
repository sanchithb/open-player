module openplayer.dev/tools/op-cli

go 1.26.0

require (
	github.com/santhosh-tekuri/jsonschema/v6 v6.0.3
	golang.org/x/image v0.49.0
	golang.org/x/text v0.45.0
	openplayer.dev/go v0.0.0-00010101000000-000000000000
)

require golang.org/x/sys v0.51.0 // indirect

// The repository's shared Go module (go/): JCS, JOSE, keysets and the signature profiles.
replace openplayer.dev/go => ../../go
