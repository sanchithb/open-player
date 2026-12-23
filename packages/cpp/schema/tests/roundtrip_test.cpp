// Schema round-trip tests (G0.7): every valid example (<dir>/examples/<name>/*.json) and every data
// file that names an OpenPlayer schema in "$schema" is decoded into the generated root type,
// encoded again and compared with the original (rule: tools/schema-tools/README.md, "Round-trip tests").
#include <gtest/gtest.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

#include <nlohmann/json.hpp>

#include "openplayer/schema/fixtures/schemas.hpp"
#include "openplayer/schema/generated/schemas.hpp"

namespace {

namespace fs = std::filesystem;
using nlohmann::json;

constexpr std::string_view kIdPrefix = "https://openplayer.dev/schemas/";

std::string pointer_token(const std::string& key) {
    std::string out;
    for (char c : key) {
        if (c == '~') out += "~0";
        else if (c == '/') out += "~1";
        else out += c;
    }
    return out;
}

bool is_integer_literal(const json& j) { return j.is_number_integer(); }

/// Same rule as the TypeScript, Kotlin and Swift tests: member order ignored, null members count
/// as absent, arrays in order, integers exact, other numbers as IEEE doubles, strings exact.
std::optional<std::string> first_difference(const json& expected, const json& actual, const std::string& path = "") {
    if (expected.is_object() && actual.is_object()) {
        std::vector<std::string> keys;
        for (auto it = expected.begin(); it != expected.end(); ++it) keys.push_back(it.key());
        for (auto it = actual.begin(); it != actual.end(); ++it) keys.push_back(it.key());
        std::sort(keys.begin(), keys.end());
        keys.erase(std::unique(keys.begin(), keys.end()), keys.end());
        for (const auto& key : keys) {
            const auto e = expected.find(key);
            const auto a = actual.find(key);
            const bool has_e = e != expected.end() && !e->is_null();
            const bool has_a = a != actual.end() && !a->is_null();
            const std::string at = path + "/" + pointer_token(key);
            if (!has_e && !has_a) continue;
            if (!has_e) return at + ": member added by the round trip: " + a->dump();
            if (!has_a) return at + ": member lost by the round trip (was " + e->dump() + ")";
            if (auto d = first_difference(*e, *a, at)) return d;
        }
        return std::nullopt;
    }
    if (expected.is_array() && actual.is_array()) {
        if (expected.size() != actual.size()) {
            return path + ": array length " + std::to_string(expected.size()) + " became " + std::to_string(actual.size());
        }
        for (std::size_t i = 0; i < expected.size(); ++i) {
            if (auto d = first_difference(expected[i], actual[i], path + "/" + std::to_string(i))) return d;
        }
        return std::nullopt;
    }
    if (expected.is_number() && actual.is_number()) {
        bool equal = false;
        if (is_integer_literal(expected) && is_integer_literal(actual)) {
            equal = expected == actual;
        } else {
            equal = expected.get<double>() == actual.get<double>();
        }
        if (equal) return std::nullopt;
        return path + ": number " + expected.dump() + " became " + actual.dump();
    }
    if (expected.type() != actual.type() || expected != actual) return path + ": " + expected.dump() + " became " + actual.dump();
    return std::nullopt;
}

json read_json(const fs::path& file) {
    std::ifstream in(file, std::ios::binary);
    std::stringstream buffer;
    buffer << in.rdbuf();
    return json::parse(buffer.str());
}

struct Case {
    std::string label;      // path relative to the schema directory
    fs::path file;
    std::string schema_id;
};

/// Round-trip inputs below root: examples/<name>/*.json and data files carrying "$schema".
std::vector<Case> discover(const fs::path& root) {
    std::vector<Case> out;
    if (!fs::is_directory(root)) return out;
    const auto examples = root / "examples";
    if (fs::is_directory(examples)) {
        for (const auto& schema_dir : fs::directory_iterator(examples)) {
            if (!schema_dir.is_directory()) continue;
            for (const auto& entry : fs::directory_iterator(schema_dir.path())) {
                if (!entry.is_regular_file() || entry.path().extension() != ".json") continue;
                const std::string name = schema_dir.path().filename().string();
                out.push_back({fs::relative(entry.path(), root).generic_string(), entry.path(), std::string(kIdPrefix) + name + "/v1.json"});
            }
        }
    }
    for (auto it = fs::recursive_directory_iterator(root); it != fs::recursive_directory_iterator(); ++it) {
        const auto& p = it->path();
        if (it->is_directory()) {
            const auto name = p.filename().string();
            if (name == "examples" || name == "node_modules" || (name == "tokens" && p.parent_path() == root)) it.disable_recursion_pending();
            continue;
        }
        const auto filename = p.filename().string();
        if (p.extension() != ".json" || filename.ends_with(".schema.json")) continue;
        const json doc = read_json(p);
        if (!doc.is_object()) continue;
        const auto schema = doc.find("$schema");
        if (schema == doc.end() || !schema->is_string()) continue;
        const auto id = schema->get<std::string>();
        if (id.starts_with(kIdPrefix)) out.push_back({fs::relative(p, root).generic_string(), p, id});
    }
    std::sort(out.begin(), out.end(), [](const Case& a, const Case& b) { return a.label < b.label; });
    return out;
}

using RoundTrip = std::function<json(const json&)>;

/// Schema $id -> decode+encode through the generated root type, from a for_each_root_type.
template <class ForEach>
std::map<std::string, RoundTrip> codecs(ForEach for_each) {
    std::map<std::string, RoundTrip> out;
    for_each([&out](auto tag, std::string_view id, std::string_view /*name*/) {
        using T = typename decltype(tag)::type;
        out.emplace(std::string(id), [](const json& j) {
            const T value = j.get<T>();
            return json(value);
        });
    });
    return out;
}

const std::map<std::string, RoundTrip>& real_codecs() {
    static const auto map = codecs([](auto&& f) { openplayer::schema::for_each_root_type(f); });
    return map;
}

const std::map<std::string, RoundTrip>& fixture_codecs() {
    static const auto map = codecs([](auto&& f) { openplayer::schema::fixtures::for_each_root_type(f); });
    return map;
}

std::vector<Case> with_codec(const fs::path& root, const std::map<std::string, RoundTrip>& map) {
    auto all = discover(root);
    std::vector<Case> out;
    std::copy_if(all.begin(), all.end(), std::back_inserter(out), [&map](const Case& c) { return map.count(c.schema_id) > 0; });
    return out;
}

void check_round_trip(const Case& c, const std::map<std::string, RoundTrip>& map) {
    const json original = read_json(c.file);
    json encoded;
    try {
        encoded = map.at(c.schema_id)(original);
    } catch (const std::exception& e) {
        FAIL() << c.file.generic_string() << ": decoding failed: " << e.what();
    }
    const auto difference = first_difference(original, encoded);
    EXPECT_FALSE(difference.has_value()) << c.file.generic_string() << ": " << difference.value_or("");
}

std::string test_name(const testing::TestParamInfo<Case>& info) {
    std::string out;
    for (char ch : info.param.label) out += std::isalnum(static_cast<unsigned char>(ch)) ? ch : '_';
    return out;
}

class RealSchemaRoundTrip : public testing::TestWithParam<Case> {};
class FixtureRoundTrip : public testing::TestWithParam<Case> {};

TEST_P(RealSchemaRoundTrip, DecodeEncodeKeepsDocument) { check_round_trip(GetParam(), real_codecs()); }
TEST_P(FixtureRoundTrip, DecodeEncodeKeepsDocument) { check_round_trip(GetParam(), fixture_codecs()); }

GTEST_ALLOW_UNINSTANTIATED_PARAMETERIZED_TEST(RealSchemaRoundTrip);
INSTANTIATE_TEST_SUITE_P(Schemas, RealSchemaRoundTrip, testing::ValuesIn(with_codec(OPENPLAYER_SCHEMAS_DIR, real_codecs())), test_name);
INSTANTIATE_TEST_SUITE_P(Fixtures, FixtureRoundTrip, testing::ValuesIn(with_codec(OPENPLAYER_FIXTURES_DIR, fixture_codecs())), test_name);

namespace fx = openplayer::schema::fixtures;

TEST(FixtureTypes, EveryRootTypeHasAnExample) {
    std::set<std::string> covered;
    for (const auto& c : discover(OPENPLAYER_FIXTURES_DIR)) covered.insert(c.schema_id);
    for (const auto& [id, codec] : fixture_codecs()) EXPECT_TRUE(covered.count(id)) << id << " has no example";
}

TEST(FixtureTypes, RequiredNullableMemberIsWrittenAsNull) {
    const fx::MarkerStyle style{.icon = std::nullopt, .color = "#FFFFFF", .label = std::nullopt};
    const json j = style;
    ASSERT_TRUE(j.contains("icon"));
    EXPECT_TRUE(j["icon"].is_null());
    EXPECT_FALSE(j.contains("label"));
}

TEST(FixtureTypes, UnknownEnumValueIsRejected) {
    const auto doc = json::parse(R"({"version":1,"id":"x","kind":"Forced-Message"})");
    EXPECT_THROW((void)doc.get<fx::KitchenSink>(), fx::DecodeError);
}

TEST(FixtureTypes, MissingRequiredMemberIsRejected) {
    const auto doc = json::parse(R"({"version":1,"kind":"osd"})");
    EXPECT_THROW((void)doc.get<fx::KitchenSink>(), fx::DecodeError);
}

TEST(FixtureTypes, TaggedUnionSelectsVariantByTag) {
    const auto doc = json::parse(R"({"type":"poll","url":"https://cmd.example.com/v1/poll","intervalSec":30})");
    const auto transport = doc.get<fx::Transport>();
    ASSERT_TRUE(std::holds_alternative<fx::PollTransport>(transport.value));
    EXPECT_EQ(std::get<fx::PollTransport>(transport.value).interval_sec, 30);
}

TEST(FixtureTypes, ComparisonRuleCatchesLossAndIgnoresNulls) {
    const auto a = json::parse(R"({"a":1,"b":null,"c":[1,null],"d":{"e":1.0}})");
    EXPECT_FALSE(first_difference(a, json::parse(R"({"c":[1.0,null],"a":1,"d":{"e":1}})")).has_value());
    EXPECT_EQ(first_difference(a, json::parse(R"({"a":1,"c":[1,null],"d":{}})")).value_or(""), "/d/e: member lost by the round trip (was 1.0)");
    EXPECT_TRUE(first_difference(a, json::parse(R"({"a":1,"c":[1],"d":{"e":1}})")).has_value());
    EXPECT_TRUE(first_difference(a, json::parse(R"({"a":"1","c":[1,null],"d":{"e":1}})")).has_value());
}

}  // namespace
