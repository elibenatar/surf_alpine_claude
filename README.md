# Surf Alpine

A multiplayer downhill snowboard race for the browser. Eight riders, procedurally generated mountains, item boxes, and a result that counts tricks as well as finishing place.

## Play

```bash
npm install
npm run dev
```

Open the printed address. **Create a lobby** gives you a five-character code and an invite link; friends open the link or type the code. **Ride solo with bots** needs no connection.

| | Keyboard | Gamepad |
|---|---|---|
| Steer, spin in the air | A D or arrows | Left stick |
| Tuck / front flip, brake / back flip | W / S | Stick up / down |
| Jump (hold to load, release) | Space | A |
| Boost | Shift | RT |
| Grab in the air | J K L | X Y B |
| Use item (hold W to throw ahead, S to throw behind) | E | LB |
| Look back, reset, menu | C, R, Esc | Stick click, View, Menu |

Tuck just before GO for a launch boost. To grind, ride up the small ramp at the start of a rail, or jump anywhere beside one: you are drawn onto it. Glowing arrows mark the way in. Steer on the rail to slide, jump to hop, or steer and jump to leave.

Landed tricks fill the boost meter and add to your final score.

## Items

| Item | Effect | Counter |
|---|---|---|
| Green snowball | Rolls straight, ricochets off trees and rocks; a near-perfect aim is nudged onto its target | Dodge, or drop something behind you |
| Red snowball | Rolls after the rider ahead of you, whose name turns red | A dropped item, or cut behind a tree |
| Blue snowball | Hunts the leader | Be mid-trick worth 280+ points when it drops |
| Cocoa, triple cocoa | Speed burst | |
| Ice shield | Blocks one hit | |
| Ice patch, fake box | Traps dropped behind you, or lobbed ahead | Jump them, or read them |
| Blizzard | Blinds everyone ahead of you | |
| Avalanche | Chases the pack down the hill | Outrun it or get airborne |
| Yeti | Fast, unstoppable, knocks riders over | Stay out of its way |

Better items go to riders further back.

## Mountains

Bluebird Alps, Hokkaido Powder, Blue Glacier, Red Rock Dusk, Ember Caldera and Aurora Night Park. Each has its own rules for terrain, park features and weather. The same mountain and seed always build the same course, so a good one can be shared by its number.

## Hosting it for friends

The game is static files, and `.github/workflows/pages.yml` puts them on GitHub Pages every time `main` changes. It needs one setting, once: in the repository's **Settings → Pages**, set **Source** to **GitHub Actions**.

To use another host, `npm run build` writes `dist/`, which works on any static host that serves over HTTPS.

- The host's browser runs the race. If the host leaves, the race ends. If anyone else leaves, a bot takes their board.
- Browsers find each other through the free public [PeerJS](https://peerjs.com) broker, then talk directly over WebRTC. To run your own broker, use `npm run broker` and add `?broker=your-host:9000` to the address, or build with `VITE_PEER_BROKER` set.
- There is no relay (TURN) server. Some strict company, school or mobile networks block direct connections, and players there will not be able to join.

## Code

- `src/sim`: course generator, rider physics, tricks, items, bots and race director. No rendering code.
- `src/net`: lobby and race messages over WebRTC.
- `src/render`: terrain, sky, forest, riders, particles and post-processing. Every model and texture is generated in code.
- `src/audio`: synthesised sound effects.
- `src/ui`, `src/game.ts`: menus, HUD, and the loop that joins it all together.

```bash
npm test
npm run typecheck
npm run build
```
