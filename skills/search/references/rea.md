# Analyzing shipped software with REA

Aim: framework or engine, language, libraries, and how the hard features are organized. Stop when you have that. These steps read files without running the product.

Tool names below are REA's and start with `mcp__rea__`. Use `detail: "summary"` where offered and page with `inspect_analysis_view`. Complete results can be very large.

## Installed apps and games

1. `scout shipped "<path>"` for marks in file names. It takes a second, often names the framework, and lists the npm packages inside Electron apps.
2. `inspect_desktop_application` on the app folder. Look at `candidates` for the runtime and `next_probe_groups` for exact files to open next. Empty `candidates` does not mean unknown: on macOS, and for iOS apps on a Mac, the runtime may show only as a next probe.
3. Continue by framework:

| Framework | Next step |
|---|---|
| Electron | The package list from step 1 is often enough. If bundled into one file, `analyze_javascript_application` on `app.asar`, with `source_paths` limited to the files you need |
| Native macOS or iOS | `open_binary` on the executable, then `inspect_macho` with `detail: "summary"`, then `inspect_analysis_view` with view `{"kind":"macho","facet":"dependencies","offset":0,"limit":60}` for linked frameworks (SwiftUI, CoreData, CloudKit, AVFoundation). Call `close_binary` when done |
| .NET | `inspect_managed_artifact` on the main assembly for its references |
| Flutter | `identify_flutter_build` |
| Android package the user supplies | `inspect_android_package` for the SDKs, permissions and components |
| Unity IL2CPP | `inspect_il2cpp_metadata` on `global-metadata.dat`, then `inspect_analysis_view` with view `{"kind":"il2cpp-metadata","collection":"images","fields":["name"],"offset":0,"limit":100}`. The assembly names are the library list. Ignore `System.*`, `mscorlib` and `UnityEngine.*Module` |
| Unity Mono | File names in the `Managed` folder are the library list. `inspect_managed_artifact` on `Assembly-CSharp.dll` confirms it |
| Unreal | File names show plugins and middleware. `.pak`, `.ucas` and `.utoc` hold content: leave them closed |
| Godot, GameMaker | `open_binary`, then `inspect_artifact` with `detail: "summary"` for the inventory |
| Custom engine | `open_binary` on the executable, then `inspect_macho` (or the PE/ELF import tools) for linked libraries, then `search_strings` for library names. Call `close_binary` when done |

For a hard feature, type and method names are normally enough to see how it is organized (for example, separate types for a sync queue and conflict handling). Search names for the feature, note the structure in your own words, and design your own version. Do not decompile to copy an implementation.

Encrypted or unreadable metadata, or an App Store executable that is still encrypted: stop. Do not look for a way around it.

## Websites, web apps and browser games

1. `scout web "<url>"` reads the page's scripts, including ones named for later loading, and names known libraries. This often settles the stack. You can also pass it the address of a single script.
2. `capture_browser_scenario` shows what the running page really loads. REA starts and stops its own browser with an empty profile. Pass `browser: {"mode":"launch","executable_path":"<path to Chrome>"}`, `start_url: {"url":"<url>"}`, one `wait_for_timeout` action of about 6000 ms, `capture: {"events":["network"]}` and `detail: "summary"`. Then page the network list with `inspect_analysis_view` and view `{"kind":"browser-scenario","collection":"transactions","offset":0,"limit":50}` to see scripts, WebAssembly, models and sockets. Pass interesting script addresses back to `scout web`.
3. `analyze_web_bundle` needs a debugging endpoint and often reaches its limits on large minified sites. Use it only if the steps above leave a hard feature unexplained, raise `analysis_timeout_ms` to 150000, and read `unknowns`: a script that hit a limit was not analyzed, so an empty list does not mean nothing is there.

The interesting code is often loaded after a sign-in, inside an editor, or when a match starts, so a home page can hide it. A marketing site is often built with different technology from the app. Say which page you looked at instead of guessing.

Look only at what the page loads by itself. Do not call its private endpoints, sign in, or join matches.

## Reading the results

- A library present in the files is **observed** as shipped, not as used. Check the path: a mark deep inside a bundled helper tool describes that tool, not the app.
- Some libraries are only for ads, analytics, updates or crash reports. Leave them out unless the user needs them.
- If a key library is open source, study its repository. It teaches more than the product does.
