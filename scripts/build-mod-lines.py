#!/usr/bin/env python3
"""Build native/reader/mod_lines.dat from the Path of Exile 2 modifier table.

poe2db's modifier pages (https://poe2db.tw/us/Modifiers) list every item type,
but the HTML does not include the internal mod id the memory reader sees
(BeltImplicitIncreasedStunThreshold1 and the rest). Those ids, and the English
lines, live in the game data those pages are rendered from. ExileData publishes
that table. This script turns it into the file the scanner looks up.
"""

from __future__ import annotations

import json
import struct
import sys
import urllib.request
from pathlib import Path

PATCH = "0.5.5.10"
ROOT = Path(__file__).resolve().parents[1]
CACHE = Path("/tmp/exiledata")
OUT = ROOT / "native" / "reader" / "mod_lines.dat"
NAMES_OUT = ROOT / "native" / "reader" / "mod_names.dat"
BASE = f"https://data.exiledata.dev/poe2/{PATCH}"

TRANSLATION_FILES = [
    "stat_translations/stat_descriptions.json",
    "stat_translations/advanced_mod_stat_descriptions.json",
    "stat_translations/map_stat_descriptions.json",
    "stat_translations/endgame_map_stat_descriptions.json",
    "stat_translations/tablet_stat_descriptions.json",
    "stat_translations/atlas_stat_descriptions.json",
    "stat_translations/sanctum_relic_stat_descriptions.json",
    "stat_translations/expedition_relic_stat_descriptions.json",
    "stat_translations/chest_stat_descriptions.json",
    "stat_translations/gem_stat_descriptions.json",
    "stat_translations/utility_flask_buff_stat_descriptions.json",
]

HANDLERS = {
    "": 0,
    "negate": 1,
    "per_minute_to_per_second": 2,
    "per_minute_to_per_second_0dp": 3,
    "per_minute_to_per_second_1dp": 4,
    "per_minute_to_per_second_2dp": 5,
    "per_minute_to_per_second_2dp_if_required": 6,
    "milliseconds_to_seconds": 7,
    "milliseconds_to_seconds_0dp": 8,
    "milliseconds_to_seconds_1dp": 9,
    "milliseconds_to_seconds_2dp": 10,
    "milliseconds_to_seconds_2dp_if_required": 11,
    "divide_by_one_hundred": 12,
    "divide_by_one_hundred_1dp": 13,
    "divide_by_one_hundred_2dp": 14,
    "divide_by_one_hundred_2dp_if_required": 15,
    "divide_by_one_hundred_and_negate": 16,
    "divide_by_ten_0dp": 17,
    "divide_by_ten_1dp": 18,
    "divide_by_ten_1dp_if_required": 19,
    "double": 20,
    "negate_and_double": 21,
    "times_twenty": 22,
    "deciseconds_to_seconds": 23,
    "divide_by_two_0dp": 24,
    "divide_by_five": 25,
    "divide_by_fifty": 26,
    "divide_by_fifteen_0dp": 27,
    "add_one": 28,
    "subtract_one": 29,
    "plus_two_hundred": 30,
    "specific_skill": 31,
    "passive_hash": 32,
    "mod_value_to_item_class": 33,
    "tempest_mod_text": 34,
    "passive_keystone_index": 35,
    "ultimatum_wager_type_hash": 36,
    "mages_legacy_index": 37,
    "tree_expansion_jewel_passive": 38,
}

# handler code, roll value -> the name the game shows instead of the number
NAMES: dict[tuple[int, int], str] = {}

INT_MIN = -2147483648
INT_MAX = 2147483647


def fetch(rel: str) -> Path:
    dest = CACHE / rel
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    url = f"{BASE}/{rel}"
    print(f"fetch {url}", file=sys.stderr)
    request = urllib.request.Request(url, headers={"User-Agent": "Reliquary/1.1 (personal stash ledger)"})
    with urllib.request.urlopen(request) as response:
        dest.write_bytes(response.read())
    return dest


def load_json(rel: str):
    return json.loads(fetch(rel).read_text())


def clean_text(text: str) -> str:
    out = []
    i = 0
    while i < len(text):
        if text[i] != "[":
            out.append(text[i])
            i += 1
            continue
        end = text.find("]", i + 1)
        if end < 0:
            out.append(text[i])
            i += 1
            continue
        inner = text[i + 1 : end]
        shown = inner.split("|", 1)[1] if "|" in inner else inner
        out.append(shown)
        i = end + 1
    return "".join(out).replace("\r", "").strip()


