/* English lines for mod ids the description index does not cover.
   Wording follows the modifier pages on poe2db.tw. The trailing number on the
   mod id is the tier shown beside the line. */

static void mod_tier_of(const char *id, int *tier) {
    size_t len;
    size_t end;
    *tier = 0;
    if (!id || !id[0]) return;
    len = strlen(id);
    if (id[len - 1] == '_') len--;
    end = len;
    while (end > 0 && id[end - 1] >= '0' && id[end - 1] <= '9') end--;
    if (end == 0 || end == len) return;
    *tier = atoi(id + end);
}

static void mod_stem(const char *id, char *out, size_t out_len) {
    size_t len = id ? strlen(id) : 0;
    size_t end;
    if (len && id[len - 1] == '_') len--;
    end = len;
    while (end > 0 && id[end - 1] >= '0' && id[end - 1] <= '9') end--;
    if (end == 0) end = len;
    if (end >= out_len) end = out_len - 1;
    if (id && end) memcpy(out, id, end);
    out[end] = '\0';
}

static void catalog_line(LiveItem *item, const char *templ, int value, int has_value, int slot, int kind, int tier) {
    char line[160];
    if (!has_value) {
        push_mod(item, templ, NULL, 0, 0, slot, kind, tier);
        return;
    }
    apply_description(templ, &value, 1, 0, line, sizeof(line));
    push_mod(item, line, &value, 1, 0, slot, kind, tier);
}

struct CatLine {
    const char *text;
    signed char roll;
    signed char mode; /* 0 value, 1 absolute value, 2 literal text */
};

struct CatMod {
    const char *stem;
    struct CatLine lines[5];
    unsigned char count;
};

