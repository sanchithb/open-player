# Device lab

Plan reference: Part VI.3 (QA and device lab), task G0.11, §S19.2 (conformance agents), §S19.4 (screenshots), §S19.5 (network shaping), §S19.9 (performance budgets). Prices are not listed: get current quotes, because TV model ranges change every year.

## 1. G0 minimum: one device per Tier-1 platform

This set meets the G0 exit criterion ("lab online with at least one device per Tier-1 platform", plan.md G0) and lets every Tier-1 conformance agent run from G1/G2.

| # | Device | Tier-1 platform covered | Why this one | Status |
|---|---|---|---|---|
| 1 | Windows 11 PC with a GPU that supports PlayReady SL3000 (recent Intel, AMD or NVIDIA) and an HDCP 2.2 monitor | Chrome, Edge, Firefox (WEB) | Edge PlayReady SL3000 and Chrome/Firefox on Windows | to buy |
| 2 | Mac with Apple silicon | Safari on macOS (WEB), macOS apps (APPLE, Tier 2) | FairPlay in Safari, Xcode builds for the lab | to buy |
| 3 | Android phone with Widevine L1, Android 14 or later | Android (ANDROID) | L1 secure decode, Media3 | to buy |
| 4 | Android phone on Android 7.x (API 24) | Android minimum (ANDROID) | `cenc`-only Widevine path (§S6.2) | to buy (used) |
| 5 | Google TV Streamer | Android TV / Google TV (ANDROIDTV) | current reference device | to buy |
| 6 | Fire TV Stick 4K Max | Fire OS (ANDROIDTV) | Fire OS 8, PlayReady video-only secure path | to buy |
| 7 | Samsung TV, 2019 model year (Tizen 5.0) | Tizen 2019+ (TIZEN) | oldest Tier-1 Tizen | to buy (used) |
| 8 | LG TV, 2019 model year (webOS 4.5) | webOS 2019+ (WEBOS) | oldest Tier-1 webOS | to buy (used) |
| 9 | iPhone (current model) | iOS (APPLE) | FairPlay, AVPlayer | to buy |
| 10 | iPad | iPadOS (APPLE) | multi-scene overlays, Stage Manager | to buy |
| 11 | Apple TV 4K | tvOS (APPLE) | tvOS focus engine, AirPlay target | to buy |
| 12 | RDK-V reference STB (from a partner SoC vendor or operator) | RDK-V / Linux operator STBs (LINUX) | OpenCDM, Westeros, RDKShell system overlays | partner loan |

## 2. Full matrix (Part VI.3)

| Group | Devices | Tier |
|---|---|---|
| Samsung Tizen | one TV per model year 2017–2026, FHD and UHD | 1 (2019+), 2 (2017–2018) |
| LG webOS | one TV per year 2016–2026 | 1 (2019+), 2 (2016–2018) |
| Other TV OSes | Vizio, Hisense VIDAA, Titan OS (Philips or JVC), a Roku TV | 2 |
| Android TV / Google TV | Google TV Streamer; Chromecast with Google TV (HD and 4K); NVIDIA Shield; a 1 GB RAM Android TV device | 1 |
| Amazon | Fire TV Stick Lite, Fire TV Stick 4K Max, Fire TV Cube; a Vega OS device | 1 (Fire OS), 2 (Vega OS) |
| Operator STBs | Android TV Operator Tier reference STB; RDK-V reference STBs from partner SoC vendors | 1 |
| Apple | iPhone SE and a current iPhone, iPad, Apple TV HD and 4K, Intel and Apple-silicon Macs, Apple Vision Pro | 1 (iOS, iPadOS, tvOS), 2 (macOS apps, visionOS) |
| Android and HarmonyOS mobile | Android phones (2 GB low-end, mid-range, flagship); a Huawei phone with WisePlay; a HarmonyOS phone and tablet | 1 (Android), 2 (HarmonyOS NEXT) |
| Windows | PCs with Intel, AMD and NVIDIA GPUs; an HDR monitor; a monitor without HDCP (output-restriction vectors) | 1 (browsers), 2 (Windows apps) |
| Consoles | Xbox Series S, PlayStation 5 | 2 (Xbox), 3 (PlayStation) |
| Roku | Express, Streaming Stick 4K, Ultra | 2 |

## 3. Infrastructure

| Item | Purpose |
|---|---|
| Racks with labelled shelves and cable management | one place per device, reachable by the automation |
| IR blasters (network-controlled) | remote-control input for TVs and STBs without an automation API |
| Network-controlled power distribution units | power cycling for soak tests and recovery |
| Lab router running `op-netem` (Linux, Go shaping proxy) | per-device network traces (§S19.5) |
| Isolated lab network with multicast support (IGMPv3) | IPTV multicast vectors (LINUX-8, ANDROIDTV-8) |
| HDMI signal analyser | HDCP and HDR verification (§S6.5) |
| Suitest subscription | remote control, screenshots and element inspection on TVs and STBs (§S19.4) |
| Lab scheduler host | installs conformance agents and connects them to the runner (§S19.2) |

## 4. Operations

- Every device is registered in the lab inventory (`conformance/capabilities/` refers to platforms; the inventory adds model, firmware and location).
- Firmware is recorded at every run; TVs on LG's Re:New programme are tested on both original and upgraded firmware (WEBOS-9).
- Tier-1 devices run conformance nightly, Tier 2 weekly (Part VI.3); a flaky vector is quarantined within 24 hours with an issue and fixed within two weeks.
