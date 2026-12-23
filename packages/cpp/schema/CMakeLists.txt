# openplayer::schema — C++ types generated from schemas/*.schema.json (G0.7), header-only.
# Headers in include/openplayer/schema/generated are GENERATED: regenerate them with
#   node tools/schema-tools/src/cli.mjs generate
# Include "openplayer/schema/generated/schemas.hpp" for every type, or one header per schema.
add_library(openplayer_schema INTERFACE)
add_library(openplayer::schema ALIAS openplayer_schema)
target_include_directories(openplayer_schema INTERFACE
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>)
target_link_libraries(openplayer_schema INTERFACE nlohmann_json::nlohmann_json)
target_compile_features(openplayer_schema INTERFACE cxx_std_20)
# A translation unit that includes many generated headers exceeds the default COFF section limit.
if(MSVC)
  target_compile_options(openplayer_schema INTERFACE /bigobj)
elseif(MINGW)
  target_compile_options(openplayer_schema INTERFACE -Wa,-mbig-obj)
endif()

if(OPENPLAYER_BUILD_TESTS)
  add_subdirectory(tests)
endif()
