# Schema round-trip tests: real schemas (schemas/) and the generator fixtures
# (tools/schema-tools/test/fixtures/schemas, generated into tests/generated).
add_executable(openplayer_schema_tests roundtrip_test.cpp)
target_include_directories(openplayer_schema_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/generated")
target_link_libraries(openplayer_schema_tests PRIVATE openplayer::schema openplayer::warnings GTest::gtest_main)
target_compile_features(openplayer_schema_tests PRIVATE cxx_std_20)
target_compile_definitions(openplayer_schema_tests PRIVATE
  OPENPLAYER_SCHEMAS_DIR="${OPENPLAYER_REPO_ROOT}/schemas"
  OPENPLAYER_FIXTURES_DIR="${OPENPLAYER_REPO_ROOT}/tools/schema-tools/test/fixtures/schemas")
gtest_discover_tests(openplayer_schema_tests DISCOVERY_MODE PRE_TEST)
