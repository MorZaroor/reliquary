# Reliquary

Personal Path of Exile 2 stash ledger. It keeps a local copy of your stash, shows what changed, and prices the items you select. It does not click, type, or move anything in the game.

## Defaults

| Action | Hotkey |
| --- | --- |
| Scan the open stash | Ctrl+Alt+R |
| Show or hide Reliquary | Ctrl+Alt+V |
| Price the selection | Ctrl+Alt+P |
| Hide Reliquary | Ctrl+Alt+H |

Currency and simple uniques use poe.ninja. Tablets, rares, and anything whose lines change the price use the official trade site, slowly, using the pace you pick in Settings.

The trade session is stored in the OS keyring (`secret-tool` on SteamOS, Keychain on macOS). It is not written into the stash database. If the keyring is missing, the session stays in memory until you quit.

## Run

```bash
npm install
npm test
npm run dev
```

On macOS this opens a sample stash so the ledger can be used before a Linux scanner is attached. On SteamOS it looks for the game.

## SteamOS

Desktop Mode only. Build the read-only scanner on the Steam Machine:

```bash
cd native/reader
gcc -O2 -Wall -Wextra -std=c11 -o reliquary-reader reader.c
```

The scanner uses `process_vm_readv`. It never writes to the game. If attach is denied:

```bash
cat /proc/sys/kernel/yama/ptrace_scope
```

`1` means a process may only read its own children. Run the scanner first. Only if it reports that read-only attach was denied, relax that restriction for your user, for example:

```bash
sudo sysctl kernel.yama.ptrace_scope=0
```

SteamOS can reset that on update. A successful attach currently reports the game process and stops there: item layouts still have to be calibrated for your exact client build. Until that pack exists, use **Preview with sample stash**. Nothing in game is clicked either way.

Install `libsecret-tools` if Settings says the keyring is unavailable and you want the trade login to survive a restart.