static const struct CatMod CATALOG[] = {
    {"StunDamageIncrease", {{"Causes {0}% increased Stun Buildup", 0, 0}}, 1},
    {"LocalIncreasedEnergyShield", {{"{0}% increased Energy Shield", 0, 0}}, 1},
    {"MaximumLifeIncrease", {{"{0}% increased maximum Life", 0, 0}}, 1},
    {"MaximumManaIncrease", {{"{0}% increased maximum Mana", 0, 0}}, 1},
    {"BeltImplicitFlaskPassiveChargeGain", {{"{0}% increased Flask Charges gained", 0, 0}}, 1},
    {"BeltImplicitFlaskpassiveChargeGain", {{"{0}% increased Flask Charges gained", 0, 0}}, 1},
    {"JewelBowAccuracyRating", {{"{0}% increased Accuracy Rating with Bows", 0, 0}}, 1},
    {"JewelBowSpeed", {{"{0}% increased Attack Speed with Bows", 0, 0}}, 1},
    {"JewelQuarterstaffDamage", {{"{0}% increased Damage with Quarterstaves", 0, 0}}, 1},
    {"JewelSpellDamage", {{"{0}% increased Spell Damage", 0, 0}}, 1},
    {"JewelTotemDamage", {{"{0}% increased Totem Damage", 0, 0}}, 1},
    {"JewelIgniteChance", {{"{0}% increased chance to Ignite", 0, 0}}, 1},
    {"JewelShockChance", {{"{0}% increased chance to Shock", 0, 0}}, 1},
    {"JewelIgniteEffect", {{"{0}% increased Magnitude of Ignite you inflict", 0, 0}}, 1},
    {"JewelAilmentEffect", {{"{0}% increased Magnitude of Damaging Ailments you inflict", 0, 0}}, 1},
    {"JewelMinionCriticalMultiplier", {{"{0}% increased Minion Critical Damage Bonus", 0, 0}}, 1},
    {"JewelPresenceRadius", {{"{0}% increased Presence", 0, 0}}, 1},
    {"JewelStunThresholdfromEnergyShield", {{"{0}% increased Stun Threshold from Energy Shield", 0, 0}}, 1},
    {"JewelAilmentThresholdfromEnergyShield", {{"{0}% increased Ailment Threshold from Energy Shield", 0, 0}}, 1},
    {"JewelShapeshiftSpeed", {{"{0}% increased Attack Speed while Shapeshifted", 0, 0}}, 1},
    {"JewelBannerValourGained", {{"{0}% increased Valour gained", 0, 0}}, 1},
    {"JewelDamagefromMana", {{"{0}% of Damage is taken from Mana before Life", 0, 0}}, 1},
    {"UniqueHeartSuffixDamageRemovedFromManaBeforeLife", {{"{0}% of Damage is taken from Mana before Life", 0, 0}}, 1},
    {"UniqueCharmRecoverLifeBasedOnManaFlask", {{"Recover Life equal to {0}% of Mana Flask Recovery", 0, 0}}, 1},
    {"UniqueCharmRecoverManaBasedOnLifeFlask", {{"Recover Mana equal to {0}% of Life Flask Recovery", 0, 0}}, 1},
    {"UniqueGainDisorderlyConductEveryXGrenadeSkills", {{"Gain Disorderly Conduct every {0} Grenade Skills", 0, 0}}, 1},
    {"UniqueJewelSpecificSkillLevelBonus", {{"+{0} to Level of a Skill", 0, 0}}, 1},
    {"CharmImplicitUseOnBleed", {{"Used when you become Bleeding", -1, 2}}, 1},
    {"CharmImplicitUseOnFreeze", {{"Used when you become Frozen", -1, 2}}, 1},
    {"CharmImplicitUseOnIgnite", {{"Used when you become Ignited", -1, 2}}, 1},
    {"CharmImplicitUseOnPoison", {{"Used when you become Poisoned", -1, 2}}, 1},
    {"CharmImplicitUseOnStun", {{"Used when you become Stunned", -1, 2}}, 1},
    {"CharmImplicitUseOnLightningDamage", {{"Used when you take Lightning damage", -1, 2}}, 1},
    {"CharmImplicitUseOnRareUniqueKill", {{"Used when you kill a Rare or Unique enemy", -1, 2}}, 1},
    {"UniqueCharmGrantsFrenzyCharge", {{"Grants a Frenzy Charge on use", -1, 2}}, 1},
    {"UniqueCharmIgniteEnemiesInPresence", {{"Ignites Enemies in your Presence", -1, 2}}, 1},
    {"UniqueCharmCreateConsecratedGround", {{"Creates Consecrated Ground", -1, 2}}, 1},
    {"UniqueDodgeRollDistance", {{"+1 metre to Dodge Roll distance", -1, 2}}, 1},
    {"UniqueLocalNoCriticalStrikeMultiplier", {{"No Critical Damage Bonus", -1, 2}}, 1},
    {"FlaskExtraManaCostsLife", {{"{0}% increased Mana Recovered", 0, 0}, {"Removes {0}% of Mana Recovered from Life when used", 1, 0}}, 2},
    {"FlaskFullInstantRecovery", {{"Instant Recovery", -1, 2}, {"{0}% reduced Amount Recovered", 1, 1}}, 2},
    {"MapMonsterAccuracy", {{"Monsters have {0}% increased Accuracy Rating", 0, 0}, {"{0}% more Pack size", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterArmourBreak", {{"Monsters Break Armour equal to {0}% of Physical Damage dealt", 0, 0}, {"{0}% more Magic and Rare Monsters", 2, 0}, {"Rare Monsters have {0}% more chance of Monster Modifiers", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 4},
    {"MapMonsterArmoured", {{"Monsters are Armoured", -1, 2}, {"{0}% more Magic and Rare Monsters", 2, 0}, {"Rare Monsters have {0}% more chance of Monster Modifiers", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 4},
    {"MapMonsterBleeding", {{"Monsters have {0}% chance to inflict Bleeding on Hit", 0, 0}, {"Monsters have {0}% more Effectiveness", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterCritIncrease", {{"Monsters have {0}% increased Critical Hit Chance", 0, 0}, {"Monsters have +{0}% Critical Damage Bonus", 1, 0}, {"{0}% more Pack size", 3, 0}, {"{0}% more Waystones found in Area", 2, 0}}, 4},
    {"MapMonsterDamageAsChaos", {{"Monsters deal {0}% of Damage as Extra Chaos", 0, 0}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterDamageAsCold", {{"Monsters deal {0}% of Damage as Extra Cold", 0, 0}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterDamageAsFire", {{"Monsters deal {0}% of Damage as Extra Fire", 0, 0}, {"Monsters have {0}% more Effectiveness", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterDamageAsLightning", {{"Monsters deal {0}% of Damage as Extra Lightning", 0, 0}, {"{0}% more Pack size", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterDamageIncrease", {{"{0}% increased Monster Damage", 0, 0}, {"{0}% more Magic and Rare Monsters", 2, 0}, {"Rare Monsters have {0}% more chance of Monster Modifiers", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 4},
    {"MapMonsterElementAilmentChance", {{"Monsters have {0}% increased Elemental Ailment Application", 0, 0}, {"11% more Rarity of Items found in this Area", -1, 2}, {"{0}% more Waystones found in Area", 3, 0}}, 3},
    {"MapMonsterElementalResistances", {{"+{0}% Monster Elemental Resistances", 0, 0}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterEnergyShield", {{"Monsters gain {0}% of maximum Life as Extra maximum Energy Shield", 0, 0}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterEvasive", {{"Monsters are Evasive", -1, 2}, {"{0}% more Pack size", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterLifeIncrease", {{"{0}% more Monster Life", 0, 0}, {"{0}% more Magic and Rare Monsters", 2, 0}, {"Rare Monsters have {0}% more chance of Monster Modifiers", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 4},
    {"MapMonsterPoisoning", {{"Monsters have {0}% chance to Poison on Hit", 0, 0}, {"{0}% more Pack size", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonsterSpeedIncrease", {{"Monsters have {0}% increased Attack, Cast and Movement Speed", 0, 0}, {"9% more Pack size", -1, 2}, {"{0}% more Waystones found in Area", 3, 0}}, 3},
    {"MapMonsterStunAilmentThreshold", {{"Monsters have {0}% increased Ailment Threshold", 1, 0}, {"Monsters have {0}% increased Stun Threshold", 0, 0}, {"Monsters have {0}% more Effectiveness", 3, 0}, {"{0}% more Waystones found in Area", 2, 0}}, 4},
    {"MapMonsterStunBuildup", {{"Monsters have {0}% increased Stun Buildup", 0, 0}, {"Monsters have {0}% more Effectiveness", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonstersBaseSelfCriticalMultiplier", {{"Monsters take {0}% reduced Extra Damage from Critical Hits", 0, 0}, {"{0}% more Magic and Rare Monsters", 2, 0}, {"Rare Monsters have {0}% more chance of Monster Modifiers", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 4},
    {"MapMonstersCurseEffectOnSelf", {{"{0}% less effect of Curses on Monsters", 0, 1}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapMonstersElementalPenetration", {{"Monster Damage Penetrates {0}% Elemental Resistances", 0, 0}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapPlayerCooldownRecovery", {{"Players have {0}% less Cooldown Recovery Rate", 0, 1}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapPlayerElementalWeakness", {{"Players are periodically Cursed with Elemental Weakness", -1, 2}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapPlayerFlaskChargeGain", {{"Players gain {0}% reduced Flask Charges", 0, 1}, {"{0}% more Pack size", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapPlayerMaximumResists", {{"{0}% maximum Player Resistances", 0, 0}, {"{0}% more Pack size", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapPlayerRecoveryRate", {{"Players have {0}% less Recovery Rate of Life and Energy Shield", 0, 1}, {"{0}% more Rarity of Items found in this Area", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapPlayerTemporalChains", {{"Players are periodically Cursed with Temporal Chains", -1, 2}, {"{0}% more Pack size", 2, 0}, {"{0}% more Waystones found in Area", 1, 0}}, 3},
    {"MapSpreadBurningGround", {{"Area has patches of Ignited Ground", -1, 2}, {"Monsters have 15% more Effectiveness", -1, 2}, {"{0}% more Waystones found in Area", 3, 0}}, 3},
    {"MapSpreadChilledGround", {{"Area has patches of Chilled Ground", -1, 2}, {"12% more Rarity of Items found in this Area", -1, 2}, {"{0}% more Waystones found in Area", 3, 0}}, 3},
    {"MapSpreadShockedGround", {{"Area has patches of Shocked Ground", -1, 2}, {"{0}% more Pack size", 1, 0}, {"{0}% more Waystones found in Area", 3, 0}}, 3},
};

static int catalog_expand(LiveItem *item, const char *id, const int *rolls, int nrolls, int slot, int kind, int tier) {
    char stem[96];
    size_t i;
    mod_stem(id, stem, sizeof(stem));
    if (strcmp(stem, "GrantedPassive") == 0 || strcmp(stem, "Granted passive") == 0) {
        catalog_line(item, "Grants a Passive Skill", 0, 0, slot, kind, tier);
        return 1;
    }
    if (strcmp(stem, "BowImplicitBaseChaosDamage") == 0 && nrolls >= 2) {
        char line[160];
        apply_description("Adds {0} to {1} Chaos Damage", rolls, 2, 0, line, sizeof(line));
        push_mod(item, line, rolls, 2, 0, slot, kind, tier);
        return 1;
    }
    if (strcmp(stem, "AmuletImplicitPrefixSuffixAllowed") == 0) {
        if (nrolls > 0 && rolls[0] != 0) catalog_line(item, "{0} Prefix Modifiers allowed", rolls[0], 1, slot, kind, tier);
        if (nrolls > 1 && rolls[1] != 0) catalog_line(item, "{0} Suffix Modifiers allowed", rolls[1], 1, slot, kind, tier);
        return 1;
    }
    for (i = 0; i < sizeof(CATALOG) / sizeof(CATALOG[0]); i++) {
        int line;
        if (strcmp(CATALOG[i].stem, stem) != 0) continue;
        for (line = 0; line < CATALOG[i].count; line++) {
            const struct CatLine *entry = &CATALOG[i].lines[line];
            int value;
            if (entry->mode == 2) {
                catalog_line(item, entry->text, 0, 0, slot, kind, tier);
                continue;
            }
            if (entry->roll < 0 || entry->roll >= nrolls || rolls[entry->roll] == 0) continue;
            value = rolls[entry->roll];
            if (entry->mode == 1 && value < 0) value = -value;
            catalog_line(item, entry->text, value, 1, slot, kind, tier);
        }
        return 1;
    }
    return 0;
}