def load_translations() -> dict[tuple[str, ...], list[dict]]:
    index: dict[tuple[str, ...], list[dict]] = {}
    for rel in TRANSLATION_FILES:
        entries = load_json(rel)
        if isinstance(entries, dict):
            entries = entries.get("entries") or entries.get("translations") or []
        for entry in entries:
            ids = tuple(entry.get("ids") or [])
            if not ids or ids in index:
                continue
            index[ids] = entry.get("English") or []
    return index


def encode_variant(english: dict, mapping: list[int], stat_rows: list[dict]) -> tuple[list[dict], str] | None:
    text = clean_text(english.get("string") or "")
    if not text:
        return None
    conditions = english.get("condition") or []
    handlers = english.get("index_handlers") or []
    formats = english.get("format") or []
    specs = []
    baked: dict[int, str] = {}
    for index, roll in enumerate(mapping):
        cond = conditions[index] if index < len(conditions) and isinstance(conditions[index], dict) else {}
        handler_list = handlers[index] if index < len(handlers) and isinstance(handlers[index], list) else []
        handler_name = ""
        for name in handler_list:
            if name in HANDLERS and name:
                handler_name = name
                break
        fmt = formats[index] if index < len(formats) else "#"
        fmt_code = 1 if fmt == "+#" else 2 if fmt == "ignore" else 0
        handler = HANDLERS.get(handler_name, 0)
        # A fixed numeric stat is the mod's value. The instance often stores 0 for it.
        # A skill index or passive hash is also stored as 0 on the mod row, but the
        # instance roll is the real id, so those stay as lookups.
        if 0 <= roll < len(stat_rows) and handler < 31:
            row = stat_rows[roll]
            if row.get("min") == row.get("max") and row.get("min") not in (None, 0):
                number, places = apply_handler(int(row["min"]), handler)
                baked[index] = format_number(number, places, fmt_code == 1)
        specs.append(
            {
                "roll": 255 if roll < 0 else roll,
                "min": int(cond.get("min", INT_MIN)),
                "max": int(cond.get("max", INT_MAX)),
                "neg": 1 if cond.get("negated") else 0,
                "handler": handler,
                "format": fmt_code,
            }
        )
    for index, shown in baked.items():
        text = text.replace("{" + str(index) + "}", shown)
    return specs, text


def load_by_stat(translations: dict[tuple[str, ...], list[dict]]) -> dict[str, list[tuple[tuple[str, ...], list[dict]]]]:
    by_stat: dict[str, list[tuple[tuple[str, ...], list[dict]]]] = {}
    for key, english in translations.items():
        seen: set[str] = set()
        for stat in key:
            if stat in seen:
                continue
            seen.add(stat)
            by_stat.setdefault(stat, []).append((key, english))
    return by_stat


def groups_for(mod: dict, by_stat: dict[str, list[tuple[tuple[str, ...], list[dict]]]]) -> list[list[tuple[list[dict], str]]]:
    stat_rows = list(mod.get("stats") or [])
    stats = [row.get("id") or "" for row in stat_rows]
    groups: list[list[tuple[list[dict], str]]] = []
    unused = set(range(len(stats)))
    while unused:
        cursor = min(unused)
        best: tuple[int, int, list[int], list[dict], list[int]] | None = None
        for key, english in by_stat.get(stats[cursor], []):
            mapping: list[int] = []
            used: list[int] = []
            available = set(unused)
            for stat_id in key:
                found = next((index for index in sorted(available) if stats[index] == stat_id), None)
                if found is None:
                    mapping.append(-1)
                else:
                    mapping.append(found)
                    available.remove(found)
                    used.append(found)
            if cursor not in used:
                continue
            # Prefer the line that uses more of this mod's stats, then fewer implied zeroes.
            # The skill jewel stores the skill id before the level, while the line lists the level first.
            rank = (len(used), -len(key))
            if best is None or rank > (best[0], best[1]):
                best = (rank[0], rank[1], mapping, english, used)
        if best is None:
            unused.remove(cursor)
            continue
        _consumed, _width, mapping, english, used = best
        variants = []
        for entry in english:
            encoded = encode_variant(entry, mapping, stat_rows)
            if encoded:
                variants.append(encoded)
        if variants:
            groups.append(variants)
        for index in used:
            unused.discard(index)
        unused.discard(cursor)
    if groups:
        return groups
    text = clean_text(mod.get("text") or "")
    fallback = []
    for line in text.split("\n"):
        line = line.strip()
        if line:
            fallback.append([([], line)])
    return fallback


