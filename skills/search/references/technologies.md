# Listing every technology

Detection sees only part of a product: a website's scripts show the front end, and a game's files show the engine. Fill in the rest by inference, so that every layer of the user's project has a technology and every technology has a skill.

## 1. Go through every layer

Write one line for each layer the project needs. Leave out a layer only if the project truly has none.

| Project | Layers |
|---|---|
| Website or web app | language, UI framework, styling, components, state, routing, forms and validation, data fetching, animation, charts or media, API or server framework, database, database access, sign-in, file storage, payments, email and notifications, realtime, search, background jobs, offline use, hosting, monitoring, testing, accessibility |
| Mobile app | language, UI toolkit, navigation, state, local storage, sync, networking, sign-in, push notifications, purchases, device features (camera, location, health), widgets, server side, testing, store release |
| Desktop app | language, UI toolkit or shell, windowing, local storage, system integration, updates, packaging and signing, testing |
| Game | engine, language, rendering and shaders, physics, player controller, camera, animation, AI, level design, UI, audio, input, networking and netcode, server hosting, saving, 3D and 2D assets, performance, testing |
| Command-line tool or library | language, argument parsing, input and output formats, configuration, errors and logs, packaging, publishing, documentation, testing, continuous integration |
| Browser extension, plugin or bot | host platform API, language, UI, storage, permissions, messaging, server side, store release, testing |
| AI, data or automation | language, model provider, prompts and tools, retrieval, data pipeline, storage, evaluation, scheduling, API, hosting, monitoring |

## 2. Fill each line, best evidence first

1. **Observed:** found in files, scripts or REA.
2. **Stated:** by the developer, in job posts, documentation, talks or open source notices.
3. **Likely:** inferred from something specific. Name the clue.
4. **Assumed:** no clue at all, so the usual choice for this kind of product. Say so.

Never leave a line empty, and never present a likely or assumed technology as a fact about the product.

Clues that support **likely**:

- **Companions.** Next.js suggests React, a Node server and often Vercel. Firebase in the scripts suggests its sign-in, database and functions. Prisma suggests a SQL database. SwiftUI suggests SwiftData or CloudKit. Unity with Photon suggests hosted realtime rooms.
- **Behavior.** Edits by several people at once need realtime sync. Working on a plane needs local storage and a service worker. Shots that hit despite delay need prediction and lag compensation. A subscription needs billing, and in a phone app the store's purchase system.
- **Traces.** Response headers, cookie names, address patterns, file extensions, icon and shader formats, the permissions an app asks for, and the size of the download.
- **Relatives.** The same developer's other products, and open source projects that do the same job.
- **Limits.** The platform, the release year and the team's size rule many options out.

If two options are equally likely, list both and choose for the user's project on its own merits.

## 3. Choose the user's stack

Decide the technology for every layer of **the user's** project. A product's likely choice is a hint, not an instruction: prefer what fits the size of this build, is maintained, and can be run and tested here. Drop layers the first version does not need, and list them under "later".

Carry a table forward: layer, technology chosen, evidence (observed, stated, likely, assumed), where it came from.
