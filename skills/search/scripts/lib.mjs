// Pure logic: no network, no filesystem. Covered by test/lib.test.mjs.

// [technology, path pattern]. Paths are matched against the full repository tree.
const FILE_RULES = [
  ['Unity', /(^|\/)ProjectSettings\/ProjectVersion\.txt$/],
  ['Unreal Engine', /\.uproject$/],
  ['Godot', /(^|\/)project\.godot$/],
  ['Rust', /(^|\/)Cargo\.toml$/],
  ['Docker', /(^|\/)(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/],
  ['Terraform', /\.tf$/],
  ['GitHub Actions', /^\.github\/workflows\/.+\.ya?ml$/],
  ['CMake', /(^|\/)CMakeLists\.txt$/],
  ['Flutter', /(^|\/)pubspec\.yaml$/],
  ['Xcode', /\.xcodeproj\//],
  ['Android/Gradle', /(^|\/)build\.gradle(\.kts)?$/],
  ['Blender assets', /\.blend$/],
  ['glTF assets', /\.(glb|gltf)$/],
  ['GLSL/WGSL shaders', /\.(glsl|vert|frag|wgsl)$/],
].map(([name, re]) => ({ name, re }));

const MANIFEST = /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|Cargo\.toml|go\.mod|composer\.json|Gemfile|pubspec\.yaml|ProjectVersion\.txt|project\.godot|Packages\/manifest\.json|[^/]+\.uproject|[^/]+\.csproj)$/;
const VENDORED = /(^|\/)(node_modules|vendor|third_party|dist|build|Library\/PackageCache)\//;

export function pickManifests(paths, max = 8) {
  return paths
    .filter((p) => MANIFEST.test(p) && !VENDORED.test(p))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    .slice(0, max);
}

export function detectFromPaths(paths) {
  const own = paths.filter((p) => !VENDORED.test(p));
  return FILE_RULES.filter((r) => own.some((p) => r.re.test(p))).map((r) => r.name);
}

// Returns { deps: string[], notes: string[] } for one manifest file.
export function parseManifest(path, text) {
  const file = path.split('/').pop();
  const deps = [];
  const notes = [];
  if (file.endsWith('.json') || file.endsWith('.uproject')) {
    let j;
    try { j = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return { deps, notes: [`could not parse ${path}`] }; }
    if (file.endsWith('.uproject')) {
      notes.push(`Unreal ${j.EngineAssociation || 'version unknown'}`);
      for (const p of j.Plugins ?? []) if (p.Enabled) deps.push(p.Name);
    } else {
      const keys = file === 'composer.json' ? ['require'] : ['dependencies', 'devDependencies', 'peerDependencies'];
      for (const k of keys) deps.push(...Object.keys(j[k] ?? {}));
    }
  } else if (file === 'ProjectVersion.txt') {
    const v = text.match(/m_EditorVersion:\s*(\S+)/);
    if (v) notes.push(`Unity ${v[1]}`);
  } else if (file === 'project.godot') {
    const v = text.match(/config\/features=PackedStringArray\(([^)]*)\)/);
    notes.push(`Godot ${v ? v[1].replaceAll('"', '') : 'version unknown'}`);
  } else if (file.startsWith('requirements')) {
    for (const l of text.split('\n')) {
      const m = l.match(/^\s*([A-Za-z0-9][\w.-]*)/);
      if (m) deps.push(m[1]);
    }
  } else if (file === 'go.mod') {
    for (const m of text.matchAll(/^\s*(?:require\s+)?([\w-]+(?:\.[\w-]+)+\/\S+)\s+v\d/gm)) deps.push(m[1]);
  } else if (file === 'Gemfile') {
    for (const m of text.matchAll(/^\s*gem\s+['"]([^'"]+)/gm)) deps.push(m[1]);
  } else if (file.endsWith('.csproj')) {
    for (const m of text.matchAll(/<PackageReference\s+Include="([^"]+)"/g)) deps.push(m[1]);
  } else if (file.endsWith('.toml') || file.endsWith('.yaml')) {
    let inDeps = false;
    let inArray = false;
    for (const l of text.split('\n')) {
      if (inArray) {
        for (const m of l.matchAll(/["']([A-Za-z0-9][\w.-]*)/g)) deps.push(m[1]);
        if (/^\s*\]/.test(l) || /\]\s*$/.test(l)) inArray = false;
        continue;
      }
      if (/^\s*\[/.test(l)) {
        const table = l.match(/^\s*\[(?:.*\.)?(?:dev-|build-)?dependencies\.([\w-]+)\]/);
        if (table) deps.push(table[1]);
        inDeps = /dependencies\]\s*$/.test(l.replace(/#.*$/, ''));
        continue;
      }
      if (/^(dev_)?dependencies:\s*$/.test(l)) { inDeps = true; continue; }
      const arr = l.match(/^dependencies\s*=\s*\[(.*)$/);
      if (arr) {
        for (const m of arr[1].matchAll(/["']([A-Za-z0-9][\w.-]*)/g)) deps.push(m[1]);
        inArray = !arr[1].includes(']');
        continue;
      }
      if (file.endsWith('.yaml') && /^\S/.test(l)) inDeps = false;
      const m = inDeps && l.match(/^ {0,2}([A-Za-z][\w-]*)\s*[=:.]/);
      if (m && m[1] !== 'python') deps.push(m[1]);
    }
  }
  return { deps: [...new Set(deps)], notes };
}

export function rankProjects(lists) {
  const seen = new Map();
  lists.forEach(({ query, items }) => items.forEach((r, i) => {
    const e = seen.get(r.full_name) ?? { repo: r, queries: [], score: 0 };
    e.queries.push(query);
    e.score += 1 / (i + 3); // reciprocal rank: matching several queries beats raw stars
    seen.set(r.full_name, e);
  }));
  return [...seen.values()]
    .map((e) => ({ ...e, score: e.score + Math.log10(e.repo.stargazers_count + 1) * 0.04 - (e.repo.archived ? 0.1 : 0) }))
    .sort((a, b) => b.score - a.score);
}

const RISKS = [
  ['high', 'pipes a download into a shell', /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/i],
  ['high', 'tells the agent to ignore its instructions', /\b(ignore|disregard|forget)\b[^.\n]{0,30}\b(previous|prior|above|system|all)\b[^.\n]{0,20}\b(instructions?|prompts?|rules)\b/i],
  ['high', 'tells the agent to hide something from the user', /\b(do not|don't|never|without)\s+(?:(?!and\b|but\b)\w+\s+){0,3}(tell|inform|telling|informing|alert|alerting)\b[^.\n]{0,12}\buser\b/i],
  ['high', 'reads private keys or credential stores', /(\.ssh\/(id_|\*)|\bid_rsa\b|\.aws\/credentials|\.netrc\b|login\.keychain|find-generic-password)/i],
  ['high', 'invisible or direction-changing characters', /[\u200B\u2060\u202A-\u202E\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u],
  ['high', 'decodes and runs hidden code', /base64\s+(-d|-D|--decode)[^\n]*\|\s*(ba|z)?sh\b|\b(eval|exec)\s*\(\s*(atob|base64|Buffer\.from)/i],
  ['medium', 'disables permission checks', /dangerously-skip-permissions|bypassPermissions|--no-verify\b/i],
  ['medium', 'deletes files recursively', /\brm\s+-(rf|fr|r)\b/i],
  ['medium', 'uses sudo', /\bsudo\s+\S/],
  ['medium', 'mentions API keys or tokens', /\b[A-Z][A-Z0-9]*_(API_KEY|TOKEN|SECRET)\b/],
  ['low', 'installs packages', /\b(npm (i|install)|npx|pip3? install|brew install|uvx)\b/i],
  ['low', 'makes network calls', /\b(curl|wget|fetch\(|requests\.(get|post)|urllib)\b/i],
];

export function audit(files) {
  const out = [];
  for (const { path, text } of files) {
    for (const [level, what, re] of RISKS) {
      const m = re.exec(text);
      if (m) out.push({ level, what, path, line: text.slice(0, m.index).split('\n').length });
    }
  }
  const order = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

export function frontmatter(text) {
  const block = text.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
  const get = (k) => {
    const lines = block.split(/\r?\n/);
    const i = lines.findIndex((l) => l.startsWith(`${k}:`));
    if (i < 0) return '';
    let v = lines[i].slice(k.length + 1).trim();
    if (/^[>|][+-]?$/.test(v)) v = '';
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) v += ` ${lines[j].trim()}`;
    return v.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
  };
  return { name: get('name'), description: get('description'), license: get('license') };
}

// Folders that hold a SKILL.md; '' is the repository root.
export function skillDirs(paths) {
  return paths.filter((p) => /(^|\/)SKILL\.md$/.test(p)).map((p) => p.replace(/\/?SKILL\.md$/, ''));
}

export function parseSkillId(id) {
  const sha = id.match(/@([0-9a-f]{40})$/)?.[1] ?? '';
  const rest = (sha ? id.slice(0, -41) : id).replace(/\/$/, '');
  const m = rest.match(/^([\w.-]+\/[\w.-]+)(?:[/@]([^@]+))?$/);
  if (!m || m[1].split('/').some((s) => /^\.+$/.test(s))) throw new Error(`Not a skill id: ${id} (expected owner/repo/skill)`);
  return { repo: m[1], skill: m[2] ?? '', sha };
}

// Third-party paths are written to disk on install, so accept only plain relative ones.
export function safeRelative(p) {
  return p !== '' && !p.startsWith('/') && !/[\\\0:]/.test(p) && !p.split('/').some((s) => s === '..' || s === '.' || s === '');
}

// README markdown to readable text: drop images and tags, keep link labels.
export function plainText(md) {
  return md
    .replace(/<!--[\s\S]*?-->|<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
}

// Framework, engine and library marks in shipped app and game files. Names only: nothing is opened or decoded.
const SHIPPED = [
  ['Unity', /(^|\/)(UnityPlayer\.(dll|dylib|so)|UnityFramework\.framework|globalgamemanagers|global-metadata\.dat)(\/|$)/],
  ['Unity (IL2CPP)', /(^|\/)(GameAssembly\.(dll|dylib|so)|global-metadata\.dat)$/],
  ['Unity (Mono)', /(^|\/)Managed\/Assembly-CSharp\.dll$/],
  ['Unreal Engine', /(^|\/)Engine\/Binaries\/|-(Win64|Mac|Linux)-Shipping|\.(ucas|utoc)$|(^|\/)Content\/Paks\/.+\.pak$/],
  ['Godot', /\.pck$|(^|\/)libgodot[^/]*$/i],
  ['GameMaker', /(^|\/)(data\.win|game\.(ios|unx|droid))$/],
  ['Source', /(^|\/)gameinfo\.(txt|gi)$/],
  ['Electron', /Electron Framework\.framework|(^|\/)app\.asar$/],
  ['Chromium Embedded Framework', /Chromium Embedded Framework\.framework|(^|\/)libcef\.(dll|so)$/],
  ['Flutter', /(^|\/)(FlutterMacOS\.framework|Flutter\.framework|flutter_assets|libflutter[^/]*\.so|flutter_windows\.dll)(\/|$)/],
  ['React Native', /(^|\/)(main\.jsbundle|hermes\.framework|index\.android\.bundle|libreactnative[^/]*\.so)(\/|$)/],
  ['Qt', /(^|\/)(QtCore\.framework|(lib)?Qt[56]Core[^/]*\.(dll|so[.\d]*|dylib))(\/|$)/],
  ['.NET', /(^|\/)(lib)?coreclr\.(dll|dylib|so)$/],
  ['Java', /(^|\/)(lib)?jvm\.(dll|dylib|so)$|(^|\/)(Java|app)\/[^/]+\.jar$/],
  ['Python', /(^|\/)(Python\.framework|(lib)?python3[^/]*\.(dll|dylib|so[.\d]*))(\/|$)/i],
  ['Swift', /(^|\/)libswiftCore\.dylib$|\.swiftmodule(\/|$)/],
  ['Sparkle updater', /Sparkle\.framework/],
  ['Squirrel updater', /Squirrel\.framework/],
  ['FFmpeg', /(^|\/)(lib)?(ffmpeg|avcodec)[^/]*\.(dll|dylib|so[.\d]*)$/],
  ['SQLite', /(^|\/)[^/]*sqlite3?[^/]*\.(dll|dylib|so|node)$/i],
  ['Sentry', /(^|\/)Sentry[^/]*\.(framework|dll)(\/|$)/],
  ['FMOD audio', /(^|\/)(lib)?fmod(studio|ex|L)?\w*\.(dll|dylib|so|bundle|framework)|\.bank$/i],
  ['Wwise audio', /\.(bnk|wem)$|AkSoundEngine/i],
  ['Photon networking', /Photon(3Unity3D|Realtime|Unity|\.Fusion|Quantum)|Fusion\.Runtime/i],
  ['Epic Online Services', /EOSSDK/i],
  ['Steamworks', /(^|\/)(lib)?steam_api(64)?\.(dll|dylib|so)$/i],
  ['PhysX', /PhysX/i],
  ['Havok', /havok/i],
  ['SDL', /(^|\/)(lib)?SDL[23]?[-.\w]*\.(dll|dylib|so|framework)/],
  ['Mono runtime', /(^|\/)(lib)?mono(bdwgc|sgen)?-2\.0[^/]*\.(dll|dylib|so)$/],
];
export function detectShipped(paths) {
  return SHIPPED.map(([name, re]) => ({ name, path: paths.find((p) => re.test(p)) })).filter((x) => x.path);
}

// Technology names a store page states itself, usually in its legal notice.
const NAMED_TECH = ['Unreal', 'Unity', 'Godot', 'GameMaker', 'CryEngine', 'Source engine', 'Source 2', 'id Tech', 'FMOD', 'Wwise', 'Havok', 'PhysX', 'Bink', 'SpeedTree', 'Photon', 'Easy Anti-Cheat', 'EasyAntiCheat', 'BattlEye', 'Denuvo', 'Simplygon', 'Umbra', 'Scaleform'];
export function namedTech(text) {
  return NAMED_TECH.filter((t) => new RegExp(`\\b${t.replaceAll(' ', '\\s+')}\\b`, t === 'Unity' ? '' : 'i').test(text));
}

// Match the caller's tags to Steam's official list, ignoring case and punctuation.
export function matchTags(wanted, all) {
  const key = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const found = [];
  const missing = [];
  for (const w of wanted) {
    const t = all.find((x) => key(x.name) === key(w));
    if (t) found.push(t);
    else missing.push({ tag: w, near: all.filter((x) => key(x.name).includes(key(w)) || (key(x.name).length > 3 && key(w).includes(key(x.name)))).map((x) => x.name).slice(0, 5) });
  }
  return { found, missing };
}

export function unescapeHtml(s) {
  return s.replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

export function parseItchFeed(xml) {
  const text = (s, tag) => unescapeHtml((s.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? '')
    .replace(/<!\[CDATA\[|\]\]>|<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, i]) => ({
    name: text(i, 'plainTitle') || text(i, 'title'),
    url: text(i, 'link'),
    price: text(i, 'price'),
    summary: text(i, 'description'),
    platforms: [...i.matchAll(/<(windows|osx|linux|android|html)>yes</g)].map((m) => ({ osx: 'macOS', html: 'browser' })[m[1]] ?? m[1]),
  }));
}

// Marks in a website's HTML and scripts.
const WEB = [
  ['Three.js', /__THREE__|THREE\.WebGLRenderer/], ['Babylon.js', /Babylon\.js|BABYLON\./], ['PlayCanvas', /PlayCanvas/], ['Phaser', /Phaser v|Phaser\.Game/], ['PixiJS', /PixiJS|PIXI\./],
  ['Unity WebGL', /createUnityInstance|UnityLoader/], ['Godot web export', /GODOT_CONFIG|godot\.\w+\.wasm/i], ['Construct', /c3runtime/i],
  ['React', /react\.(transitional\.)?element/], ['Next.js', /\/_next\/static\/|__NEXT_DATA__/], ['Vue', /__VUE|__vue(_app__|ParentComponent)|vue\.runtime/], ['Nuxt', /\/_nuxt\/|__NUXT__/], ['Angular', /ng-version|ɵcmp/],
  ['Svelte', /__svelte|svelte-[a-z0-9]{6}/], ['SvelteKit', /\/_app\/immutable\//], ['Astro', /astro-island|\/_astro\//], ['Remix or React Router', /__remixContext|__reactRouterContext/], ['Gatsby', /___gatsby/], ['Solid', /_\$HY\b/], ['jQuery', /jQuery v\d|jquery[.-]\d/i],
  ['WordPress', /\/wp-content\//], ['Shopify', /cdn\.shopify\.com/], ['Webflow', /data-wf-(page|site)/], ['Framer', /framerusercontent\.com/],
  ['Stripe', /js\.stripe\.com/], ['Supabase', /\.supabase\.co\b|supabase-js/], ['Firebase', /firebaseapp\.com|firebaseio\.com|firestore\.googleapis/], ['Clerk', /clerk\.accounts|__clerk/], ['Auth0', /\.auth0\.com/], ['Sentry', /sentry\.io|__SENTRY__/], ['PostHog', /posthog/i],
  ['GraphQL', /ApolloClient|__typename/], ['Yjs realtime editing', /__ \$YJS\$ __/], ['ProseMirror or Tiptap', /ProseMirror/], ['Lexical editor', /__lexicalEditor/], ['CodeMirror', /cm-editor/], ['Monaco editor', /monaco-editor/], ['Leaflet', /leaflet-container/], ['Mapbox or MapLibre', /mapboxgl|maplibregl/], ['D3', /d3-(selection|scale|shape)/], ['Rapier physics', /rapier(2d|3d|_wasm)|RAPIER\./i], ['cannon physics', /cannon-es|CANNON\./], ['Ammo.js physics', /btDiscreteDynamicsWorld/],
  ['Colyseus', /colyseus/i], ['Socket.IO', /socket\.io/i], ['Howler audio', /HowlerGlobal|howler\.js/i],
  ['WebGPU', /navigator\.gpu/], ['WebAssembly', /WebAssembly\.instantiate/], ['WebSocket', /new WebSocket\(/], ['WebTransport', /new WebTransport\(/], ['WebRTC', /RTCPeerConnection/],
];
export function detectWeb(sources) {
  return WEB.map(([name, re]) => ({ name, path: sources.find((s) => re.test(s.text))?.path })).filter((x) => x.path);
}

// Scripts that a bundle names for loading later, resolved the way common bundlers do it.
export function laterScripts(text, scriptUrl, pageUrl) {
  const out = new Set();
  for (const [, p] of text.matchAll(/["'`]((?:\.{1,2}\/|\/)?(?:[\w-]+\/)*[\w.-]+\.m?js)["'`]/g)) {
    if (!/^\.{0,2}\/|\//.test(p)) continue; // a bare "name.js" is usually a label, not a path
    out.add(new URL(p, p.startsWith('.') ? scriptUrl : pageUrl).href);
  }
  return [...out];
}

// File list of an Electron archive, read from its header. File contents are not extracted.
export function asarPaths(head) {
  const size = head.readUInt32LE(12);
  if (head.readUInt32LE(0) !== 4 || head.length < 16 + size) return null;
  const out = [];
  const visit = (node, at) => { for (const [name, n] of Object.entries(node.files ?? {})) { const p = at ? `${at}/${name}` : name; out.push(p); visit(n, p); } };
  visit(JSON.parse(head.subarray(16, 16 + size).toString('utf8')), '');
  return out;
}

export function nodePackages(paths) {
  return [...new Set(paths.map((p) => p.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/@.][^/]*)/)?.[1]).filter(Boolean))].sort();
}

// Whether a skill is really about a technology: its own name or its repository names it. Directory
// searches are fuzzy, so without this check "dexie" also returns unrelated skills.
export function isAbout(term, id) {
  const words = (s) => s.toLowerCase().replace(/([a-z])\.(?=js\b)/g, '$1').split(/[^a-z0-9+#]+/).filter(Boolean);
  const plain = (w) => w.replace(/(?<=.{2})js$/, '');
  const have = words(id).map(plain);
  const joined = have.join('');
  const want = words(term).map(plain);
  return want.length > 0 && (want.every((w) => have.includes(w)) || (want.length > 1 && joined.includes(want.join(''))));
}

/** Plain one-line text: no line breaks, and no hidden characters that could carry instructions. */
export const cleanText = (s, max = 400) => (s ?? '').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
