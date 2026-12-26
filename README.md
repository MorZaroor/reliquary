# Reliquary

Personal Path of Exile 2 desktop app. It keeps a local copy of your stash and inventory, prices items, and saves build guides on this machine. It does not click, type, or move anything in the game.

## What it does

**Vault.** Scan the stash that is open in game. Reliquary stores that copy, shows what changed, and prices the items you select. Currency and simple uniques use poe.ninja. Tablets, rares, and anything whose lines change the price use the official trade site, at the pace you pick in Settings. Currency, rune, fragment, and tablet pages use the same slot layout as the game. Default stash tabs are read as well as premium tabs.

**Inventory.** Watch the bag while you are mapping, and turn that watch off from the inventory page. Identified items are priced on their own. Currency is shown and never priced. Items under the chaos amount you set are marked so cheap drops stand out. Force check reads the bag immediately.

**Guides.** Paste a Mobalytics PoE 2 build link, including a profile link. The guide is saved on this machine: gear in the in-game slot layout, skill gems, a zoomable passive tree with the current ascendancy art, and the atlas tree. Atlas choice nodes show the option the guide picked. Refresh keeps the previous copy, and Diff lists what changed. Save to game writes the variant you are looking at into Path of Exile 2's build folder.

**Economy.** Browse poe.ninja prices for the league chosen in the app. Categories stay on the side, including All categories. Refresh saves one category, and Refresh all saves every category one request at a time. Hover an item for its in-game text.

Live search is still unfinished.

## Defaults

| Action | Hotkey |
| --- | --- |
| Scan the open stash | Ctrl+Alt+R |
| Show or hide Reliquary | Ctrl+Alt+V |
| Price the selection | Ctrl+Alt+P |
| Hide Reliquary | Ctrl+Alt+H |

The trade session is stored in the OS keyring (`secret-tool` on SteamOS, Keychain on macOS). It is not written into the stash database. If the keyring is missing, the session stays in memory until you quit.

## Run

```bash
npm install
npm test
npm run dev
```

On macOS this opens a sample stash so the ledger can be used before a Linux scanner is attached. On SteamOS it looks for the game.

## SteamOS

Desktop Mode only. The Linux release includes the read-only scanner. To build it yourself:

```bash
cd native/reader
gcc -O2 -Wall -Wextra -std=c11 -o reliquary-reader reader.c
```

The scanner uses `process_vm_readv`. It never writes to the game. If attach is denied:

```bash
cat /proc/sys/kernel/yama/ptrace_scope
```

`1` means a process may only read its own children. Only if the scanner reports that read-only attach was denied, relax that restriction for your user, for example:

```bash
sudo sysctl kernel.yama.ptrace_scope=0
```

SteamOS can reset that on update. If the game is not running, use **Preview with sample stash**.

Install `libsecret-tools` if Settings says the keyring is unavailable and you want the trade login to survive a restart.
