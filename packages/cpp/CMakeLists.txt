# OpenPlayer native packages (plan.md §9: CMake >= 3.25, C++20, GCC >= 10 / Clang >= 14 / MSVC 2022).
#
#   cmake -S packages/cpp -B packages/cpp/build -G Ninja -DOPENPLAYER_BUILD_TESTS=ON
#   cmake --build packages/cpp/build
#   ctest --test-dir packages/cpp/build --output-on-failure
cmake_minimum_required(VERSION 3.25)

project(openplayer
  VERSION 0.0.0
  DESCRIPTION "OpenPlayer native packages"
  LANGUAGES CXX)

option(OPENPLAYER_BUILD_TESTS "Build the OpenPlayer C++ tests (fetches GoogleTest)" OFF)
option(OPENPLAYER_WARNINGS_AS_ERRORS "Treat compiler warnings as errors in OpenPlayer targets" OFF)

get_filename_component(OPENPLAYER_REPO_ROOT "${PROJECT_SOURCE_DIR}/../.." ABSOLUTE)

include(FetchContent)

# Third-party dependencies, pinned by URL and SHA-256. SYSTEM keeps their warnings out of ours.
# Set FETCHCONTENT_TRY_FIND_PACKAGE_MODE=ALWAYS to use installed packages instead.
FetchContent_Declare(nlohmann_json
  URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
  URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
  SYSTEM)
FetchContent_MakeAvailable(nlohmann_json)

# Warning flags for OpenPlayer's own targets (generated code included).
add_library(openplayer_warnings INTERFACE)
add_library(openplayer::warnings ALIAS openplayer_warnings)
if(MSVC)
  target_compile_options(openplayer_warnings INTERFACE /W4 /permissive- /utf-8 /Zc:__cplusplus
    $<$<BOOL:${OPENPLAYER_WARNINGS_AS_ERRORS}>:/WX>)
else()
  target_compile_options(openplayer_warnings INTERFACE -Wall -Wextra -Wpedantic
    $<$<BOOL:${OPENPLAYER_WARNINGS_AS_ERRORS}>:-Werror>)
endif()

if(OPENPLAYER_BUILD_TESTS)
  enable_testing()
  FetchContent_Declare(googletest
    URL https://github.com/google/googletest/releases/download/v1.18.0/googletest-1.18.0.tar.gz
    URL_HASH SHA256=6e3191c1455468b3fc35a417fb565c1c5071aee1b7e7f85e30cf48a98d37d8b5
    SYSTEM)
  set(gtest_force_shared_crt ON CACHE BOOL "" FORCE)
  set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
  set(BUILD_GMOCK OFF CACHE BOOL "" FORCE)
  FetchContent_MakeAvailable(googletest)
  include(GoogleTest)
endif()

add_subdirectory(schema)
