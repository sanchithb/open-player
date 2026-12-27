module openplayer.dev/services

go 1.26.0

require (
	github.com/santhosh-tekuri/jsonschema/v6 v6.0.3
	go.yaml.in/yaml/v3 v3.0.6
	openplayer.dev/go v0.0.0-00010101000000-000000000000
)

require golang.org/x/text v0.45.0 // indirect

// The repository's shared Go module (go/): JCS, JOSE, keysets, signature profiles, schemas.
replace openplayer.dev/go => ../go