def apply_handler(value: int, handler: int) -> tuple[float, int]:
    """Return (number, decimal places). places 100+ means trim trailing zeros."""
    if handler == 1:
        return -value, 0
    if handler == 2:
        return value / 60, 102
    if handler == 3:
        return value / 60, 0
    if handler == 4:
        return value / 60, 1
    if handler == 5:
        return value / 60, 2
    if handler == 6:
        return value / 60, 102
    if handler == 7:
        return value / 1000, 102
    if handler == 8:
        return value / 1000, 0
    if handler == 9:
        return value / 1000, 1
    if handler == 10:
        return value / 1000, 2
    if handler == 11:
        return value / 1000, 102
    if handler == 12:
        return value / 100, 0
    if handler == 13:
        return value / 100, 1
    if handler == 14:
        return value / 100, 2
    if handler == 15:
        return value / 100, 102
    if handler == 16:
        return -value / 100, 0
    if handler == 17:
        return value / 10, 0
    if handler == 18:
        return value / 10, 1
    if handler == 19:
        return value / 10, 101
    if handler == 20:
        return value * 2, 0
    if handler == 21:
        return value * -2, 0
    if handler == 22:
        return value * 20, 0
    if handler == 23:
        return value / 10, 102
    if handler == 24:
        return value / 2, 0
    if handler == 25:
        return value / 5, 0
    if handler == 26:
        return value / 50, 0
    if handler == 27:
        return value / 15, 0
    if handler == 28:
        return value + 1, 0
    if handler == 29:
        return value - 1, 0
    if handler == 30:
        return value + 200, 0
    return float(value), 0


def format_number(value: float, places: int, signed: bool) -> str:
    trim = places >= 100
    digits = places - 100 if trim else places
    if digits <= 0:
        shown = str(int(round(value)))
    else:
        shown = f"{value:.{digits}f}"
        if trim:
            shown = shown.rstrip("0").rstrip(".")
    if signed and not shown.startswith("-"):
        shown = "+" + shown
    return shown


def render_variant(specs: list[dict], text: str, rolls: list[int]) -> str | None:
    numbers: list[str] = []
    for spec in specs:
        roll = spec["roll"]
        if roll == 255:
            value = 0
        elif roll < 0 or roll >= len(rolls):
            return None
        else:
            value = rolls[roll]
        ok = spec["min"] <= value <= spec["max"]
        if spec["neg"]:
            ok = not ok
        if not ok:
            return None
        if spec["handler"] >= 31:
            numbers.append(NAMES.get((spec["handler"], value), str(value)))
            continue
        number, places = apply_handler(value, spec["handler"])
        numbers.append("" if spec["format"] == 2 else format_number(number, places, spec["format"] == 1))
    rendered = text
    for index, number in enumerate(numbers):
        rendered = rendered.replace("{" + str(index) + "}", number)
    return rendered


def render(groups: list[list[tuple[list[dict], str]]], rolls: list[int]) -> list[str]:
    lines = []
    for variants in groups:
        for specs, text in variants:
            rendered = render_variant(specs, text, rolls)
            if rendered is None:
                continue
            for line in rendered.split("\n"):
                line = line.strip()
                if line:
                    lines.append(line)
            break
    return lines


def pack_mod(groups: list[list[tuple[list[dict], str]]]) -> bytes:
    out = bytearray()
    out.append(min(len(groups), 255))
    for variants in groups[:255]:
        out.append(min(len(variants), 255))
        for specs, text in variants[:255]:
            encoded = text.encode("utf-8")
            if len(encoded) > 65535:
                encoded = encoded[:65535]
            out.append(min(len(specs), 255))
            for spec in specs[:255]:
                out.append(spec["roll"] & 0xFF)
                out.append(spec["handler"] & 0xFF)
                out.append(spec["format"] & 0xFF)
                out.append(spec["neg"] & 0xFF)
                out += struct.pack("<ii", int(spec["min"]), int(spec["max"]))
            out += struct.pack("<H", len(encoded))
            out += encoded
    return bytes(out)


def as_i32(raw: str) -> int | None:
    try:
        value = int(raw)
    except ValueError:
        return None
    if value > INT_MAX:
        value -= 4294967296
    if value < INT_MIN:
        return None
    return value


def load_names() -> None:
    table = load_json("stat_value_handlers.json")
    for name, code in HANDLERS.items():
        if code < 31 or not isinstance(table.get(name), dict):
            continue
        values = table[name].get("values") or {}
        if not isinstance(values, dict):
            continue
        for raw, label in values.items():
            value = as_i32(str(raw))
            if value is None or not isinstance(label, str):
                continue
            shown = clean_text(label)
            if shown:
                NAMES[(code, value)] = shown


def pack_names() -> bytes:
    rows = sorted(NAMES.items())
    index = bytearray()
    blob = bytearray()
    data_off = 16 + len(rows) * 16
    for (handler, value), name in rows:
        raw = name.encode("utf-8")
        off = data_off + len(blob)
        index += struct.pack("<BxxxiIHxx", handler, value, off, len(raw))
        blob += raw
    header = struct.pack("<4sIII", b"MNM1", len(rows), 16, data_off)
    return header + index + blob


def main() -> None:
    load_names()
    translations = load_by_stat(load_translations())
    mods = load_json("mods.min.json")
    built: list[tuple[str, bytes, list]] = []
    longest = 0
    for mod_id in sorted(mods):
        groups = groups_for(mods[mod_id], translations)
        if not groups:
            continue
        record = pack_mod(groups)
        built.append((mod_id, record, groups))
        for variants in groups:
            for _, text in variants:
                for line in text.split("\n"):
                    longest = max(longest, len(line))
    lookup = {mod_id: groups for mod_id, _, groups in built}
    checks = {
        ("BeltImplicitIncreasedStunThreshold1", (24,)): ["24% increased Stun Threshold"],
        ("BeltImplicitCharmSlots3", (1,)): ["Has 1 Charm Slot"],
        ("BeltImplicitCharmSlots3", (3,)): ["Has 3 Charm Slots"],
        ("BeltFlaskManaRecoveryRate5", (31,)): ["31% increased Flask Mana Recovery rate"],
        ("SpellDamage6", (29,)): ["29% increased Spell Damage"],
        ("ReducedLocalAttributeRequirements5", (-35,)): ["35% reduced Attribute Requirements"],
        ("LocalAddedFireDamage7", (40, 62)): ["Adds 40 to 62 Fire Damage"],
        ("UniqueFlaskFillChargesPerMinute1", (12,)): ["Gains 0.20 Charges per Second"],
        ("FlaskIncreasedRecoveryAmount6", (66,)): ["66% increased Amount Recovered"],
        ("LocalIncreasedPhysicalDamagePercent7", (160,)): ["160% increased Physical Damage"],
        ("FlaskChargesUsed4__", (-25,)): ["25% reduced Charges per use"],
        ("UniqueJewelSpecificSkillLevelBonus1", (4, 1)): ["+1 to Level of all Dread Banner Skills"],
        ("UniqueJewelSpecificSkillLevelBonus1", (4, 2)): ["+2 to Level of all Dread Banner Skills"],
        ("AmuletImplicitPrefixSuffixAllowed1", (0, -1)): ["+1 Prefix Modifier allowed", "-1 Suffix Modifier allowed"],
        ("GrantedPassive", (25753,)): ["Allocates Blazing Arms"],
        ("GrantedPassive2", (13524,)): ["Allocates Everlasting Glory"],
    }
    failed = False
    for (mod_id, rolls), expected in checks.items():
        got = render(lookup[mod_id], list(rolls))
        if got != expected:
            print(f"FAIL {mod_id} {rolls}\n  got {got}\n  want {expected}", file=sys.stderr)
            failed = True
    if failed:
        raise SystemExit(1)
    header = struct.pack("<4sIII", b"MDL1", len(built), 16, 16 + len(built) * 12)
    index = bytearray()
    blob = bytearray()
    data_off = 16 + len(built) * 12
    for mod_id, record, _ in built:
        ident = mod_id.encode("utf-8")
        id_off = data_off + len(blob)
        blob += ident
        rec_off = data_off + len(blob)
        blob += record
        index += struct.pack("<III", id_off, len(ident), rec_off)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(header + index + blob)
    NAMES_OUT.write_bytes(pack_names())
    print(f"wrote {OUT} mods {len(built)} bytes {OUT.stat().st_size} longest line {longest}")
    print(f"wrote {NAMES_OUT} names {len(NAMES)} bytes {NAMES_OUT.stat().st_size}")


if __name__ == "__main__":
    main()
