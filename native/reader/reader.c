#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <time.h>
#include <unistd.h>

static void emit(const char *json) {
    fputs(json, stdout);
    fputc('\n', stdout);
}

static int contains(const char *haystack, const char *needle) {
    return haystack && needle && strstr(haystack, needle) != NULL;
}

static int is_proton_launcher(const char *cmdline, const char *exe) {
    return contains(cmdline, "steam-launch-wrapper")
        || contains(cmdline, "waitforexitandrun")
        || contains(cmdline, "SteamLinuxRuntime")
        || contains(cmdline, "pressure-vessel")
        || contains(cmdline, "pv-adverb")
        || contains(exe, "steam-launch-wrapper")
        || contains(exe, "/reaper")
        || contains(exe, "python");
}

static int is_game_process(const char *cmdline, const char *comm, const char *exe) {
    if (is_proton_launcher(cmdline, exe)) return 0;
    if (strcmp(comm, "steam.exe") == 0 || contains(cmdline, "\\steam.exe")) return 0;
    int named = contains(cmdline, "PathOfExile") || contains(comm, "PathOfExile") || contains(exe, "PathOfExile");
    if (!named) return 0;
    return contains(exe, "wine") || contains(comm, "wine") || contains(comm, "PathOfExile") || contains(exe, "PathOfExile");
}

static int read_cmdline(pid_t pid, char *buf, size_t buflen) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/cmdline", (int)pid);
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    size_t n = fread(buf, 1, buflen - 1, file);
    fclose(file);
    for (size_t i = 0; i < n; i++) {
        if (buf[i] == '\0') buf[i] = ' ';
    }
    buf[n] = '\0';
    return n > 0;
}

static int read_comm(pid_t pid, char *buf, size_t buflen) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/comm", (int)pid);
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    if (!fgets(buf, (int)buflen, file)) {
        fclose(file);
        return 0;
    }
    fclose(file);
    size_t n = strlen(buf);
    if (n && buf[n - 1] == '\n') buf[n - 1] = '\0';
    return 1;
}

static void read_exe(pid_t pid, char *buf, size_t buflen) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/exe", (int)pid);
    ssize_t n = readlink(path, buf, buflen - 1);
    if (n < 0) {
        buf[0] = '\0';
        return;
    }
    buf[n] = '\0';
}

static long rss_kb(pid_t pid) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/status", (int)pid);
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    char line[256];
    long rss = 0;
    while (fgets(line, sizeof(line), file)) {
        if (sscanf(line, "VmRSS: %ld", &rss) == 1) break;
    }
    fclose(file);
    return rss;
}

static int find_game_pid(void) {
    DIR *dir = opendir("/proc");
    if (!dir) return 0;
    struct dirent *entry;
    int found = 0;
    long best_rss = -1;
    while ((entry = readdir(dir)) != NULL) {
        if (!isdigit((unsigned char)entry->d_name[0])) continue;
        pid_t pid = (pid_t)atoi(entry->d_name);
        char cmdline[4096];
        char comm[64];
        char exe[512];
        cmdline[0] = '\0';
        comm[0] = '\0';
        read_cmdline(pid, cmdline, sizeof(cmdline));
        read_comm(pid, comm, sizeof(comm));
        read_exe(pid, exe, sizeof(exe));
        if (!is_game_process(cmdline, comm, exe)) continue;
        long rss = rss_kb(pid);
        int x64 = contains(cmdline, "PathOfExile_x64") || contains(comm, "PathOfExile_x64") || contains(exe, "PathOfExile_x64");
        if (x64) rss += 100000000L;
        if (rss > best_rss) {
            best_rss = rss;
            found = (int)pid;
        }
    }
    closedir(dir);
    return found;
}

static unsigned long module_base(pid_t pid) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    char line[1024];
    unsigned long base = 0;
    while (fgets(line, sizeof(line), file)) {
        const char *exe = strstr(line, ".exe");
        if (!exe || !strstr(line, "PathOfExile")) continue;
        char after = exe[4];
        if (after != '\0' && after != '\n' && after != '\r' && after != ' ') continue;
        if (!strstr(line, "r-xp") && !strstr(line, "r--p") && !strstr(line, "rwxp")) continue;
        base = strtoul(line, NULL, 16);
        if (base) break;
    }
    fclose(file);
    return base;
}

#define HEAP_LO 0x10000000000UL
#define HEAP_HI 0x800000000000UL
#define IMAGE_SIZE 0x5400000UL
#define PREFERRED_BASE 0x140000000UL
#define ITEM_VIEW_RVA 0x3457a60UL
#define CONTAINER_VT_RVA 0x3b3c0b8UL
#define INV_UI_VT_RVA 0x3b58330UL
#define STASH_PANEL_VT_RVA 0x35fc268UL
#define NESTED_PANEL_VT_RVA 0x35f50b8UL
#define PANEL_PAGE_OFF 0x2E0UL
#define PARENT_OFF 0xB8UL
#define VIEW_CONTAINER_OFF 0x168UL
#define GRID_W_OFF 0x150UL
#define GRID_H_OFF 0x154UL
#define MAP_OFF 0x188UL
#define STC_BEGIN_OFF 0x358UL
#define STC_END_OFF 0x360UL
#define STC_VISIBLE_OFF 0x370UL
#define STC_STRIDE 0x90UL
#define STC_INV_OFF 0x80UL
#define MAX_TABS 96
#define MAX_ITEMS 8000
#define MAX_MODS 16
#define MAX_ROLLS 4

static int can_read(pid_t pid, unsigned long addr) {
    unsigned char byte = 0;
    struct iovec local = {.iov_base = &byte, .iov_len = 1};
    struct iovec remote = {.iov_base = (void *)addr, .iov_len = 1};
    ssize_t n = process_vm_readv(pid, &local, 1, &remote, 1, 0);
    return n == 1;
}

static int read_mem(pid_t pid, unsigned long addr, void *buf, size_t len) {
    struct iovec local = {.iov_base = buf, .iov_len = len};
    struct iovec remote = {.iov_base = (void *)addr, .iov_len = len};
    return process_vm_readv(pid, &local, 1, &remote, 1, 0) == (ssize_t)len;
}

static unsigned long read_u64(pid_t pid, unsigned long addr) {
    unsigned long value = 0;
    if (!read_mem(pid, addr, &value, sizeof(value))) return 0;
    return value;
}

static uint32_t read_u32(pid_t pid, unsigned long addr) {
    uint32_t value = 0;
    if (!read_mem(pid, addr, &value, sizeof(value))) return 0;
    return value;
}

static unsigned char read_u8(pid_t pid, unsigned long addr) {
    unsigned char value = 0;
    if (!read_mem(pid, addr, &value, sizeof(value))) return 0;
    return value;
}

static int heap_ptr(unsigned long value) {
    return value >= HEAP_LO && value < HEAP_HI;
}

static int data_ptr(unsigned long value, unsigned long image) {
    if (value >= image && value < image + IMAGE_SIZE) return 1;
    return heap_ptr(value);
}

static int past_budget(const struct timespec *start, int seconds) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return now.tv_sec - start->tv_sec > seconds;
}

static int past_deadline(const struct timespec *start) {
    return past_budget(start, 20);
}

static int ascii_eq(pid_t pid, unsigned long addr, unsigned long image, const char *want) {
    size_t len = strlen(want);
    char buf[96];
    if (len + 1 > sizeof(buf) || !data_ptr(addr, image)) return 0;
    if (!read_mem(pid, addr, buf, len + 1)) return 0;
    return memcmp(buf, want, len) == 0 && buf[len] == '\0';
}

static unsigned long component_by_name(pid_t pid, unsigned long entity, unsigned long image, const char *name) {
    if (!heap_ptr(entity)) return 0;
    unsigned long details = read_u64(pid, entity + 0x08);
    if (!heap_ptr(details)) return 0;
    unsigned long lookup = read_u64(pid, details + 0x28);
    if (!heap_ptr(lookup)) return 0;
    unsigned long begin = read_u64(pid, lookup + 0x28);
    unsigned long end = read_u64(pid, lookup + 0x30);
    if (!data_ptr(begin, image) || end <= begin) return 0;
    unsigned long size = end - begin;
    if (size > 64UL * 0x10 || size % 0x10) return 0;
    unsigned long list_begin = read_u64(pid, entity + 0x10);
    unsigned long list_end = read_u64(pid, entity + 0x18);
    if (!heap_ptr(list_begin) || list_end <= list_begin) return 0;
    unsigned long list_count = (list_end - list_begin) / 8;
    unsigned char *buf = malloc(size);
    if (!buf) return 0;
    if (!read_mem(pid, begin, buf, size)) {
        free(buf);
        return 0;
    }
    unsigned long found = 0;
    for (unsigned long off = 0; off + 0x10 <= size; off += 0x10) {
        unsigned long name_ptr = 0;
        uint32_t index = 0;
        memcpy(&name_ptr, buf + off, 8);
        memcpy(&index, buf + off + 8, 4);
        if ((unsigned long)index >= list_count) continue;
        if (!ascii_eq(pid, name_ptr, image, name)) continue;
        found = read_u64(pid, list_begin + (unsigned long)index * 8);
        break;
    }
    free(buf);
    return found;
}

static int read_utf16_ascii(pid_t pid, unsigned long addr, char *out, size_t out_len) {
    unsigned char raw[360];
    if (out_len == 0 || !read_mem(pid, addr, raw, sizeof(raw))) return 0;
    size_t n = 0;
    for (size_t i = 0; i + 1 < sizeof(raw) && n + 1 < out_len; i += 2) {
        unsigned int c = (unsigned int)raw[i] | ((unsigned int)raw[i + 1] << 8);
        if (c == 0) break;
        if (c < 0x20 || c > 0x7E) return 0;
        out[n++] = (char)c;
    }
    out[n] = '\0';
    return n > 0;
}

static int read_wstring(pid_t pid, unsigned long addr, char *out, size_t out_len) {
    unsigned char hdr[0x20];
    if (!read_mem(pid, addr, hdr, sizeof(hdr))) return 0;
    unsigned long n = 0;
    unsigned long cap = 0;
    memcpy(&n, hdr + 0x10, 8);
    memcpy(&cap, hdr + 0x18, 8);
    if (n == 0 || n > 120) return 0;
    unsigned char raw[256];
    if (n * 2 > sizeof(raw)) return 0;
    if (cap < 8) {
        if (n > 7) return 0;
        memcpy(raw, hdr, n * 2);
    } else {
        unsigned long ptr = 0;
        memcpy(&ptr, hdr, 8);
        if (!heap_ptr(ptr) || !read_mem(pid, ptr, raw, n * 2)) return 0;
    }
    size_t w = 0;
    for (unsigned long i = 0; i < n && w + 1 < out_len; i++) {
        unsigned int c = (unsigned int)raw[i * 2] | ((unsigned int)raw[i * 2 + 1] << 8);
        if (c == 0) break;
        if (c < 0x20 || c > 0x7E) return 0;
        out[w++] = (char)c;
    }
    out[w] = '\0';
    return w > 0;
}

static int read_item_path(pid_t pid, unsigned long item, char *path, size_t path_len) {
    unsigned long details = read_u64(pid, item + 0x08);
    if (!heap_ptr(details)) return 0;
    unsigned long path_ptr = read_u64(pid, details + 0x08);
    if (!heap_ptr(path_ptr)) return 0;
    if (!read_utf16_ascii(pid, path_ptr, path, path_len)) return 0;
    return strncmp(path, "Metadata/Items/", 15) == 0;
}

typedef struct {
    char id[40];
    char name[96];
    char base[96];
    char rarity[16];
    char item_class[48];
    char icon[16];
    int x, y, w, h, ilvl, stack, identified, corrupted, tab;
    int area_level, trials;
    char hint[16];
    char mods[MAX_MODS][240];
    int rolls[MAX_MODS][MAX_ROLLS];
    int nrolls[MAX_MODS];
    int implicit_mod[MAX_MODS];
    int scale_mod[MAX_MODS];
    int mod_kind[MAX_MODS];
    int mod_tier[MAX_MODS];
    int mod_crafted[MAX_MODS];
    char mod_group[MAX_MODS][12];
    int nmods;
} LiveItem;

typedef struct {
    char name[96];
    char folder[96];
    char group[32];
    char color[8];
    char kind[16];
    int scanned;
    int cols, rows, item_count;
    unsigned long container;
    unsigned long inv;
    unsigned long record;
    unsigned long kind_ptr;
    unsigned long link;
} LiveTab;

static void pretty_segment(const char *in, char *out, size_t out_len) {
    size_t w = 0;
    int prev_lower = 0;
    for (size_t i = 0; in[i] && w + 2 < out_len; i++) {
        unsigned char c = (unsigned char)in[i];
        if (c == '_' ) {
            if (w && out[w - 1] != ' ') out[w++] = ' ';
            prev_lower = 0;
            continue;
        }
        if (prev_lower && c >= 'A' && c <= 'Z' && w && out[w - 1] != ' ') out[w++] = ' ';
        out[w++] = (char)c;
        prev_lower = c >= 'a' && c <= 'z';
    }
    out[w] = '\0';
    if (w == 0) snprintf(out, out_len, "Item");
}

static int path_is_tablet(const char *path) {
    if (!path) return 0;
    if (strstr(path, "TowerAugment") || strstr(path, "Tablet")) return 1;
    const char *leaf = strrchr(path, '/');
    leaf = leaf ? leaf + 1 : path;
    static const char *keys[] = {
        "GenericAugment",
        "BreachAugment",
        "DeliriumAugment",
        "RitualAugment",
        "ExpeditionAugment",
        "IncursionAugment",
        "AbyssAugment",
        "MapBossAugment",
    };
    for (size_t i = 0; i < sizeof(keys) / sizeof(keys[0]); i++) {
        if (strstr(leaf, keys[i])) return 1;
    }
    return 0;
}

static void class_from_path(const char *path, char *out, size_t out_len) {
    if (path_is_tablet(path)) {
        snprintf(out, out_len, "Tablet");
        return;
    }
    const char *start = path + 15;
    const char *slash = strchr(start, '/');
    if (!slash) {
        snprintf(out, out_len, "Item");
        return;
    }
    size_t n = (size_t)(slash - start);
    if (n >= out_len) n = out_len - 1;
    memcpy(out, start, n);
    out[n] = '\0';
}

static const char *icon_for(const char *path, const char *rarity) {
    if (path_is_tablet(path)) return "tablet";
    if (strstr(path, "/Currency/")) return "currency";
    if (strstr(path, "/Gems/")) return "gem";
    if (strstr(path, "/Maps/")) return "map";
    if (strcmp(rarity, "Unique") == 0) return "unique";
    return "gear";
}

#define MAX_TEMPLATES 40000
#define WORD_SLOTS 8192
#define WORD_LINKS 300000

typedef struct {
    char text[144];
    unsigned char slots;
} DescLine;

static DescLine descs[MAX_TEMPLATES];
static int ndescs;
static int desc_ready;
static int word_head[WORD_SLOTS];
static int word_next[WORD_LINKS];
static int word_desc[WORD_LINKS];
static int word_n;
static int text_slot[16384];

static unsigned fold_hash(const char *text) {
    unsigned hash = 2166136261u;
    for (const unsigned char *p = (const unsigned char *)text; *p; p++) {
        hash ^= (unsigned char)tolower(*p);
        hash *= 16777619u;
    }
    return hash;
}

static int is_stop_word(const char *word) {
    static const char *stops[] = {
        "added", "additional", "against", "attack", "attacks", "base", "chance", "damage",
        "deal", "deals", "enemies", "enemy", "from", "gain", "gains", "global", "grant",
        "grants", "have", "increased", "less", "local", "maximum", "minimum", "more",
        "percent", "reduced", "target", "that", "this", "total", "value", "when", "while", "with", "your",
    };
    for (size_t i = 0; i < sizeof(stops) / sizeof(stops[0]); i++) {
        if (strcasecmp(word, stops[i]) == 0) return 1;
    }
    return 0;
}

static int word_at(const char *text, char *word, size_t word_len) {
    size_t n = 0;
    if (!isalpha((unsigned char)text[0])) return 0;
    for (; isalpha((unsigned char)text[n]) && n + 1 < word_len; n++) word[n] = text[n];
    if (isalpha((unsigned char)text[n])) return 0;
    word[n] = '\0';
    return (int)n >= 4;
}

static void index_word(const char *word, int desc) {
    if (word_n >= WORD_LINKS || is_stop_word(word)) return;
    unsigned slot = fold_hash(word) & (WORD_SLOTS - 1);
    int count = 0;
    for (int at = word_head[slot]; at >= 0 && count < 4000; at = word_next[at]) count++;
    if (count >= 4000) return;
    word_next[word_n] = word_head[slot];
    word_desc[word_n] = desc;
    word_head[slot] = word_n++;
}

static int placeholder_slots(const char *text) {
    int max_slot = -1;
    for (const char *p = text; p[0] && p[1] && p[2]; p++) {
        if (p[0] != '{' || p[1] < '0' || p[1] > '3' || p[2] != '}') continue;
        int slot = p[1] - '0';
        if (slot > max_slot) max_slot = slot;
    }
    return max_slot + 1;
}

static int clean_template(const char *text) {
    for (const char *p = text; *p; p++) {
        if (*p == '@' || *p == '#') return 0;
        if (!isdigit((unsigned char)*p)) continue;
        if (p > text && p[-1] == '{' && p[1] == '}') continue;
        return 0;
    }
    return 1;
}

static void remember_template(const char *text) {
    if (!clean_template(text)) return;
    int slots = placeholder_slots(text);
    size_t len = strlen(text);
    if (slots < 1 || slots > MAX_ROLLS || len < 8 || len >= 144 || ndescs >= MAX_TEMPLATES) return;
    unsigned hash = fold_hash(text);
    unsigned slot = hash & 16383u;
    for (int guard = 0; guard < 16384; guard++) {
        int found = text_slot[slot];
        if (found < 0) break;
        if (strcmp(descs[found].text, text) == 0) return;
        slot = (slot + 1) & 16383u;
    }
    if (text_slot[slot] >= 0) return;
    snprintf(descs[ndescs].text, sizeof(descs[ndescs].text), "%s", text);
    descs[ndescs].slots = (unsigned char)slots;
    text_slot[slot] = ndescs;
    char word[32];
    for (const char *p = text; *p; p++) {
        if (!word_at(p, word, sizeof(word))) continue;
        index_word(word, ndescs);
        p += strlen(word) - 1;
    }
    ndescs++;
}

static int on_template_chunk(unsigned char *buf, size_t len) {
    static const unsigned char mark[] = {'{', 0, '0', 0, '}'};
    for (size_t i = 0; i + sizeof(mark) <= len; i += 2) {
        if (memcmp(buf + i, mark, sizeof(mark)) != 0) continue;
        size_t start = i;
        while (start >= 2) {
            unsigned int c = (unsigned int)buf[start - 2] | ((unsigned int)buf[start - 1] << 8);
            if (c < 0x20 || c > 0x7E) break;
            start -= 2;
        }
        char text[144];
        size_t n = 0;
        int ok = 1;
        for (size_t p = start; p + 1 < len && n + 1 < sizeof(text); p += 2) {
            unsigned int c = (unsigned int)buf[p] | ((unsigned int)buf[p + 1] << 8);
            if (c == 0) break;
            if (c < 0x20 || c > 0x7E) {
                ok = 0;
                break;
            }
            text[n++] = (char)c;
        }
        text[n] = '\0';
        if (ok) remember_template(text);
        if (ndescs >= MAX_TEMPLATES) return 1;
    }
    return 0;
}

typedef struct {
    unsigned long start;
    unsigned long size;
} DescRegion;

static int region_larger(const void *left, const void *right) {
    unsigned long a = ((const DescRegion *)left)->size;
    unsigned long b = ((const DescRegion *)right)->size;
    if (a < b) return 1;
    if (a > b) return -1;
    return 0;
}

static void load_descriptions(pid_t pid) {
    if (desc_ready) return;
    desc_ready = 1;
    for (int i = 0; i < WORD_SLOTS; i++) word_head[i] = -1;
    for (int i = 0; i < 16384; i++) text_slot[i] = -1;
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    if (!maps) return;
    DescRegion regions[24];
    int nregions = 0;
    char line[1024];
    while (fgets(line, sizeof(line), maps) && nregions < 24) {
        unsigned long start_addr = 0;
        unsigned long end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (perms[0] != 'r' || perms[2] == 'x' || end_addr <= start_addr) continue;
        if (start_addr < HEAP_LO || end_addr > HEAP_HI) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x4000000UL || size > 0x40000000UL) continue;
        regions[nregions].start = start_addr;
        regions[nregions].size = size;
        nregions++;
    }
    fclose(maps);
    qsort(regions, (size_t)nregions, sizeof(regions[0]), region_larger);
    unsigned char *buf = malloc(1 << 20);
    if (!buf) return;
    int scanned = 0;
    for (int r = 0; r < nregions && r < 6 && ndescs < MAX_TEMPLATES; r++) {
        for (unsigned long off = 0; off < regions[r].size && ndescs < MAX_TEMPLATES; off += (1 << 20) - 320) {
            size_t want = (size_t)((regions[r].size - off) > (1 << 20) ? (1 << 20) : (regions[r].size - off));
            if (!read_mem(pid, regions[r].start + off, buf, want)) continue;
            if (on_template_chunk(buf, want)) break;
        }
        scanned++;
    }
    free(buf);
    (void)scanned;
}

static int contains_word(const char *text, const char *word) {
    size_t n = strlen(word);
    for (const char *p = text; *p; p++) {
        if (strncasecmp(p, word, n) != 0) continue;
        unsigned char before = p == text ? ' ' : (unsigned char)p[-1];
        unsigned char after = (unsigned char)p[n];
        if (isalnum(before)) continue;
        if (!isalnum(after) || n >= 5) return 1;
    }
    return 0;
}

static int plain_length(const char *templ) {
    int count = 0;
    for (const char *p = templ; *p; p++) {
        if (*p != '[') {
            count++;
            continue;
        }
        const char *end = strchr(p, ']');
        if (!end) {
            count++;
            continue;
        }
        const char *bar = strchr(p, '|');
        const char *from = bar && bar < end ? bar + 1 : p + 1;
        count += (int)(end - from);
        p = end;
    }
    return count;
}

static int stat_words(const char *stat, char words[][24], int max_words) {
    int count = 0;
    size_t i = 0;
    while (stat[i] && count < max_words) {
        if (!isupper((unsigned char)stat[i]) && !islower((unsigned char)stat[i])) {
            i++;
            continue;
        }
        size_t start = i++;
        while (islower((unsigned char)stat[i])) i++;
        size_t n = i - start;
        if (n < 3 || n >= 24) continue;
        memcpy(words[count], stat + start, n);
        words[count][n] = '\0';
        count++;
    }
    return count;
}

static int description_bias(const char *mod_id, const char *text) {
    int chance = mod_id && strstr(mod_id, "Chance");
    int additional = mod_id && strstr(mod_id, "Additional");
    int score = 0;
    if (chance && contains_word(text, "additional")) score -= 400;
    if (additional && !chance && contains_word(text, "chance")) score -= 400;
    if (chance && contains_word(text, "chance")) score += 40;
    if (additional && !chance && contains_word(text, "additional")) score += 40;
    return score;
}

static const char *choose_description(const char *stat, int nvalues, const char *mod_id) {
    char words[8][24];
    int nwords = stat_words(stat, words, 8);
    if (nwords <= 0) return NULL;
    int key = 0;
    for (int i = 1; i < nwords; i++) {
        if (is_stop_word(words[i])) continue;
        if (is_stop_word(words[key]) || strlen(words[i]) > strlen(words[key])) key = i;
    }
    char bracket[72];
    snprintf(bracket, sizeof(bracket), "[%s|", stat);
    const char *tagged_best = NULL;
    int tagged_score = -1000;
    for (int at = word_head[fold_hash(stat) & (WORD_SLOTS - 1)]; at >= 0; at = word_next[at]) {
        const DescLine *desc = &descs[word_desc[at]];
        if (desc->slots != nvalues || !strstr(desc->text, bracket)) continue;
        int score = 300 - plain_length(desc->text) / 8;
        if (strstr(stat, "Leech") && contains_word(desc->text, "Physical")) score += 80;
        if (contains_word(desc->text, "Thorns")) score -= 120;
        static const char *conditional[] = {
            "nearby", "enemies", "during", "effect", "socket", "totem", "totems", "slower", "faster",
            "while", "recently", "bleeding", "corrupted", "equipped", "supported", "unmet",
        };
        for (size_t c = 0; c < sizeof(conditional) / sizeof(conditional[0]); c++) {
            if (contains_word(desc->text, conditional[c])) score -= 70;
        }
        score += description_bias(mod_id, desc->text);
        if (score < 0) continue;
        if (score > tagged_score) {
            tagged_score = score;
            tagged_best = desc->text;
        }
    }
    if (tagged_best) return tagged_best;
    unsigned slot = fold_hash(words[key]) & (WORD_SLOTS - 1);
    const char *best = NULL;
    int best_score = 24;
    for (int at = word_head[slot]; at >= 0; at = word_next[at]) {
        const DescLine *desc = &descs[word_desc[at]];
        if (desc->slots != nvalues) continue;
        int score = 40;
        int useful = 0;
        for (int w = 0; w < nwords; w++) {
            if (is_stop_word(words[w])) continue;
            useful++;
            if (contains_word(desc->text, words[w])) score += (int)strlen(words[w]) * 6;
            else score -= 30;
        }
        if (useful == 0) continue;
        char bracket[72];
        snprintf(bracket, sizeof(bracket), "[%s|", stat);
        if (strstr(desc->text, bracket)) score += 250;
        static const char *conditional[] = {
            "nearby", "enemies", "during", "effect", "socket", "totem", "totems", "slower", "faster",
            "while", "recently", "bleeding", "corrupted", "equipped", "supported", "unmet",
        };
        for (size_t c = 0; c < sizeof(conditional) / sizeof(conditional[0]); c++) {
            if (contains_word(desc->text, conditional[c])) score -= 55;
        }
        char extra[32];
        for (const char *p = desc->text; *p; p++) {
            if (!word_at(p, extra, sizeof(extra))) continue;
            int known = is_stop_word(extra);
            for (int w = 0; w < nwords && !known; w++) known = strcasecmp(extra, words[w]) == 0;
            if (!known) score -= 18;
            p += strlen(extra) - 1;
        }
        score -= plain_length(desc->text) / 12;
        score += description_bias(mod_id, desc->text);
        if ((contains_word(desc->text, "reduced") || contains_word(desc->text, "less") || contains_word(desc->text, "more")) && !strstr(mod_id, "Reduced") && !strstr(mod_id, "Less") && !strstr(mod_id, "More")) score -= 45;
        if (contains_word(desc->text, "additional") && !strstr(mod_id, "Additional")) score -= 45;
        if (strstr(mod_id, "Spell") && contains_word(desc->text, "Spell")) score += 40;
        if (strstr(mod_id, "Added") && contains_word(desc->text, "Adds")) score += 28;
        if (strstr(mod_id, "Added") && !strstr(mod_id, "Spell") && contains_word(desc->text, "Attack")) score += 24;
        if (score > best_score) {
            best_score = score;
            best = desc->text;
        }
    }
    if (!best || best_score < 36) return NULL;
    return best;
}

static const char *compose_stat(const char *stat) {
    if (strcmp(stat, "AllResistances") == 0) return "+{0}% to all Elemental Resistances";
    if (strcmp(stat, "Strength") == 0) return "+{0} to Strength";
    if (strcmp(stat, "Dexterity") == 0) return "+{0} to Dexterity";
    if (strcmp(stat, "Intelligence") == 0) return "+{0} to Intelligence";
    if (strcmp(stat, "ColdResistance") == 0) return "+{0}% to Cold Resistance";
    if (strcmp(stat, "FireResistance") == 0) return "+{0}% to Fire Resistance";
    if (strcmp(stat, "LightningResistance") == 0) return "+{0}% to Lightning Resistance";
    if (strcmp(stat, "ChaosResistance") == 0) return "+{0}% to Chaos Resistance";
    if (strcmp(stat, "IncreasedPhysicalDamageReductionRatingPercent") == 0) return "{0}% increased Armour";
    if (strcmp(stat, "IncreasedPhysicalDamageReductionRating") == 0) return "+{0} to Armour";
    if (strcmp(stat, "EvasionRatingPercent") == 0) return "{0}% increased Evasion Rating";
    if (strcmp(stat, "IncreasedEvasionRating") == 0) return "+{0} to Evasion Rating";
    if (strcmp(stat, "EnergyShieldPercent") == 0) return "{0}% increased Energy Shield";
    if (strcmp(stat, "IncreasedEnergyShield") == 0) return "+{0} to maximum Energy Shield";
    if (strcmp(stat, "IncreasedLife") == 0) return "{0}% increased maximum Life";
    if (strcmp(stat, "IncreasedMana") == 0) return "+{0} to maximum Mana";
    if (strcmp(stat, "DamageTakenGainedAsLife") == 0) return "{0}% of Damage taken Recouped as Life";
    if (strcmp(stat, "PercentDamageGoesToMana") == 0) return "{0}% of Damage taken Recouped as Mana";
    if (strcmp(stat, "LightningAndChaosDamageResistance") == 0) return "+{0}% to Lightning and Chaos Resistances";
    if (strcmp(stat, "ItemFoundRarityIncrease") == 0 || strcmp(stat, "ItemFoundRarityIncreasePrefix") == 0) return "{0}% increased Rarity of Items found";
    if (strcmp(stat, "LifeGainedFromEnemyDeath") == 0) return "Gain {0} Life per Enemy Killed";
    if (strcmp(stat, "ManaGainedFromEnemyDeath") == 0) return "Gain {0} Mana per Enemy Killed";
    if (strcmp(stat, "FireDamagePercentage") == 0) return "{0}% increased Fire Damage";
    if (strcmp(stat, "ColdDamagePercentage") == 0) return "{0}% increased Cold Damage";
    if (strcmp(stat, "LightningDamagePercentage") == 0) return "{0}% increased Lightning Damage";
    if (strcmp(stat, "BeltCharmDuration") == 0 || strcmp(stat, "CharmDuration") == 0) return "{0}% increased Charm Effect Duration";
    if (strcmp(stat, "CriticalStrikeMultiplier") == 0) return "+{0}% to Critical Damage Bonus";
    if (strcmp(stat, "LocalMaximumQuality") == 0) return "+{0}% to Maximum Quality";
    return NULL;
}

static void write_roll(char *out, size_t out_len, size_t *used, int value, int scale) {
    if (*used >= out_len) return;
    if (!scale) {
        *used += (size_t)snprintf(out + *used, out_len - *used, "%d", value);
        return;
    }
    int neg = value < 0;
    int mag = abs(value);
    *used += (size_t)snprintf(out + *used, out_len - *used, "%s%d.%02d", neg ? "-" : "", mag / 100, mag % 100);
}

static void apply_description(const char *templ, const int *values, int nvalues, int scale, char *out, size_t out_len) {
    size_t used = 0;
    for (size_t i = 0; templ[i] && used + 1 < out_len; ) {
        if (templ[i] == '{' && templ[i + 1] >= '0' && templ[i + 1] <= '3' && templ[i + 2] == '}') {
            int idx = templ[i + 1] - '0';
            int value = idx < nvalues ? values[idx] : 0;
            if (value < 0 && used > 0 && out[used - 1] == '+') used--;
            write_roll(out, out_len, &used, value, scale);
            i += 3;
            continue;
        }
        if (templ[i] == '[') {
            const char *end = strchr(templ + i, ']');
            const char *bar = strchr(templ + i, '|');
            if (end && (!bar || bar > end)) bar = NULL;
            if (end && (bar == NULL || bar < end)) {
                const char *from = bar ? bar + 1 : templ + i + 1;
                for (const char *p = from; p < end && used + 1 < out_len; p++) out[used++] = *p;
                i = (size_t)(end - templ) + 1;
                continue;
            }
        }
        out[used++] = templ[i++];
    }
    out[used] = '\0';
    size_t w = 0;
    int space = 0;
    for (size_t r = 0; out[r]; r++) {
        if (out[r] == ' ') {
            if (space || w == 0) continue;
            space = 1;
        } else {
            space = 0;
        }
        out[w++] = out[r];
    }
    while (w > 0 && out[w - 1] == ' ') w--;
    out[w] = '\0';
}

static int read_stat_name(pid_t pid, unsigned long text, char *stat, size_t stat_len) {
    unsigned char buf[0x140];
    if (!read_mem(pid, text, buf, sizeof(buf))) return 0;
    size_t i = 0;
    while (i + 1 < sizeof(buf)) {
        unsigned int c = (unsigned int)buf[i] | ((unsigned int)buf[i + 1] << 8);
        if (c == 0) break;
        i += 2;
    }
    i += 2;
    if (i + 1 < sizeof(buf) && ((unsigned int)buf[i] | ((unsigned int)buf[i + 1] << 8)) == 0) i += 2;
    if (i + 1 < sizeof(buf)) {
        unsigned int c = (unsigned int)buf[i] | ((unsigned int)buf[i + 1] << 8);
        unsigned int next = i + 3 < sizeof(buf) ? (unsigned int)buf[i + 2] | ((unsigned int)buf[i + 3] << 8) : 0;
        int name_char = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
        int next_text = (next >= 'A' && next <= 'Z') || (next >= 'a' && next <= 'z') || next == ' ' || next == '\'';
        if (name_char && next_text) {
            while (i + 1 < sizeof(buf)) {
                c = (unsigned int)buf[i] | ((unsigned int)buf[i + 1] << 8);
                if (c == 0) break;
                i += 2;
            }
            i += 2;
            if (i + 1 < sizeof(buf) && ((unsigned int)buf[i] | ((unsigned int)buf[i + 1] << 8)) == 0) i += 2;
        }
    }
    for (int k = 0; k < 4 && i + 8 <= sizeof(buf); k++, i += 8) {
        unsigned long word = 0;
        memcpy(&word, buf + i, 8);
        if (!heap_ptr(word)) continue;
        unsigned long inner = read_u64(pid, word);
        char name[64];
        if (!heap_ptr(inner) || !read_utf16_ascii(pid, inner, name, sizeof(name))) continue;
        if (name[0] < 'A' || name[0] > 'Z' || strchr(name, '_') || strchr(name, ' ')) continue;
        snprintf(stat, stat_len, "%s", name);
        return 1;
    }
    return 0;
}

static const char *line_group(int slot, int kind) {
    if (slot == 0) return "implicit";
    if (kind == 1) return "prefix";
    if (kind == 2) return "suffix";
    if (slot == 2) return "enchant";
    return "explicit";
}

static int reading_crafted;

static void push_mod(LiveItem *item, const char *text, const int *rolls, int nrolls, int scale, int slot, int kind, int tier) {
    if (!text || !text[0] || item->nmods >= MAX_MODS) return;
    int stored = item->nmods;
    snprintf(item->mods[stored], sizeof(item->mods[stored]), "%s", text);
    item->nrolls[stored] = nrolls > MAX_ROLLS ? MAX_ROLLS : nrolls;
    for (int v = 0; v < item->nrolls[stored]; v++) item->rolls[stored][v] = rolls[v];
    item->implicit_mod[stored] = slot == 0;
    item->scale_mod[stored] = scale;
    item->mod_kind[stored] = kind;
    item->mod_tier[stored] = tier;
    item->mod_crafted[stored] = reading_crafted;
    snprintf(item->mod_group[stored], sizeof(item->mod_group[stored]), "%s", line_group(slot, kind));
    item->nmods++;
}

#include "mod_catalog.inc"

static unsigned char *mod_blob;
static size_t mod_blob_len;
static uint32_t mod_count;

static uint32_t mod_u32(const unsigned char *p) {
    uint32_t value;
    memcpy(&value, p, 4);
    return value;
}

static int32_t mod_i32(const unsigned char *p) {
    int32_t value;
    memcpy(&value, p, 4);
    return value;
}

static int load_mod_lines(void) {
    static int tried = 0;
    if (tried) return mod_blob != NULL;
    tried = 1;
    char path[640];
    path[0] = '\0';
    char exe[512];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
    if (n > 0) {
        exe[n] = '\0';
        char *slash = strrchr(exe, '/');
        if (slash) {
            *slash = '\0';
            snprintf(path, sizeof(path), "%s/mod_lines.dat", exe);
        }
    }
    FILE *file = path[0] ? fopen(path, "rb") : NULL;
    if (!file) file = fopen("native/reader/mod_lines.dat", "rb");
    if (!file) return 0;
    if (fseek(file, 0, SEEK_END) != 0) {
        fclose(file);
        return 0;
    }
    long size = ftell(file);
    if (size < 16 || fseek(file, 0, SEEK_SET) != 0) {
        fclose(file);
        return 0;
    }
    unsigned char *buf = malloc((size_t)size);
    if (!buf || fread(buf, 1, (size_t)size, file) != (size_t)size) {
        free(buf);
        fclose(file);
        return 0;
    }
    fclose(file);
    if (memcmp(buf, "MDL1", 4) != 0) {
        free(buf);
        return 0;
    }
    mod_count = mod_u32(buf + 4);
    uint32_t index_off = mod_u32(buf + 8);
    if (index_off != 16 || (size_t)index_off + (size_t)mod_count * 12 > (size_t)size) {
        free(buf);
        return 0;
    }
    mod_blob = buf;
    mod_blob_len = (size_t)size;
    return 1;
}

static int mod_id_cmp(const char *id, size_t id_len, uint32_t off, uint32_t len) {
    if ((size_t)off + len > mod_blob_len) return -1;
    size_t n = id_len < len ? id_len : len;
    int cmp = memcmp(id, mod_blob + off, n);
    if (cmp != 0) return cmp;
    if (id_len < len) return -1;
    if (id_len > len) return 1;
    return 0;
}

static const unsigned char *find_mod_record(const char *id) {
    if (!id || !id[0] || !load_mod_lines() || mod_count == 0) return NULL;
    size_t id_len = strlen(id);
    uint32_t lo = 0;
    uint32_t hi = mod_count;
    while (lo < hi) {
        uint32_t mid = lo + (hi - lo) / 2;
        const unsigned char *entry = mod_blob + 16 + (size_t)mid * 12;
        int cmp = mod_id_cmp(id, id_len, mod_u32(entry), mod_u32(entry + 4));
        if (cmp == 0) return mod_blob + mod_u32(entry + 8);
        if (cmp < 0) hi = mid;
        else lo = mid + 1;
    }
    return NULL;
}

static unsigned char *mod_names;
static size_t mod_names_len;
static uint32_t mod_name_count;

static int load_mod_names(void) {
    static int tried = 0;
    if (tried) return mod_names != NULL;
    tried = 1;
    char path[640];
    path[0] = '\0';
    char exe[512];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
    if (n > 0) {
        exe[n] = '\0';
        char *slash = strrchr(exe, '/');
        if (slash) {
            *slash = '\0';
            snprintf(path, sizeof(path), "%s/mod_names.dat", exe);
        }
    }
    FILE *file = path[0] ? fopen(path, "rb") : NULL;
    if (!file) file = fopen("native/reader/mod_names.dat", "rb");
    if (!file) return 0;
    if (fseek(file, 0, SEEK_END) != 0) {
        fclose(file);
        return 0;
    }
    long size = ftell(file);
    if (size < 16 || fseek(file, 0, SEEK_SET) != 0) {
        fclose(file);
        return 0;
    }
    unsigned char *buf = malloc((size_t)size);
    if (!buf || fread(buf, 1, (size_t)size, file) != (size_t)size) {
        free(buf);
        fclose(file);
        return 0;
    }
    fclose(file);
    if (memcmp(buf, "MNM1", 4) != 0) {
        free(buf);
        return 0;
    }
    mod_name_count = mod_u32(buf + 4);
    if (16 + (size_t)mod_name_count * 16 > (size_t)size) {
        free(buf);
        return 0;
    }
    mod_names = buf;
    mod_names_len = (size_t)size;
    return 1;
}

/* Skill indexes and passive hashes are names, not amounts. 0 when this handler has no name. */
static int mod_name_copy(int handler, int value, char *out, size_t out_len) {
    if (!load_mod_names() || out_len == 0) return 0;
    int lo = 0;
    int hi = (int)mod_name_count - 1;
    while (lo <= hi) {
        int mid = lo + (hi - lo) / 2;
        const unsigned char *row = mod_names + 16 + (size_t)mid * 16;
        int row_handler = row[0];
        int32_t row_value = mod_i32(row + 4);
        if (row_handler < handler || (row_handler == handler && row_value < value)) lo = mid + 1;
        else if (row_handler > handler || row_value > value) hi = mid - 1;
        else {
            uint32_t off = mod_u32(row + 8);
            unsigned len = (unsigned)row[12] | ((unsigned)row[13] << 8);
            if ((size_t)off + len > mod_names_len || len + 1 > out_len) return 0;
            memcpy(out, mod_names + off, len);
            out[len] = '\0';
            return out[0] != '\0';
        }
    }
    return 0;
}

static int mod_apply_handler(int value, int handler, char *out, size_t out_len, int show_sign) {
    if (handler >= 31) {
        if (mod_name_copy(handler, value, out, out_len)) return 1;
    }
    double number = value;
    int places = 0;
    int trim = 0;
    switch (handler) {
    case 1: number = -value; break;
    case 2: number = value / 60.0; places = 2; trim = 1; break;
    case 3: number = value / 60.0; break;
    case 4: number = value / 60.0; places = 1; break;
    case 5: number = value / 60.0; places = 2; break;
    case 6: number = value / 60.0; places = 2; trim = 1; break;
    case 7: number = value / 1000.0; places = 2; trim = 1; break;
    case 8: number = value / 1000.0; break;
    case 9: number = value / 1000.0; places = 1; break;
    case 10: number = value / 1000.0; places = 2; break;
    case 11: number = value / 1000.0; places = 2; trim = 1; break;
    case 12: number = value / 100.0; break;
    case 13: number = value / 100.0; places = 1; break;
    case 14: number = value / 100.0; places = 2; break;
    case 15: number = value / 100.0; places = 2; trim = 1; break;
    case 16: number = -value / 100.0; break;
    case 17: number = value / 10.0; break;
    case 18: number = value / 10.0; places = 1; break;
    case 19: number = value / 10.0; places = 1; trim = 1; break;
    case 20: number = value * 2.0; break;
    case 21: number = value * -2.0; break;
    case 22: number = value * 20.0; break;
    case 23: number = value / 10.0; places = 2; trim = 1; break;
    case 24: number = value / 2.0; break;
    case 25: number = value / 5.0; break;
    case 26: number = value / 50.0; break;
    case 27: number = value / 15.0; break;
    case 28: number = value + 1.0; break;
    case 29: number = value - 1.0; break;
    case 30: number = value + 200.0; break;
    default: number = value; break;
    }
    if (places <= 0) snprintf(out, out_len, "%s%d", show_sign && number >= 0 ? "+" : "", (int)(number >= 0 ? number + 0.5 : number - 0.5));
    else {
        char tmp[64];
        snprintf(tmp, sizeof(tmp), "%.*f", places, number);
        if (trim) {
            char *dot = strchr(tmp, '.');
            if (dot) {
                char *end = tmp + strlen(tmp);
                while (end > dot && end[-1] == '0') *--end = '\0';
                if (end > dot && end[-1] == '.') *--end = '\0';
            }
        }
        snprintf(out, out_len, "%s%s", show_sign && tmp[0] != '-' ? "+" : "", tmp);
    }
    return 1;
}

static int mod_fill_template(const char *templ, const char numbers[][128], int nnumbers, char *out, size_t out_len) {
    size_t used = 0;
    for (const char *p = templ; *p && used + 1 < out_len; ) {
        if (p[0] == '{' && p[1] >= '0' && p[1] <= '9' && p[2] == '}') {
            int index = p[1] - '0';
            const char *num = index < nnumbers ? numbers[index] : "";
            for (const char *q = num; *q && used + 1 < out_len; q++) out[used++] = *q;
            p += 3;
            continue;
        }
        out[used++] = *p++;
    }
    out[used] = '\0';
    return used > 0;
}

static const unsigned char *mod_need(const unsigned char *p, const unsigned char *end, size_t n) {
    if (!p || p < mod_blob || p > end || (size_t)(end - p) < n) return NULL;
    return p;
}

/* 1 when the id is in the table (lines may still be empty). -1 when it is not. */
static int mod_lines_apply(LiveItem *item, const char *id, const int *rolls, int nrolls, int slot, int kind, int tier) {
    const unsigned char *rec = find_mod_record(id);
    const unsigned char *end = mod_blob + mod_blob_len;
    if (!rec) return -1;
    const unsigned char *p = mod_need(rec, end, 1);
    if (!p) return -1;
    int ngroups = *p++;
    int pushed = 0;
    for (int group = 0; group < ngroups; group++) {
        p = mod_need(p, end, 1);
        if (!p) return pushed ? 1 : 0;
        int nvars = *p++;
        int wrote = 0;
        for (int var = 0; var < nvars; var++) {
            p = mod_need(p, end, 1);
            if (!p) return pushed ? 1 : 0;
            int nstats = *p++;
            char numbers[8][128];
            int ok = nstats <= 8;
            for (int stat = 0; stat < nstats; stat++) {
                p = mod_need(p, end, 12);
                if (!p) return pushed ? 1 : 0;
                int roll = p[0];
                int handler = p[1];
                int format = p[2];
                int negated = p[3];
                int32_t minv = mod_i32(p + 4);
                int32_t maxv = mod_i32(p + 8);
                p += 12;
                if (!ok) continue;
                int value;
                if (roll == 255) value = 0;
                else if (roll >= nrolls) {
                    ok = 0;
                    continue;
                } else value = rolls[roll];
                int match = value >= minv && value <= maxv;
                if (negated) match = !match;
                if (!match) ok = 0;
                else if (format == 2) numbers[stat][0] = '\0';
                else mod_apply_handler(value, handler, numbers[stat], sizeof(numbers[stat]), format == 1);
            }
            p = mod_need(p, end, 2);
            if (!p) return pushed ? 1 : 0;
            int text_len = (int)p[0] | ((int)p[1] << 8);
            p += 2;
            p = mod_need(p, end, (size_t)text_len);
            if (!p) return pushed ? 1 : 0;
            if (ok && !wrote) {
                char text[512];
                int copy_len = text_len;
                if ((size_t)copy_len >= sizeof(text)) copy_len = (int)sizeof(text) - 1;
                memcpy(text, p, (size_t)copy_len);
                text[copy_len] = '\0';
                char line[240];
                if (mod_fill_template(text, numbers, nstats, line, sizeof(line))) {
                    char *start = line;
                    while (*start) {
                        char *nl = strchr(start, '\n');
                        if (nl) *nl = '\0';
                        if (start[0]) {
                            push_mod(item, start, NULL, 0, 0, slot, kind, tier);
                            pushed++;
                        }
                        if (!nl) break;
                        start = nl + 1;
                    }
                    wrote = 1;
                }
            }
            p += text_len;
        }
    }
    return 1;
}

static int is_crafted_mod(const char *id, int kind, int32_t lo, int32_t hi) {
    int tier = 0;
    if (!id || (kind != 1 && kind != 2)) return 0;
    if (strncmp(id, "Essence", 7) == 0) return 1;
    if (strncmp(id, "Tower", 5) == 0 || strncmp(id, "Map", 3) == 0) return 0;
    mod_tier_of(id, &tier);
    return tier == 0 && lo != 0 && lo == hi;
}

static const char *tower_template(const char *id) {
    static const struct {
        const char *prefix;
        const char *templ;
    } table[] = {
        {"TowerAddIrradiatedToMapsImplicit", "Adds Irradiated to a Map {0} use remaining"},
        {"TowerAddBreachToMapsImplicit", "Adds an Otherworldy Breach to a Map {0} use remaining"},
        {"TowerAddDeliriumToMapsImplicit", "Adds a Mirror of Delirium to a Map {0} use remaining"},
        {"TowerAddExpeditionToMapsImplicit", "Adds a Kalguuran Expedition to a Map {0} use remaining"},
        {"TowerAddIncursionToMapsImplicit", "Adds Vaal Beacons to a Map {0} use remaining"},
        {"TowerAddRitualToMapsImplicit", "Adds Ritual Altars to a Map {0} use remaining"},
        {"TowerAddAbyssToMapsImplicit", "Adds Abysses to a Map {0} use remaining"},
        {"TowerAddMapBossesToMapsImplicit", "Empowers the Map Boss of a Map {0} use remaining"},
        {"TowerMonsterEffectiveness", "Monsters have {0}% increased Effectiveness"},
        {"TowerExperienceGainIncrease", "{0}% increased Experience gain in Map"},
        {"TowerDroppedItemRarityIncrease", "{0}% increased Rarity of Items found in Map"},
        {"TowerDroppedGoldIncrease", "{0}% increased Gold found in Map (Gold Piles)"},
        {"TowerMapDroppedMapsIncrease", "{0}% increased Quantity of Waystones found in Map"},
        {"TowerMonsterRarityIncrease", "Map has {0}% increased Monster Rarity"},
        {"TowerMagicPackIncrease", "Map has {0}% increased Magic Monsters"},
        {"TowerRarePackIncrease", "Map has {0}% increased number of Rare Monsters"},
        {"TowerPackSizeIncrease", "{0}% increased Pack Size in Map"},
        {"TowerRareChestCount", "Map contains {0} additional Rare Chests"},
        {"TowerAdditionalShrineChance", "Map has {0}% increased chance to contain Shrines"},
        {"TowerAdditionalEssenceChance", "Map has {0}% increased chance to contain Essences"},
        {"TowerAdditionalExileChance", "Map has {0}% increased chance to contain Rogue Exiles"},
        {"TowerAdditionalSpiritChance", "Map has {0}% increased chance to contain Azmeri Spirits"},
        {"TowerAdditionalAzmeriWisp", "Map contains {0} additional Azmeri Spirit"},
        {"TowerMapBossQuantity", "{0}% increased Quantity of Items dropped by Map Bosses"},
        {"TowerMapBossRarity", "{0}% increased Rarity of Items dropped by Map Bosses"},
        {"TowerMapBossWaystoneChance", "{0}% increased Quantity of Waystones dropped by Map Bosses"},
        {"TowerMapBossExperience", "Map Bosses grant {0}% increased Experience"},
    };
    for (size_t i = 0; i < sizeof(table) / sizeof(table[0]); i++) {
        if (strncmp(id, table[i].prefix, strlen(table[i].prefix)) == 0) return table[i].templ;
    }
    return NULL;
}

static const char *tower_fixed(const char *id) {
    if (strncmp(id, "TowerAdditionalShrine", 21) == 0 && !strstr(id, "Chance")) return "Map contains an additional Shrine";
    return NULL;
}

static void read_mods(pid_t pid, unsigned long mods, LiveItem *item) {
    load_descriptions(pid);
    unsigned char header[5 * 24];
    if (!read_mem(pid, mods + 0xA0, header, sizeof(header))) return;
    for (int slot = 0; slot < 5 && item->nmods < MAX_MODS; slot++) {
        unsigned long begin = 0;
        unsigned long end = 0;
        memcpy(&begin, header + slot * 24, 8);
        memcpy(&end, header + slot * 24 + 8, 8);
        if (!heap_ptr(begin) || end <= begin || (end - begin) % 0x40) continue;
        unsigned long count = (end - begin) / 0x40;
        if (count == 0 || count > 16) continue;
        for (unsigned long i = 0; i < count && item->nmods < MAX_MODS; i++) {
            unsigned long rec = begin + i * 0x40;
            unsigned char elem[0x40];
            if (!read_mem(pid, rec, elem, sizeof(elem))) break;
            unsigned long row_ptr = 0;
            memcpy(&row_ptr, elem + 0x28, 8);
            if (!heap_ptr(row_ptr)) continue;
            unsigned long text = read_u64(pid, row_ptr);
            if (!heap_ptr(text)) continue;
            char id[80];
            if (!read_utf16_ascii(pid, text, id, sizeof(id))) continue;
            if (!isalpha((unsigned char)id[0])) continue;
            int rolls[MAX_ROLLS];
            int nrolls = 0;
            unsigned long vbegin = 0;
            unsigned long vend = 0;
            memcpy(&vbegin, elem, 8);
            memcpy(&vend, elem + 8, 8);
            if (heap_ptr(vbegin) && vend > vbegin && (vend - vbegin) % 4 == 0) {
                nrolls = (int)((vend - vbegin) / 4);
                if (nrolls > MAX_ROLLS) nrolls = MAX_ROLLS;
                if (nrolls > 0 && !read_mem(pid, vbegin, rolls, (size_t)nrolls * 4)) nrolls = 0;
            }
            if (nrolls <= 0) {
                int32_t packed = 0;
                memcpy(&packed, elem + 0x18, 4);
                rolls[0] = packed;
                nrolls = 1;
            }
            char stat[64];
            stat[0] = '\0';
            read_stat_name(pid, text, stat, sizeof(stat));
            int scale = strstr(stat, "Leech") != NULL;
            int kind = slot == 0 ? 0 : (int)read_u8(pid, row_ptr + 0x6A);
            int32_t range_lo = 0;
            int32_t range_hi = 0;
            read_mem(pid, row_ptr + 0x7C, &range_lo, 4);
            read_mem(pid, row_ptr + 0x80, &range_hi, 4);
            reading_crafted = is_crafted_mod(id, kind, range_lo, range_hi);
            int tier = 0;
            mod_tier_of(id, &tier);
            if (slot == 0) tier = 0;
            if (mod_lines_apply(item, id, rolls, nrolls, slot, kind, tier) >= 0) continue;
            if (strcmp(stat, "LifeRegeneration") == 0 && nrolls >= 1) {
                int tenths = (int)((rolls[0] * 10 + (rolls[0] < 0 ? -30 : 30)) / 60);
                int frac = abs(tenths % 10);
                char line[160];
                if (tenths < 0 && tenths / 10 == 0) snprintf(line, sizeof(line), "-0.%d Life Regeneration per second", frac);
                else snprintf(line, sizeof(line), "%d.%d Life Regeneration per second", tenths / 10, frac);
                int stored = tenths * 10;
                push_mod(item, line, &stored, 1, 1, slot, kind, tier);
                continue;
            }
            if (strcmp(stat, "LightRadiusAndManaRegeneration") == 0 && nrolls >= 2) {
                char regen[160];
                char light[160];
                int regen_roll = rolls[1];
                int light_roll = rolls[0];
                apply_description("{0}% increased Mana Regeneration Rate", &regen_roll, 1, 0, regen, sizeof(regen));
                apply_description("{0}% increased Light Radius", &light_roll, 1, 0, light, sizeof(light));
                push_mod(item, regen, &regen_roll, 1, 0, slot, kind, tier);
                push_mod(item, light, &light_roll, 1, 0, slot, kind, tier);
                continue;
            }
            if (nrolls >= 2 && (strcmp(stat, "LocalIncreasedPhysicalDamagePercentAndAccuracyRating") == 0 || strcmp(stat, "BaseLocalDefencesAndLife") == 0 || strcmp(stat, "BaseLocalDefencesAndMana") == 0)) {
                char first[160];
                char second[160];
                int left = rolls[0];
                int right = rolls[1];
                const char *second_templ = "{0}% increased Accuracy Rating";
                if (strcmp(stat, "BaseLocalDefencesAndLife") == 0) second_templ = "{0}% increased maximum Life";
                if (strcmp(stat, "BaseLocalDefencesAndMana") == 0) second_templ = "{0}% increased maximum Mana";
                apply_description(strcmp(stat, "LocalIncreasedPhysicalDamagePercentAndAccuracyRating") == 0 ? "{0}% increased Physical Damage" : "{0}% increased Energy Shield", &left, 1, 0, first, sizeof(first));
                apply_description(second_templ, &right, 1, 0, second, sizeof(second));
                push_mod(item, first, &left, 1, 0, slot, kind, tier);
                push_mod(item, second, &right, 1, 0, slot, kind, tier);
                continue;
            }
            if (strstr(id, "RingImplicitPhysicalDamage") && nrolls >= 2) {
                char line[160];
                apply_description("Adds {0} to {1} Physical Damage to Attacks", rolls, nrolls, 0, line, sizeof(line));
                push_mod(item, line, rolls, nrolls, 0, slot, kind, tier);
                continue;
            }
            if (nrolls == 1 && rolls[0] < 0 && (strcmp(stat, "ItemFoundRarityIncrease") == 0 || strcmp(stat, "ItemFoundRarityIncreasePrefix") == 0)) {
                char line[160];
                int shown = -rolls[0];
                apply_description("{0}% reduced Rarity of Items found", &shown, 1, 0, line, sizeof(line));
                push_mod(item, line, &shown, 1, 0, slot, kind, tier);
                continue;
            }
            const char *skill_level = NULL;
            if (strncmp(id, "GlobalSpellGemsLevel", 20) == 0) skill_level = "+{0} to Level of all Spell Skills";
            else if (strncmp(id, "GlobalMeleeSkillGemLevel", 24) == 0) skill_level = "+{0} to Level of all Melee Skills";
            else if (strncmp(id, "GlobalProjectileSkillGemLevel", 29) == 0) skill_level = "+{0} to Level of all Projectile Skills";
            else if (strncmp(id, "GlobalMinionSpellSkillGemLevel", 30) == 0) skill_level = "+{0} to Level of all Minion Skills";
            if (skill_level && nrolls >= 1) {
                char line[160];
                apply_description(skill_level, rolls, 1, 0, line, sizeof(line));
                push_mod(item, line, rolls, 1, 0, slot, kind, tier);
                continue;
            }
            if (nrolls >= 1) {
                const char *tower = tower_template(id);
                if (tower) {
                    char line[160];
                    apply_description(tower, rolls, 1, 0, line, sizeof(line));
                    push_mod(item, line, rolls, 1, 0, slot, kind, slot == 0 ? 0 : tier);
                    continue;
                }
            }
            if (tower_fixed(id)) {
                push_mod(item, tower_fixed(id), rolls, 0, 0, slot, kind, tier);
                continue;
            }
            if (strcmp(stat, "MapAdditionalStrongbox") == 0 && nrolls >= 1) {
                const char *strongbox = strstr(id, "Chance")
                    ? "Map has {0}% increased chance to contain Strongboxes"
                    : "Map contains {0} additional Strongboxes";
                char line[160];
                apply_description(strongbox, rolls, 1, 0, line, sizeof(line));
                push_mod(item, line, rolls, 1, 0, slot, kind, tier);
                continue;
            }
            if (strcmp(stat, "MapAdditionalStoneCircle") == 0 && nrolls >= 1) {
                if (strstr(id, "Chance")) {
                    char line[160];
                    apply_description("Map has {0}% increased chance to contain a Summoning Circle", rolls, 1, 0, line, sizeof(line));
                    push_mod(item, line, rolls, 1, 0, slot, kind, tier);
                } else {
                    push_mod(item, "Map contains an additional Summoning Circle", rolls, 0, 0, slot, kind, tier);
                }
                continue;
            }
            const char *templ = NULL;
            if (stat[0] && nrolls == 1 && !strstr(id, "NoCritical")) templ = compose_stat(stat);
            if (!templ && stat[0]) templ = choose_description(stat, nrolls, id);
            char line[160];
            if (templ) apply_description(templ, rolls, nrolls, scale, line, sizeof(line));
            else if (catalog_expand(item, id, rolls, nrolls, slot, kind, tier)) continue;
            else snprintf(line, sizeof(line), "%s", id);
            push_mod(item, line, rolls, nrolls, scale, slot, kind, tier);
        }
    }
}

static const char *special_title(const char *leaf) {
    static const struct {
        const char *key;
        const char *title;
    } table[] = {
        {"GenericAugment", "Irradiated Tablet"},
        {"BreachAugment", "Breach Tablet"},
        {"DeliriumAugment", "Delirium Tablet"},
        {"RitualAugment", "Ritual Tablet"},
        {"ExpeditionAugment", "Expedition Tablet"},
        {"IncursionAugment", "Incursion Tablet"},
        {"AbyssAugment", "Abyss Tablet"},
        {"MapBossAugment", "Boss Tablet"},
        {"SanctumKey", "Barya"},
        {"UltimatumKey", "Ultimatum Key"},
        {"CurrencyBreachFragment", "Breach Fragment"},
        {"CurrencyBreachShard", "Breach Splinter"},
        {"CurrencyAfflictionShard", "Simulacrum Splinter"},
        {"TrialmasterKey", "Trialmaster Key"},
    };
    for (size_t i = 0; i < sizeof(table) / sizeof(table[0]); i++) {
        if (strstr(leaf, table[i].key)) return table[i].title;
    }
    return NULL;
}

static int read_base_name(pid_t pid, unsigned long image, unsigned long item, char *out, size_t out_len) {
    unsigned long base = component_by_name(pid, item, image, "Base");
    unsigned long row = heap_ptr(base) ? read_u64(pid, base + 0x10) : 0;
    if (!heap_ptr(row)) return 0;
    return read_wstring(pid, row + 0x30, out, out_len);
}

static int read_generated_name(pid_t pid, unsigned long mods, char *out, size_t out_len) {
    if (!heap_ptr(mods) || out_len == 0) return 0;
    unsigned long begin = read_u64(pid, mods + 0x18);
    unsigned long end = read_u64(pid, mods + 0x20);
    if (!heap_ptr(begin) || end <= begin || (end - begin) % 0x10) return 0;
    unsigned long count = (end - begin) / 0x10;
    if (count == 0 || count > 4) return 0;
    size_t written = 0;
    out[0] = '\0';
    for (unsigned long i = 0; i < count; i++) {
        unsigned long word = read_u64(pid, begin + i * 0x10);
        char text[96];
        unsigned long text_ptr = heap_ptr(word) ? read_u64(pid, word + 0x30) : 0;
        int got = heap_ptr(text_ptr) && read_utf16_ascii(pid, text_ptr, text, sizeof(text));
        if (!got) got = heap_ptr(word) && read_wstring(pid, word + 0x30, text, sizeof(text));
        if (!got) return 0;
        for (const char *p = text; *p && written + 1 < out_len; p++) {
            if (*p == ' ' && (written == 0 || out[written - 1] == ' ')) continue;
            out[written++] = *p;
        }
        out[written] = '\0';
    }
    return written > 0;
}

static int trial_kind(const LiveItem *item) {
    if (strstr(item->name, "Test of ") || strstr(item->base, "Test of ")) return 0;
    if (strcmp(item->name, "Djinn Barya") == 0 || strcmp(item->base, "Djinn Barya") == 0) return 1;
    if (strcmp(item->name, "Inscribed Ultimatum") == 0 || strcmp(item->base, "Inscribed Ultimatum") == 0) return 2;
    return 0;
}

static int parse_prefixed_int(const char *text, const char *prefix) {
    size_t n = strlen(prefix);
    if (strncmp(text, prefix, n) != 0) return 0;
    return atoi(text + n);
}

static void take_trial_line(LiveItem *item, const char *text) {
    int area = parse_prefixed_int(text, "Area Level:");
    int trials = parse_prefixed_int(text, "Number of Trials:");
    if (area > 0 && area <= 100) item->area_level = area;
    if (trials > 0 && trials <= 10) item->trials = trials;
    if (strcmp(text, "Deadly") == 0 || strncmp(text, "Deadly ", 7) == 0) snprintf(item->hint, sizeof(item->hint), "Deadly");
    else if (strcmp(text, "Victorious") == 0 || strncmp(text, "Victorious ", 11) == 0) snprintf(item->hint, sizeof(item->hint), "Victorious");
    else if (strcmp(text, "Cowardly") == 0 || strncmp(text, "Cowardly ", 9) == 0) snprintf(item->hint, sizeof(item->hint), "Cowardly");
}

static int plausible_trials(int kind, int trials) {
    if (kind == 1) return trials >= 1 && trials <= 4;
    if (kind == 2) return trials >= 1 && trials <= 10;
    return 0;
}

static void read_trial_hint(pid_t pid, unsigned long component, LiveItem *item) {
    if (item->hint[0]) return;
    for (unsigned off = 0x10; off <= 0x80; off += 8) {
        unsigned long ptr = read_u64(pid, component + off);
        char text[48];
        int got = 0;
        if (heap_ptr(ptr)) {
            got = read_wstring(pid, ptr, text, sizeof(text)) || read_utf16_ascii(pid, ptr, text, sizeof(text));
            if (!got) {
                unsigned long nested = read_u64(pid, ptr + 0x30);
                if (heap_ptr(nested)) got = read_wstring(pid, nested, text, sizeof(text)) || read_utf16_ascii(pid, nested, text, sizeof(text));
            }
        }
        if (!got) continue;
        take_trial_line(item, text);
        if (item->hint[0]) return;
    }
}

static void read_trial_component(pid_t pid, unsigned long component, int kind, LiveItem *item) {
    if (!heap_ptr(component)) return;
    int area = (int)read_u32(pid, component + 0x10);
    int trials = (int)read_u32(pid, component + 0x14);
    if (area < 1 || area > 100) area = read_u8(pid, component + 0x10);
    if (!plausible_trials(kind, trials)) trials = read_u8(pid, component + 0x14);
    if (area >= 1 && area <= 100 && item->area_level == 0) item->area_level = area;
    if (plausible_trials(kind, trials) && item->trials == 0) item->trials = trials;
    if (kind == 2) read_trial_hint(pid, component, item);
}

static void walk_trial_components(pid_t pid, unsigned long entity, unsigned long image, int kind, LiveItem *item) {
    if (!heap_ptr(entity)) return;
    unsigned long details = read_u64(pid, entity + 0x08);
    if (!heap_ptr(details)) return;
    unsigned long lookup = read_u64(pid, details + 0x28);
    if (!heap_ptr(lookup)) return;
    unsigned long begin = read_u64(pid, lookup + 0x28);
    unsigned long end = read_u64(pid, lookup + 0x30);
    if (!data_ptr(begin, image) || end <= begin) return;
    unsigned long size = end - begin;
    if (size > 64UL * 0x10 || size % 0x10) return;
    unsigned long list_begin = read_u64(pid, entity + 0x10);
    unsigned long list_end = read_u64(pid, entity + 0x18);
    if (!heap_ptr(list_begin) || list_end <= list_begin) return;
    unsigned long list_count = (list_end - list_begin) / 8;
    unsigned char *buf = malloc(size);
    if (!buf) return;
    if (!read_mem(pid, begin, buf, size)) {
        free(buf);
        return;
    }
    for (unsigned long off = 0; off + 0x10 <= size; off += 0x10) {
        unsigned long name_ptr = 0;
        uint32_t index = 0;
        memcpy(&name_ptr, buf + off, 8);
        memcpy(&index, buf + off + 8, 4);
        if ((unsigned long)index >= list_count) continue;
        char name[48];
        name[0] = '\0';
        if (data_ptr(name_ptr, image)) {
            if (!read_mem(pid, name_ptr, name, sizeof(name) - 1)) continue;
            name[sizeof(name) - 1] = '\0';
        }
        if (!name[0]) continue;
        unsigned long component = read_u64(pid, list_begin + (unsigned long)index * 8);
        int named = strcmp(name, "UltimatumTrial") == 0 || strcmp(name, "Sanctum") == 0 || strcmp(name, "SanctumKey") == 0
            || strcmp(name, "ItemisedSanctum") == 0 || strcmp(name, "SanctumTrial") == 0 || strcmp(name, "TrialCoin") == 0;
        if (!named) continue;
        read_trial_component(pid, component, kind, item);
        if (item->area_level && item->trials && (kind != 2 || item->hint[0])) break;
    }
    free(buf);
}

static void read_trial_fields(pid_t pid, unsigned long image, unsigned long item_ptr, LiveItem *item) {
    int kind = trial_kind(item);
    if (!kind) return;
    for (int i = 0; i < item->nmods; i++) take_trial_line(item, item->mods[i]);
    static const char *names[] = {"UltimatumTrial", "Sanctum", "SanctumKey", "ItemisedSanctum", "SanctumTrial", "TrialCoin"};
    for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
        unsigned long component = component_by_name(pid, item_ptr, image, names[i]);
        if (component) read_trial_component(pid, component, kind, item);
    }
    if (!item->area_level || !item->trials || (kind == 2 && !item->hint[0])) {
        walk_trial_components(pid, item_ptr, image, kind, item);
    }
}

static int fill_item(pid_t pid, unsigned long image, unsigned long item_ptr, int x, int y, int w, int h, int tab, uint32_t id, LiveItem *out) {
    char path[180];
    if (!read_item_path(pid, item_ptr, path, sizeof(path))) return 0;
    memset(out, 0, sizeof(*out));
    const char *leaf = strrchr(path, '/');
    leaf = leaf ? leaf + 1 : path;
    pretty_segment(leaf, out->base, sizeof(out->base));
    snprintf(out->name, sizeof(out->name), "%s", out->base);
    char display[96];
    if (read_base_name(pid, image, item_ptr, display, sizeof(display))) {
        snprintf(out->name, sizeof(out->name), "%s", display);
        snprintf(out->base, sizeof(out->base), "%s", display);
    } else {
        const char *special = special_title(leaf);
        if (special) {
            snprintf(out->name, sizeof(out->name), "%s", special);
            snprintf(out->base, sizeof(out->base), "%s", special);
        }
    }
    class_from_path(path, out->item_class, sizeof(out->item_class));
    snprintf(out->rarity, sizeof(out->rarity), "Normal");
    if (!path_is_tablet(path) && strstr(path, "/Currency/")) snprintf(out->rarity, sizeof(out->rarity), "Currency");
    else if (strstr(path, "/Gems/")) snprintf(out->rarity, sizeof(out->rarity), "Gem");
    out->x = x;
    out->y = y;
    out->w = w;
    out->h = h;
    out->tab = tab;
    out->stack = 1;
    out->identified = 1;
    snprintf(out->id, sizeof(out->id), "%d-%u", tab, id);
    unsigned long mods = component_by_name(pid, item_ptr, image, "Mods");
    if (mods) {
        static const char *names[] = {"Normal", "Magic", "Rare", "Unique", "Gem", "Currency", "Quest", "Prophecy"};
        uint32_t rarity = read_u32(pid, mods + 0x94);
        if (rarity < 8) snprintf(out->rarity, sizeof(out->rarity), "%s", names[rarity]);
        uint32_t ilvl = read_u32(pid, mods + 0x240);
        if (ilvl < 100) out->ilvl = (int)ilvl;
        out->identified = read_u8(pid, mods + 0x90) != 0;
        read_mods(pid, mods, out);
        if ((strcmp(out->rarity, "Magic") == 0 || strcmp(out->rarity, "Rare") == 0 || strcmp(out->rarity, "Unique") == 0) &&
            read_generated_name(pid, mods, display, sizeof(display))) {
            snprintf(out->name, sizeof(out->name), "%s", display);
        }
    }
    unsigned long stack = component_by_name(pid, item_ptr, image, "Stack");
    if (stack) {
        uint32_t count = read_u32(pid, stack + 0x18);
        if (count > 0 && count < 1000000) out->stack = (int)count;
    }
    unsigned long base = component_by_name(pid, item_ptr, image, "Base");
    if (base) out->corrupted = (read_u8(pid, base + 0xC7) & 0x01) != 0;
    snprintf(out->icon, sizeof(out->icon), "%s", icon_for(path, out->rarity));
    if (strstr(leaf, "SanctumKey") || strstr(leaf, "UltimatumKey")) snprintf(out->icon, sizeof(out->icon), "currency");
    read_trial_fields(pid, image, item_ptr, out);
    return 1;
}

static int walk_inventory(pid_t pid, unsigned long image, unsigned long container, int tab, LiveItem *items, int *count, int max_items) {
    int width = (int)read_u32(pid, container + GRID_W_OFF);
    int height = (int)read_u32(pid, container + GRID_H_OFF);
    if (width <= 0 || height <= 0 || width > 512 || height > 256) {
        width = 24;
        height = 24;
    }
    unsigned long sentinel = read_u64(pid, container + MAP_OFF);
    if (!heap_ptr(sentinel)) return 0;
    unsigned long root = read_u64(pid, sentinel + 8);
    if (!heap_ptr(root)) return 0;
    unsigned long node = root;
    for (int guard = 0; guard < 256; guard++) {
        unsigned long left = read_u64(pid, node);
        if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
        node = left;
    }
    int seen = 0;
    unsigned long visited[2048];
    int added = 0;
        while (heap_ptr(node) && node != sentinel && read_u8(pid, node + 0x19) == 0 && seen < 2048 && *count < max_items) {
        for (int i = 0; i < seen; i++) {
            if (visited[i] == node) return added;
        }
        visited[seen++] = node;
        unsigned long value = read_u64(pid, node + 0x28);
        uint32_t id = read_u32(pid, node + 0x20);
        if (heap_ptr(value)) {
            unsigned long item_ptr = read_u64(pid, value);
            int x = (int)read_u32(pid, value + 8);
            int y = (int)read_u32(pid, value + 12);
            int x_end = (int)read_u32(pid, value + 16);
            int y_end = (int)read_u32(pid, value + 20);
            int w = x_end - x;
            int h = y_end - y;
            if (x >= 0 && y >= 0 && x < width && y < height && w > 0 && h > 0 && x + w <= width && y + h <= height && heap_ptr(item_ptr)) {
                if (fill_item(pid, image, item_ptr, x, y, w, h, tab, id, &items[*count])) {
                    (*count)++;
                    added++;
                }
            }
        }
        unsigned long right = read_u64(pid, node + 0x10);
        if (heap_ptr(right) && right != sentinel && read_u8(pid, right + 0x19) == 0) {
            node = right;
            for (int guard = 0; guard < 64; guard++) {
                unsigned long left = read_u64(pid, node);
                if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                node = left;
            }
            continue;
        }
        for (;;) {
            unsigned long parent = read_u64(pid, node + 8);
            if (!heap_ptr(parent) || parent == sentinel) return added;
            if (read_u64(pid, parent + 0x10) == node) {
                node = parent;
                continue;
            }
            node = parent;
            break;
        }
    }
    return added;
}

static int valid_stc(pid_t pid, unsigned long stc, unsigned long *begin_out, int *visible_out, int *count_out) {
    if (!heap_ptr(stc)) return 0;
    unsigned long begin = read_u64(pid, stc + STC_BEGIN_OFF);
    unsigned long end = read_u64(pid, stc + STC_END_OFF);
    if (!heap_ptr(begin) || end < begin) return 0;
    unsigned long span = end - begin;
    if (span == 0 || span % STC_STRIDE) return 0;
    int count = (int)(span / STC_STRIDE);
    if (count < 1 || count > MAX_TABS) return 0;
    int visible = (int)read_u32(pid, stc + STC_VISIBLE_OFF);
    if (visible < 0 || visible >= count) return 0;
    *begin_out = begin;
    *visible_out = visible;
    *count_out = count;
    return 1;
}

static int find_stc(pid_t pid, unsigned long view, unsigned long *stc_out, unsigned long *begin_out, int *visible_out, int *count_out) __attribute__((unused));
static int find_stc(pid_t pid, unsigned long view, unsigned long *stc_out, unsigned long *begin_out, int *visible_out, int *count_out) {
    unsigned long anc = view;
    for (int i = 0; i < 24; i++) {
        anc = read_u64(pid, anc + PARENT_OFF);
        if (!heap_ptr(anc)) return 0;
        if (valid_stc(pid, anc, begin_out, visible_out, count_out)) {
            *stc_out = anc;
            return 1;
        }
    }
    return 0;
}

static void json_string(FILE *out, const char *text) {
    fputc('"', out);
    for (const unsigned char *p = (const unsigned char *)text; *p; p++) {
        if (*p == '"' || *p == '\\') {
            fputc('\\', out);
            fputc((int)*p, out);
        } else if (*p < 0x20) {
            fprintf(out, "\\u%04x", *p);
        } else {
            fputc((int)*p, out);
        }
    }
    fputc('"', out);
}

static void emit_roll(FILE *out, int value, int scale) {
    if (!scale) {
        fprintf(out, "%d", value);
        return;
    }
    int neg = value < 0;
    int mag = abs(value);
    int frac = mag % 100;
    if (frac == 0) fprintf(out, "%s%d", neg ? "-" : "", mag / 100);
    else if (frac % 10 == 0) fprintf(out, "%s%d.%d", neg ? "-" : "", mag / 100, frac / 10);
    else fprintf(out, "%s%d.%02d", neg ? "-" : "", mag / 100, frac);
}

static void emit_mod_array(FILE *out, const LiveItem *item, int implicit) {
    int first = 1;
    for (int pass = 0; pass < (implicit ? 1 : 2); pass++) {
    for (int m = 0; m < item->nmods; m++) {
        if (item->implicit_mod[m] != implicit) continue;
        if (!implicit && (item->mod_kind[m] == 1) != (pass == 0)) continue;
        if (!first) fputc(',', out);
        first = 0;
        fputs("{\"text\":", out);
        json_string(out, item->mods[m]);
        fputs(",\"values\":[", out);
        for (int v = 0; v < item->nrolls[m]; v++) {
            if (v) fputc(',', out);
            emit_roll(out, item->rolls[m][v], item->scale_mod[m]);
        }
        fputc(']', out);
        if (item->mod_tier[m] > 0) fprintf(out, ",\"tier\":%d", item->mod_tier[m]);
        if (item->mod_crafted[m]) fputs(",\"crafted\":true", out);
        fputs(",\"group\":", out);
        json_string(out, item->mod_group[m]);
        fputc('}', out);
    }
    }
}

static int emit_snapshot(pid_t pid, LiveTab *tabs, int ntabs, LiveItem *items, int nitems) {
    char when[32];
    time_t now = time(NULL);
    struct tm tm;
    gmtime_r(&now, &tm);
    strftime(when, sizeof(when), "%Y-%m-%dT%H:%M:%SZ", &tm);
    char *json = NULL;
    size_t json_len = 0;
    FILE *out = open_memstream(&json, &json_len);
    if (!out) return 0;
    fprintf(out, "{\"state\":\"open\",\"snapshot\":{\"id\":\"live-%d\",\"league\":\"\",\"capturedAt\":", pid);
    json_string(out, when);
    fputs(",\"tabs\":[", out);
    for (int i = 0; i < ntabs; i++) {
        if (i) fputc(',', out);
        fprintf(out, "{\"id\":\"tab-%d\",\"name\":", i);
        json_string(out, tabs[i].name);
        fputs(",\"path\":[", out);
        if (tabs[i].folder[0]) json_string(out, tabs[i].folder);
        if (tabs[i].folder[0] && tabs[i].group[0]) fputc(',', out);
        if (tabs[i].group[0]) json_string(out, tabs[i].group);
        fprintf(out, "],\"cols\":%d,\"rows\":%d,\"color\":", tabs[i].cols, tabs[i].rows);
        json_string(out, tabs[i].color);
        fputs(",\"kind\":", out);
        json_string(out, tabs[i].kind);
        fprintf(out, ",\"scanned\":%s}", tabs[i].scanned ? "true" : "false");
    }
    fputs("],\"items\":[", out);
    for (int i = 0; i < nitems; i++) {
        LiveItem *item = &items[i];
        if (i) fputc(',', out);
        fputs("{\"instanceId\":", out);
        json_string(out, item->id);
        fprintf(out, ",\"priceKey\":\"\",\"tabId\":\"tab-%d\",\"tabName\":", item->tab);
        json_string(out, tabs[item->tab].name);
        fputs(",\"tabPath\":[", out);
        if (tabs[item->tab].folder[0]) json_string(out, tabs[item->tab].folder);
        if (tabs[item->tab].folder[0] && tabs[item->tab].group[0]) fputc(',', out);
        if (tabs[item->tab].group[0]) json_string(out, tabs[item->tab].group);
        fprintf(out, "],\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d,\"name\":", item->x, item->y, item->w, item->h);
        json_string(out, item->name);
        fputs(",\"baseType\":", out);
        json_string(out, item->base);
        fputs(",\"rarity\":", out);
        json_string(out, item->rarity);
        fputs(",\"itemClass\":", out);
        json_string(out, item->item_class);
        fprintf(out, ",\"ilvl\":%d,\"stackSize\":%d,\"identified\":%s,\"corrupted\":%s,\"implicits\":[",
                item->ilvl, item->stack, item->identified ? "true" : "false", item->corrupted ? "true" : "false");
        emit_mod_array(out, item, 1);
        fputs("],\"lines\":[", out);
        emit_mod_array(out, item, 0);
        fputs("],\"icon\":", out);
        json_string(out, item->icon);
        if (item->area_level > 0) fprintf(out, ",\"areaLevel\":%d", item->area_level);
        if (item->trials > 0) fprintf(out, ",\"trials\":%d", item->trials);
        if (item->hint[0]) {
            fputs(",\"ultimatumHint\":", out);
            json_string(out, item->hint);
        }
        fputc('}', out);
    }
    fputs("]}}", out);
    fclose(out);
    if (!json) return 0;
    emit(json);
    free(json);
    return 1;
}

__attribute__((unused))
static int grid_of(pid_t pid, unsigned long container, int *w, int *h) {
    if (!heap_ptr(container)) return 0;
    *w = (int)read_u32(pid, container + GRID_W_OFF);
    *h = (int)read_u32(pid, container + GRID_H_OFF);
    return *w > 0 && *h > 0 && *w <= 32 && *h <= 32;
}

static int wide_grid(pid_t pid, unsigned long container, int *w, int *h) {
    if (!heap_ptr(container)) return 0;
    *w = (int)read_u32(pid, container + GRID_W_OFF);
    *h = (int)read_u32(pid, container + GRID_H_OFF);
    return *w > 0 && *h > 0 && *w <= 512 && *h <= 256;
}

#define SIDEBAR_STRIDE 0xB0UL
#define SIDEBAR_MARKER_OFF 0x40UL
#define SIDEBAR_COLOR_OFF 0x90UL
#define SIDEBAR_KIND_OFF 0x48UL
#define SIDEBAR_INV_OFF 0xA0UL
#define FOLDER_LINK_OFF 0xB80UL

static int is_boss_folder(const char *name) {
    return name && (strcmp(name, "Boss/Tablets") == 0 || strcmp(name, "Frags/Tablets") == 0);
}

static void tab_color(pid_t pid, unsigned long at, char *out, size_t out_len) {
    uint32_t bgra = read_u32(pid, at + SIDEBAR_COLOR_OFF);
    unsigned b = bgra & 0xffu;
    unsigned g = (bgra >> 8) & 0xffu;
    unsigned r = (bgra >> 16) & 0xffu;
    unsigned a = (bgra >> 24) & 0xffu;
    if (out_len == 0) return;
    if (a < 0x80u) {
        out[0] = '\0';
        return;
    }
    snprintf(out, out_len, "#%02x%02x%02x", r, g, b);
}

static int sidebar_named(pid_t pid, unsigned long at, unsigned long marker, char *name, size_t name_len) {
    if (!heap_ptr(at) || read_u64(pid, at + SIDEBAR_MARKER_OFF) != marker) return 0;
    return read_wstring(pid, at, name, name_len);
}

static int fill_sidebar(pid_t pid, unsigned long anchor, LiveTab *tabs, int max_tabs) {
    unsigned long marker = read_u64(pid, anchor + SIDEBAR_MARKER_OFF);
    if (marker < 0x10000) return 0;
    unsigned long begin = anchor;
    for (int i = 0; i < max_tabs; i++) {
        char name[96];
        unsigned long prev = begin - SIDEBAR_STRIDE;
        if (!sidebar_named(pid, prev, marker, name, sizeof(name))) break;
        begin = prev;
    }
    int count = 0;
    for (unsigned long at = begin; count < max_tabs; at += SIDEBAR_STRIDE) {
        char name[96];
        if (!sidebar_named(pid, at, marker, name, sizeof(name))) break;
        LiveTab *tab = &tabs[count++];
        memset(tab, 0, sizeof(*tab));
        snprintf(tab->name, sizeof(tab->name), "%s", name);
        tab_color(pid, at, tab->color, sizeof(tab->color));
        tab->record = at;
        tab->kind_ptr = read_u64(pid, at + SIDEBAR_KIND_OFF);
        unsigned long inv = read_u64(pid, at - 0x10);
        tab->inv = heap_ptr(inv) ? inv : 0;
        tab->link = heap_ptr(tab->inv) ? tab->inv + FOLDER_LINK_OFF : 0;
    }
    return count;
}

typedef struct {
    unsigned char bytes[80];
    size_t nbytes;
    unsigned len;
    unsigned long addrs[32];
    int naddrs;
} Locator;

static void add_locator(Locator *loc, const char *text) {
    size_t n = strlen(text);
    loc->len = (unsigned)n;
    loc->nbytes = 0;
    loc->naddrs = 0;
    for (size_t i = 0; i < n && loc->nbytes + 4 < sizeof(loc->bytes); i++) {
        loc->bytes[loc->nbytes++] = (unsigned char)text[i];
        loc->bytes[loc->nbytes++] = 0;
    }
    loc->bytes[loc->nbytes++] = 0;
    loc->bytes[loc->nbytes++] = 0;
}

typedef struct {
    pid_t pid;
    Locator *locs;
    int nlocs;
    unsigned long image;
    unsigned long anchor;
} LocatorScan;

static int scan_maps(pid_t pid, int (*fn)(unsigned char *, unsigned long, size_t, void *), void *ctx) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    if (!maps) return 0;
    char line[1024];
    int stop = 0;
    while (!stop && fgets(line, sizeof(line), maps)) {
        if (strstr(line, "/") || strstr(line, "[")) continue;
        unsigned long start_addr = 0;
        unsigned long end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (strcmp(perms, "rw-p") != 0) continue;
        if (start_addr < HEAP_LO || end_addr <= start_addr || end_addr > HEAP_HI) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x10000 || size > 0x40000000UL) continue;
        unsigned char *buf = malloc(1 << 20);
        if (!buf) break;
        for (unsigned long off = 0; off < size && !stop; off += (1 << 20) - 96) {
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            stop = fn(buf, start_addr + off, want, ctx);
        }
        free(buf);
    }
    fclose(maps);
    return stop;
}

static int on_locator_chunk(unsigned char *buf, unsigned long base, size_t len, void *ctx) {
    LocatorScan *scan = ctx;
    for (int n = 0; n < scan->nlocs; n++) {
        Locator *loc = &scan->locs[n];
        if (loc->naddrs >= 32 || len < loc->nbytes) continue;
        for (size_t i = 0; i + loc->nbytes <= len && loc->naddrs < 32; i += 2) {
            if (buf[i] != loc->bytes[0] || buf[i + 1] != loc->bytes[1]) continue;
            if (memcmp(buf + i, loc->bytes, loc->nbytes) != 0) continue;
            unsigned long addr = base + i;
            int seen = 0;
            for (int a = 0; a < loc->naddrs; a++) {
                if (loc->addrs[a] == addr) seen = 1;
            }
            if (!seen) loc->addrs[loc->naddrs++] = addr;
            unsigned long marker = read_u64(scan->pid, addr + SIDEBAR_MARKER_OFF);
            if (marker < scan->image || marker >= scan->image + IMAGE_SIZE) continue;
            char neighbor[96];
            int neighbors = 0;
            if (sidebar_named(scan->pid, addr - SIDEBAR_STRIDE, marker, neighbor, sizeof(neighbor))) neighbors++;
            if (sidebar_named(scan->pid, addr + SIDEBAR_STRIDE, marker, neighbor, sizeof(neighbor))) neighbors++;
            if (!neighbors) continue;
            LiveTab probe[MAX_TABS];
            if (fill_sidebar(scan->pid, addr, probe, MAX_TABS) < 8) continue;
            scan->anchor = addr;
            return 1;
        }
    }
    for (int n = 0; n < scan->nlocs; n++) {
        if (scan->locs[n].naddrs < 2) return 0;
    }
    return 1;
}

static int on_entry_chunk(unsigned char *buf, unsigned long base, size_t len, void *ctx) {
    LocatorScan *scan = ctx;
    for (size_t i = 0; i + 8 <= len; i += 8) {
        unsigned long value = 0;
        memcpy(&value, buf + i, 8);
        if (!heap_ptr(value)) continue;
        unsigned expect = 0;
        int known = 0;
        for (int n = 0; n < scan->nlocs && !known; n++) {
            Locator *loc = &scan->locs[n];
            for (int a = 0; a < loc->naddrs; a++) {
                if (loc->addrs[a] != value) continue;
                expect = loc->len;
                known = 1;
                break;
            }
        }
        if (!known) continue;
        unsigned long header = base + i;
        if (read_u64(scan->pid, header + 0x10) != expect) continue;
        unsigned long marker = read_u64(scan->pid, header + SIDEBAR_MARKER_OFF);
        if (marker < scan->image || marker >= scan->image + IMAGE_SIZE) continue;
        char name[96];
        int neighbors = 0;
        if (sidebar_named(scan->pid, header - SIDEBAR_STRIDE, marker, name, sizeof(name))) neighbors++;
        if (sidebar_named(scan->pid, header + SIDEBAR_STRIDE, marker, name, sizeof(name))) neighbors++;
        if (!neighbors) continue;
        LiveTab probe[MAX_TABS];
        if (fill_sidebar(scan->pid, header, probe, MAX_TABS) < 8) continue;
        scan->anchor = header;
        return 1;
    }
    return 0;
}

typedef struct {
    int parent;
    unsigned long addr;
    unsigned long inv;
    char name[96];
} FoundChild;

typedef struct {
    pid_t pid;
    unsigned long image;
    unsigned long marker;
    unsigned long inv_vt;
    LiveTab *parents;
    int nparents;
    FoundChild children[64];
    int nchildren;
} FolderChildScan;

static int all_digits(const char *text) {
    if (!text || !text[0]) return 0;
    for (const char *p = text; *p; p++) {
        if (*p < '0' || *p > '9') return 0;
    }
    return 1;
}

static int in_image(unsigned long image, unsigned long value);

/* Folder pages live on child inventories. Climbing the inventory parent reaches the folder tab. */
static int folder_owner_of_inv(pid_t pid, unsigned long inv, LiveTab *parents, int nparents) {
    unsigned long node = inv;
    for (int depth = 0; depth < 16 && heap_ptr(node); depth++) {
        for (int i = 0; i < nparents; i++) {
            if (parents[i].inv == node) return i;
        }
        unsigned long next = read_u64(pid, node + 0xB8);
        if (!heap_ptr(next) || next == node) break;
        node = next;
    }
    return -1;
}

static int on_folder_child_chunk(unsigned char *buf, unsigned long base, size_t len, void *ctx) {
    FolderChildScan *scan = ctx;
    if (len < 0x50) return 0;
    for (size_t i = 0; i + 0x50 <= len && scan->nchildren < 64; i += 8) {
        unsigned long marker = 0;
        unsigned long name_len = 0;
        memcpy(&marker, buf + i + SIDEBAR_MARKER_OFF, 8);
        memcpy(&name_len, buf + i + 0x10, 8);
        if (marker != scan->marker || name_len < 1 || name_len > 4) continue;
        unsigned long record = base + i;
        char name[96];
        if (!read_wstring(scan->pid, record, name, sizeof(name))) continue;
        if (!all_digits(name) || strlen(name) > 4) continue;
        int known = 0;
        for (int p = 0; p < scan->nparents; p++) {
            if (scan->parents[p].record == record) known = 1;
        }
        for (int c = 0; c < scan->nchildren; c++) {
            if (scan->children[c].addr == record) known = 1;
        }
        if (known) continue;
        unsigned long inv = read_u64(scan->pid, record - 0x10);
        if (!heap_ptr(inv) || read_u64(scan->pid, inv) != scan->inv_vt) continue;
        if (!in_image(scan->image, scan->inv_vt)) continue;
        int owner = folder_owner_of_inv(scan->pid, inv, scan->parents, scan->nparents);
        if (owner < 0) continue;
        int dup = 0;
        for (int c = 0; c < scan->nchildren; c++) {
            if (scan->children[c].parent == owner && strcmp(scan->children[c].name, name) == 0) dup = 1;
        }
        if (dup) continue;
        FoundChild *out = &scan->children[scan->nchildren++];
        out->parent = owner;
        out->addr = record;
        out->inv = inv;
        snprintf(out->name, sizeof(out->name), "%s", name);
    }
    return 0;
}

static int cmp_child(const void *left, const void *right) {
    const FoundChild *a = left;
    const FoundChild *b = right;
    int diff = atoi(a->name) - atoi(b->name);
    if (diff) return diff;
    return strcmp(a->name, b->name);
}

/* Child tabs are stored in the folder's own order, linked by the next inventory slot. */
static void order_folder_children(pid_t pid, FoundChild *kids, int count) {
    if (count < 2) return;
    FoundChild ordered[32];
    int used[32];
    int nordered = 0;
    memset(used, 0, sizeof(used));
    for (int start = 0; start < count; start++) {
        int referenced = 0;
        for (int other = 0; other < count; other++) {
            if (other == start) continue;
            if (read_u64(pid, kids[other].addr + SIDEBAR_INV_OFF) == kids[start].inv) referenced = 1;
        }
        if (referenced) continue;
        int at = start;
        while (at >= 0 && !used[at] && nordered < 32) {
            used[at] = 1;
            ordered[nordered++] = kids[at];
            unsigned long next = read_u64(pid, kids[at].addr + SIDEBAR_INV_OFF);
            at = -1;
            for (int i = 0; i < count; i++) {
                if (!used[i] && kids[i].inv == next) at = i;
            }
        }
    }
    for (int i = 0; i < count && nordered < 32; i++) {
        if (!used[i]) ordered[nordered++] = kids[i];
    }
    if (nordered == count) memcpy(kids, ordered, (size_t)count * sizeof(kids[0]));
    else qsort(kids, (size_t)count, sizeof(kids[0]), cmp_child);
}

static unsigned long majority_kind(LiveTab *tabs, int count, const int *include) {
    unsigned long ptrs[MAX_TABS];
    int votes[MAX_TABS];
    int n = 0;
    unsigned long best = 0;
    int best_votes = 0;
    for (int i = 0; i < count; i++) {
        if (!include[i] || !tabs[i].kind_ptr) continue;
        int slot = -1;
        for (int k = 0; k < n; k++) {
            if (ptrs[k] == tabs[i].kind_ptr) slot = k;
        }
        if (slot < 0) {
            ptrs[n] = tabs[i].kind_ptr;
            votes[n] = 1;
            slot = n++;
        } else {
            votes[slot]++;
        }
        if (votes[slot] > best_votes) {
            best_votes = votes[slot];
            best = ptrs[slot];
        }
    }
    return best;
}

static int in_image(unsigned long image, unsigned long value);

static int tab_reaches(pid_t pid, unsigned long image, unsigned long start, unsigned long target) {
    if (!heap_ptr(start) || !heap_ptr(target)) return 0;
    if (start == target) return 1;
    unsigned long queue[128];
    unsigned long seen[128];
    int depth[128];
    int qh = 0, qt = 0, nseen = 0;
    queue[qt] = start;
    depth[qt++] = 0;
    while (qh < qt && nseen < 128) {
        unsigned long cur = queue[qh];
        int d = depth[qh++];
        int already = 0;
        for (int s = 0; s < nseen; s++) if (seen[s] == cur) already = 1;
        if (already) continue;
        seen[nseen++] = cur;
        if (cur == target) return 1;
        if (d >= 3) continue;
        unsigned char raw[0x100];
        if (!read_mem(pid, cur, raw, sizeof(raw))) continue;
        for (unsigned off = 0; off < sizeof(raw); off += 8) {
            unsigned long next = 0;
            memcpy(&next, raw + off, 8);
            if (!heap_ptr(next) || in_image(image, next) || qt >= 128) continue;
            queue[qt] = next;
            depth[qt++] = d + 1;
        }
    }
    return 0;
}

static int in_image(unsigned long image, unsigned long value) {
    return value >= image && value < image + IMAGE_SIZE;
}

static int tab_from_parents(pid_t pid, unsigned long image, unsigned long view, LiveTab *tabs, int count) {
    static const unsigned offsets[] = {0xB8, 0xC0, 0xA8, 0xB0, 0xD0, 0x80, 0x90, 0x70, 0x68, 0x60, 0x48, 0x50, 0x58};
    int hit = -1;
    for (unsigned o = 0; o < sizeof(offsets) / sizeof(offsets[0]); o++) {
        unsigned long node = view;
        for (int depth = 0; depth < 12 && heap_ptr(node) && !in_image(image, node); depth++) {
            for (int i = 0; i < count; i++) {
                unsigned long widget = heap_ptr(tabs[i].record) ? read_u64(pid, tabs[i].record + 0x20) : 0;
                if (node == tabs[i].record || node == tabs[i].inv || (widget && node == widget)) {
                    if (hit >= 0 && hit != i) return -1;
                    hit = i;
                }
            }
            unsigned long next = read_u64(pid, node + offsets[o]);
            if (!heap_ptr(next) || next == node || in_image(image, next)) break;
            node = next;
        }
    }
    return hit;
}

__attribute__((unused))
static int tab_owns_page(pid_t pid, unsigned long image, LiveTab *tabs, int count, unsigned long container, unsigned long view) {
    int hit = -1;
    for (int t = 0; t < count; t++) {
        unsigned long roots[3] = {tabs[t].record, tabs[t].inv, heap_ptr(tabs[t].record) ? read_u64(pid, tabs[t].record + 0x20) : 0};
        unsigned spans[3] = {0xb0, 0x400, 0x200};
        int owns = 0;
        for (int r = 0; r < 3 && !owns; r++) {
            if (!heap_ptr(roots[r])) continue;
            for (unsigned off = 0; off <= spans[r] && !owns; off += 8) {
                unsigned long v = read_u64(pid, roots[r] + off);
                if (v == container || v == view) owns = 1;
                if (!heap_ptr(v) || in_image(image, v)) continue;
                for (unsigned o2 = 0; o2 <= 0x80; o2 += 8) {
                    unsigned long w = read_u64(pid, v + o2);
                    if (w == container || w == view) owns = 1;
                }
            }
        }
        if (!owns) continue;
        if (hit >= 0 && hit != t) return -1;
        hit = t;
    }
    return hit;
}

static int tab_from_panel(pid_t pid, unsigned long image, unsigned long view, LiveTab *tabs, int count) {
    unsigned long queue[256];
    int depth[256];
    unsigned long seen[256];
    int qh = 0;
    int qt = 0;
    int nseen = 0;
    int hits[MAX_TABS];
    unsigned long widgets[MAX_TABS];
    memset(hits, 0, sizeof(hits));
    for (int i = 0; i < count; i++) widgets[i] = heap_ptr(tabs[i].record) ? read_u64(pid, tabs[i].record + 0x20) : 0;
    queue[qt] = view;
    depth[qt++] = 0;
    while (qh < qt && nseen < 160) {
        unsigned long cur = queue[qh];
        int d = depth[qh++];
        int already = 0;
        for (int s = 0; s < nseen; s++) if (seen[s] == cur) already = 1;
        if (already) continue;
        seen[nseen++] = cur;
        unsigned char raw[0x108];
        if (!read_mem(pid, cur, raw, sizeof(raw))) continue;
        for (int i = 0; i < count; i++) {
            int match = (heap_ptr(tabs[i].record) && cur == tabs[i].record) || (heap_ptr(tabs[i].inv) && cur == tabs[i].inv) || (heap_ptr(widgets[i]) && cur == widgets[i]);
            if (match) hits[i]++;
        }
        unsigned long name_len = 0;
        unsigned long name_cap = 0;
        memcpy(&name_len, raw + 0x10, 8);
        memcpy(&name_cap, raw + 0x18, 8);
        char name[96];
        if (name_len > 0 && name_len <= 48 && name_cap < 64 && read_wstring(pid, cur, name, sizeof(name))) {
            for (int i = 0; i < count; i++) {
                if (strcmp(name, tabs[i].name) == 0) hits[i]++;
            }
        }
        if (d >= 5) continue;
        for (unsigned off = 0; off <= 0x100; off += 8) {
            unsigned long next = 0;
            memcpy(&next, raw + off, 8);
            if (!heap_ptr(next) || in_image(image, next) || qt >= 160) continue;
            queue[qt] = next;
            depth[qt++] = d + 1;
        }
    }
    int best = -1;
    int best_n = 0;
    int tied = 0;
    for (int i = 0; i < count; i++) {
        if (hits[i] > best_n) {
            best = i;
            best_n = hits[i];
            tied = 0;
        } else if (hits[i] == best_n && hits[i] > 0) {
            tied = 1;
        }
    }
    if (best_n <= 0 || tied) return -1;
    return best;
}

static unsigned long view_object(pid_t pid, unsigned long view) {
    if (view < 0x5d8) return view;
    unsigned long base = view - 0x5d8;
    unsigned long parent = read_u64(pid, base + 0xB8);
    if (heap_ptr(parent) && parent != base) return base;
    return view;
}

static int tab_from_view(pid_t pid, unsigned long view, LiveTab *tabs, int count) {
    unsigned long node = view_object(pid, view);
    for (int depth = 0; depth < 24 && heap_ptr(node); depth++) {
        for (int i = 0; i < count; i++) {
            if (heap_ptr(tabs[i].inv) && node == tabs[i].inv) return i;
        }
        unsigned long next = read_u64(pid, node + 0xB8);
        if (!heap_ptr(next) || next == node) break;
        node = next;
    }
    return -1;
}

static int page_for_container(pid_t pid, LiveTab *tabs, int count, int tab, unsigned long container, unsigned long view) {
    if (tab < 0 || tabs[tab].folder[0] || strcmp(tabs[tab].kind, "folder") != 0) return tab;
    int only = -1;
    int nchildren = 0;
    for (int i = 0; i < count; i++) {
        if (!tabs[i].folder[0] || strcmp(tabs[i].folder, tabs[tab].name) != 0) continue;
        nchildren++;
        only = i;
        if (!tabs[i].record || !heap_ptr(container)) continue;
        for (unsigned off = 0; off <= 0xc0; off += 8) {
            if (read_u64(pid, tabs[i].record + off) == container) return i;
        }
    }
    unsigned long node = view_object(pid, view);
    for (int depth = 0; depth < 24 && heap_ptr(node); depth++) {
        for (int i = 0; i < count; i++) {
            if (!tabs[i].folder[0] || strcmp(tabs[i].folder, tabs[tab].name) != 0) continue;
            if (tabs[i].record && node == tabs[i].record) return i;
        }
        unsigned long next = read_u64(pid, node + 0xB8);
        if (!heap_ptr(next) || next == node) break;
        node = next;
    }
    if (nchildren == 1) return only;
    int hit = -1;
    node = view_object(pid, view);
    for (int depth = 0; depth < 24 && heap_ptr(node); depth++) {
        for (int i = 0; i < count; i++) {
            if (!tabs[i].folder[0] || strcmp(tabs[i].folder, tabs[tab].name) != 0 || !tabs[i].record) continue;
            int matched = 0;
            for (unsigned off = 0x28; off <= 0xc0 && !matched; off += 8) {
                unsigned long value = read_u64(pid, tabs[i].record + off);
                if (value != node) continue;
                int shared = 0;
                for (int j = 0; j < count && !shared; j++) {
                    if (j == i || !tabs[j].folder[0] || strcmp(tabs[j].folder, tabs[i].folder) != 0 || !tabs[j].record) continue;
                    for (unsigned off2 = 0x28; off2 <= 0xc0; off2 += 8) {
                        if (read_u64(pid, tabs[j].record + off2) == value) shared = 1;
                    }
                }
                if (!shared) matched = 1;
            }
            if (!matched) continue;
            if (hit >= 0 && hit != i) return tab;
            hit = i;
        }
        unsigned long next = read_u64(pid, node + 0xB8);
        if (!heap_ptr(next) || next == node) break;
        node = next;
    }
    if (hit >= 0) return hit;
    return tab;
}

static int collect_stash_index(pid_t pid, unsigned long image, LiveTab *tabs, int max_tabs) {
    static const char *locators[] = {"Frags/Tablets", "Essences&Currency", "Trial&Trash", "WayStones", "frodostuff"};
    Locator locs[5];
    for (int i = 0; i < 5; i++) add_locator(&locs[i], locators[i]);
    LocatorScan located = {.pid = pid, .locs = locs, .nlocs = 5, .image = image, .anchor = 0};
    {
        FILE *cf = fopen("/home/deck/.config/reliquary/reliquary/stash-anchor", "r");
        unsigned long cached = 0;
        int cached_pid = 0;
        if (cf && fscanf(cf, "%d %lx", &cached_pid, &cached) == 2 && cached_pid == (int)pid) {
            LiveTab probe[MAX_TABS];
            if (fill_sidebar(pid, cached, probe, MAX_TABS) >= 8) located.anchor = cached;
        }
        if (cf) fclose(cf);
    }
    if (!located.anchor) scan_maps(pid, on_locator_chunk, &located);
    int hits = 0;
    for (int i = 0; i < 5; i++) hits += locs[i].naddrs;
    if (!located.anchor) {
        if (!hits) return 0;
        scan_maps(pid, on_entry_chunk, &located);
    }
    if (!located.anchor) return 0;
    {
        FILE *cf = fopen("/home/deck/.config/reliquary/reliquary/stash-anchor", "w");
        if (cf) {
            fprintf(cf, "%d %lx\n", (int)pid, located.anchor);
            fclose(cf);
        }
    }
    LiveTab parents[MAX_TABS];
    int nparents = fill_sidebar(pid, located.anchor, parents, MAX_TABS);
    if (nparents < 8 || nparents > max_tabs) return 0;

    int folderish[MAX_TABS];
    memset(folderish, 0, sizeof(folderish));
    for (int i = 0; i < nparents; i++) {
        int owned = 0;
        for (int j = 0; j < nparents; j++) {
            if (parents[j].inv == parents[i].link) owned = 1;
        }
        if (owned || !heap_ptr(parents[i].link)) continue;
        folderish[i] = 1;
    }

    FolderChildScan children_hunt;
    memset(&children_hunt, 0, sizeof(children_hunt));
    children_hunt.pid = pid;
    children_hunt.image = image;
    children_hunt.marker = read_u64(pid, parents[0].record + SIDEBAR_MARKER_OFF);
    children_hunt.inv_vt = heap_ptr(parents[0].inv) ? read_u64(pid, parents[0].inv) : 0;
    children_hunt.parents = parents;
    children_hunt.nparents = nparents;
    if (children_hunt.marker && children_hunt.inv_vt) {
        scan_maps(pid, on_folder_child_chunk, &children_hunt);
    }

    int owns_child[MAX_TABS];
    memset(owns_child, 0, sizeof(owns_child));
    for (int c = 0; c < children_hunt.nchildren; c++) {
        if (children_hunt.children[c].parent >= 0 && children_hunt.children[c].parent < nparents) {
            owns_child[children_hunt.children[c].parent] = 1;
        }
    }
    unsigned long folder_kind = majority_kind(parents, nparents, owns_child);
    if (!folder_kind) folder_kind = majority_kind(parents, nparents, folderish);
    int premium_member[MAX_TABS];
    for (int i = 0; i < nparents; i++) premium_member[i] = !(folder_kind && parents[i].kind_ptr == folder_kind);
    unsigned long premium_kind = majority_kind(parents, nparents, premium_member);
    for (int i = 0; i < nparents; i++) {
        const char *kind = "special";
        if (folder_kind && parents[i].kind_ptr == folder_kind) kind = "folder";
        else if (premium_kind && parents[i].kind_ptr == premium_kind) kind = "premium";
        snprintf(parents[i].kind, sizeof(parents[i].kind), "%s", kind);
    }
    for (int c = 0; c < children_hunt.nchildren; c++) {
        int owner = children_hunt.children[c].parent;
        if (owner < 0 || owner >= nparents || strcmp(parents[owner].kind, "folder") != 0) {
            children_hunt.children[c].parent = -1;
        }
    }

    int out = 0;
    for (int i = 0; i < nparents && out < max_tabs; i++) {
        tabs[out++] = parents[i];
        FoundChild mine[32];
        int nmine = 0;
        for (int c = 0; c < children_hunt.nchildren && nmine < 32; c++) {
            if (children_hunt.children[c].parent != i) continue;
            if (strcmp(parents[i].kind, "folder") != 0) continue;
            mine[nmine++] = children_hunt.children[c];
        }
        order_folder_children(pid, mine, nmine);
        for (int c = 0; c < nmine && out < max_tabs; c++) {
            LiveTab *child = &tabs[out++];
            memset(child, 0, sizeof(*child));
            snprintf(child->name, sizeof(child->name), "%s", mine[c].name);
            memcpy(child->folder, parents[i].name, sizeof(child->folder));
            snprintf(child->color, sizeof(child->color), "%s", parents[i].color);
            snprintf(child->kind, sizeof(child->kind), "normal");
            child->record = mine[c].addr;
            child->inv = mine[c].inv;
        }
    }
    return out;
}

static int has_text(const char *text, const char *needle) {
    return text && text[0] && needle && strstr(text, needle) != NULL;
}

static int ends_with_ci(const char *text, const char *suffix) {
    size_t n;
    size_t m;
    if (!text || !suffix) return 0;
    n = strlen(text);
    m = strlen(suffix);
    if (m == 0 || m > n) return 0;
    return strcasecmp(text + n - m, suffix) == 0;
}

static int fragment_title(const char *name) {
    static const char *names[] = {
        "Breachstone", "Simulacrum", "Simulacrum Splinter", "Breach Splinter", "Petition Splinter", "Runic Splinter",
        "Breachlord Sac", "Raven's Reflection", "Head of the King", "Call of the Shadows", "Kulemak's Invitation",
        "The Triskelion Reforged", "Shattered Triskelion", "Origin Spark", "Origin Cradle", "Origin Core",
        "An Audience with the King", "Ancient Crisis Fragment", "Faded Crisis Fragment", "Weathered Crisis Fragment",
        "Cowardly Fate", "Deadly Fate", "Victorious Fate",
    };
    if (!name || !name[0]) return 0;
    for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
        if (strcasecmp(name, names[i]) == 0) return 1;
    }
    return ends_with_ci(name, " Splinter") || ends_with_ci(name, " Fragment") || ends_with_ci(name, " Fate") || ends_with_ci(name, " Breachstone");
}

static int tablet_item(const LiveItem *item) {
    if (!item) return 0;
    if (strcmp(item->item_class, "Tablet") == 0) return 1;
    return has_text(item->base, "Tablet") || has_text(item->name, "Tablet");
}

static int fragment_item(const LiveItem *item) {
    if (!item || tablet_item(item)) return 0;
    if (fragment_title(item->base) || fragment_title(item->name)) return 1;
    return has_text(item->item_class, "MapFragment") || strcmp(item->item_class, "Fragment") == 0;
}

static int classify_page(LiveItem *items, int count, char *section, size_t section_len, char *name, size_t name_len) {
    int tablet = 0;
    int trial = 0;
    int frag = 0;
    int other = 0;
    char kinds[8][32];
    int nkinds = 0;
    for (int i = 0; i < count; i++) {
        const char *title = items[i].name;
        const char *base = items[i].base[0] ? items[i].base : title;
        char kind[32] = {0};
        if (tablet_item(&items[i])) {
            const char *kind_title = has_text(base, "Tablet") ? base : has_text(title, "Tablet") ? title : "Unique";
            tablet++;
            snprintf(kind, sizeof(kind), "%s", kind_title);
            char *suffix = strstr(kind, " Tablet");
            if (suffix) *suffix = '\0';
            if (strcmp(kind, "Overseer") == 0) snprintf(kind, sizeof(kind), "Boss");
            if (strcmp(kind, "Temple") == 0) snprintf(kind, sizeof(kind), "Incursion");
        } else if (has_text(base, "Barya") || has_text(title, "Barya")) {
            trial++;
            snprintf(kind, sizeof(kind), "Sekhemas");
        } else if (has_text(base, "Ultimatum") || has_text(title, "Ultimatum")) {
            trial++;
            snprintf(kind, sizeof(kind), "Chaos");
        } else if (fragment_item(&items[i])) {
            frag++;
        } else {
            other++;
        }
        if (!kind[0]) continue;
        int seen = 0;
        for (int k = 0; k < nkinds; k++) if (strcmp(kinds[k], kind) == 0) seen = 1;
        if (!seen && nkinds < 8) snprintf(kinds[nkinds++], sizeof(kinds[0]), "%s", kind);
    }
    if (other || count <= 0) return 0;
    if (tablet && !trial && !frag) {
        snprintf(section, section_len, "Tablets");
        snprintf(name, name_len, "%s", nkinds == 1 ? kinds[0] : "Mixed");
        return 1;
    }
    if (trial && !tablet && !frag) {
        snprintf(section, section_len, "Trials");
        snprintf(name, name_len, "%s", nkinds == 1 ? kinds[0] : "Trials");
        return 1;
    }
    if (frag && !tablet && !trial) {
        snprintf(section, section_len, "Fragments");
        snprintf(name, name_len, "Fragments");
        return 1;
    }
    return 0;
}

static int page_rank(const char *section, const char *name) {
    static const char *order[] = {"Irradiated", "Breach", "Delirium", "Ritual", "Expedition", "Incursion", "Abyss", "Boss", "Mixed"};
    if (strcmp(section, "Fragments") == 0) return 0;
    if (strcmp(section, "Trials") == 0) return strcmp(name, "Sekhemas") == 0 ? 100 : 101;
    for (int i = 0; i < 9; i++) if (strcmp(name, order[i]) == 0) return 10 + i;
    return 40;
}

static int live_object(pid_t pid, unsigned long image, unsigned long addr);

static int fragment_owns_container(pid_t pid, unsigned long image, unsigned long root, unsigned long container) {
    if (!heap_ptr(root) || !heap_ptr(container)) return 0;
    unsigned long queue[256];
    unsigned char depth[256];
    unsigned long visited[512];
    int qn = 0;
    int vn = 0;
    queue[qn] = root;
    depth[qn] = 0;
    qn++;
    visited[vn++] = root;
    unsigned long content = read_u64(pid, root + 0x28);
    if (live_object(pid, image, content) && vn < 512) {
        visited[vn++] = content;
        queue[qn] = content;
        depth[qn] = 0;
        qn++;
        unsigned long inner = read_u64(pid, content + 0x28);
        if (live_object(pid, image, inner) && vn < 512) {
            visited[vn++] = inner;
            queue[qn] = inner;
            depth[qn] = 0;
            qn++;
        }
    }
    for (int qi = 0; qi < qn; qi++) {
        if (queue[qi] == container) return 1;
        if (depth[qi] >= 5) continue;
        unsigned char node[0x200];
        if (!read_mem(pid, queue[qi], node, sizeof(node))) continue;
        for (unsigned off = 0; off + 8 <= sizeof(node); off += 8) {
            unsigned long child = 0;
            memcpy(&child, node + off, 8);
            if (child == container) return 1;
            if (!heap_ptr(child) || in_image(image, child)) continue;
            if (!live_object(pid, image, child) && read_u64(pid, child) != image + CONTAINER_VT_RVA) continue;
            int seen = 0;
            for (int i = 0; i < vn; i++) if (visited[i] == child) seen = 1;
            if (seen || qn >= 256 || vn >= 512) continue;
            visited[vn++] = child;
            queue[qn] = child;
            depth[qn] = (unsigned char)(depth[qi] + 1);
            qn++;
        }
    }
    return 0;
}

static int items_are_fragments(LiveItem *items, int count) {
    if (count <= 0) return 0;
    for (int i = 0; i < count; i++) if (!fragment_item(&items[i])) return 0;
    return 1;
}

static void attach_boss_pages(pid_t pid, unsigned long image, LiveTab *tabs, int *ntabs, unsigned long *containers, unsigned long *views, int seen_count, unsigned long *frag_extra, int frag_extra_n, LiveItem *items, int *nitems) {
    int boss = -1;
    for (int i = 0; i < *ntabs; i++) {
        if (!tabs[i].folder[0] && is_boss_folder(tabs[i].name)) boss = i;
    }
    if (boss < 0) return;
    typedef struct {
        unsigned long container;
        int rank, width, height;
        char section[24];
        char name[32];
    } PageCand;
    PageCand cands[80];
    int ncands = 0;
    unsigned long frag_slots[64];
    int frag_slot_n = 0;
    unsigned long pool[384];
    int pool_n = 0;
    int tablet_pages = 0;
    for (int s = 0; s < seen_count && pool_n < 384; s++) pool[pool_n++] = containers[s];
    for (int s = 0; s < frag_extra_n && pool_n < 384; s++) {
        int dup = 0;
        for (int i = 0; i < pool_n; i++) if (pool[i] == frag_extra[s]) dup = 1;
        if (!dup) pool[pool_n++] = frag_extra[s];
    }
    for (int s = 0; s < pool_n; s++) {
        int width = 0;
        int height = 0;
        if (wide_grid(pid, pool[s], &width, &height) && width == 12 && height == 8) tablet_pages++;
    }
    for (int s = 0; s < pool_n && ncands < 80; s++) {
        int width = 0;
        int height = 0;
        if (!wide_grid(pid, pool[s], &width, &height)) continue;
        int tablet_grid = width == 12 && height == 8;
        int fragment_grid = width >= 1 && width <= 32 && height >= 1 && height <= 32;
        if (!tablet_grid && !fragment_grid) continue;
        if (width == 12 && height == 5) continue;
        if (width == 12 && height >= 11) continue;
        int owner = -1;
        if (s < seen_count) owner = tab_from_view(pid, views[s], tabs, *ntabs);
        if (owner >= 0 && owner != boss) continue;
        int mark = *nitems;
        walk_inventory(pid, image, pool[s], 0, items, nitems, MAX_ITEMS);
        int added = *nitems - mark;
        char section[24];
        char name[32];
        int fragments = items_are_fragments(items + mark, added);
        int ok = added > 0 && classify_page(items + mark, added, section, sizeof(section), name, sizeof(name));
        *nitems = mark;
        if (fragments) {
            if (width < 12 || height < 4) continue;
            if (frag_slot_n < 64) frag_slots[frag_slot_n++] = pool[s];
            continue;
        }
        if (!ok) continue;
        if (!tablet_grid) continue;
        PageCand *cand = &cands[ncands++];
        cand->container = pool[s];
        cand->rank = page_rank(section, name);
        cand->width = width;
        cand->height = height;
        snprintf(cand->section, sizeof(cand->section), "%s", section);
        snprintf(cand->name, sizeof(cand->name), "%s", name);
    }
    for (int i = 1; i < ncands; i++) {
        PageCand key = cands[i];
        int j = i;
        while (j > 0 && (cands[j - 1].rank > key.rank || (cands[j - 1].rank == key.rank && strcmp(cands[j - 1].name, key.name) > 0))) {
            cands[j] = cands[j - 1];
            j--;
        }
        cands[j] = key;
    }
    int made = 0;
    if (frag_slot_n && *ntabs < MAX_TABS) {
        int page = *ntabs;
        LiveTab *tab = &tabs[page];
        memset(tab, 0, sizeof(*tab));
        snprintf(tab->name, sizeof(tab->name), "Fragments");
        snprintf(tab->folder, sizeof(tab->folder), "%s", tabs[boss].name);
        snprintf(tab->group, sizeof(tab->group), "Fragments");
        snprintf(tab->kind, sizeof(tab->kind), "page");
        snprintf(tab->color, sizeof(tab->color), "%s", tabs[boss].color);
        tab->cols = 18;
        tab->rows = 6;
        tab->container = frag_slots[0];
        int before = *nitems;
        for (int s = 0; s < frag_slot_n; s++) walk_inventory(pid, image, frag_slots[s], page, items, nitems, MAX_ITEMS);
        tab->item_count = *nitems - before;
        if (tab->item_count > 0) {
            tab->scanned = 1;
            (*ntabs)++;
            made++;
        } else {
            *nitems = before;
        }
    }
    for (int c = 0; c < ncands && *ntabs < MAX_TABS; c++) {
        char name[32];
        snprintf(name, sizeof(name), "%s", cands[c].name);
        int copies = 0;
        for (int i = 0; i < *ntabs; i++) {
            if (strcmp(tabs[i].kind, "page") != 0 || strcmp(tabs[i].group, cands[c].section) != 0) continue;
            if (strcmp(tabs[i].name, name) == 0 || strncmp(tabs[i].name, name, strlen(name)) == 0) copies++;
        }
        if (copies) snprintf(name, sizeof(name), "%s %d", cands[c].name, copies + 1);
        int page = *ntabs;
        LiveTab *tab = &tabs[page];
        memset(tab, 0, sizeof(*tab));
        snprintf(tab->name, sizeof(tab->name), "%s", name);
        snprintf(tab->folder, sizeof(tab->folder), "%s", tabs[boss].name);
        snprintf(tab->group, sizeof(tab->group), "%s", cands[c].section);
        snprintf(tab->kind, sizeof(tab->kind), "page");
        snprintf(tab->color, sizeof(tab->color), "%s", tabs[boss].color);
        tab->cols = cands[c].width;
        tab->rows = cands[c].height;
        tab->container = cands[c].container;
        int before = *nitems;
        walk_inventory(pid, image, tab->container, page, items, nitems, MAX_ITEMS);
        tab->item_count = *nitems - before;
        if (tab->item_count <= 0) continue;
        tab->scanned = 1;
        (*ntabs)++;
        made++;
    }
    if (!made && tablet_pages > 0 && tablet_pages <= 12) {
        for (int s = 0; s < frag_extra_n && *ntabs < MAX_TABS; s++) {
            int width = 0;
            int height = 0;
            if (!wide_grid(pid, frag_extra[s], &width, &height)) continue;
            if (width != 12 || height != 8) continue;
            int page = *ntabs;
            LiveTab *tab = &tabs[page];
            memset(tab, 0, sizeof(*tab));
            snprintf(tab->name, sizeof(tab->name), "%d", made + 1);
            snprintf(tab->folder, sizeof(tab->folder), "%s", tabs[boss].name);
            snprintf(tab->group, sizeof(tab->group), "Tablets");
            snprintf(tab->kind, sizeof(tab->kind), "page");
            snprintf(tab->color, sizeof(tab->color), "%s", tabs[boss].color);
            tab->cols = 12;
            tab->rows = 8;
            tab->container = frag_extra[s];
            tab->scanned = 1;
            (*ntabs)++;
            made++;
        }
    }
    if (!made && tablet_pages > 0) {
        tabs[boss].scanned = 1;
        tabs[boss].cols = 0;
        tabs[boss].rows = 0;
        tabs[boss].item_count = 0;
        made = 1;
    }
    if (made) {
        tabs[boss].scanned = 1;
        tabs[boss].cols = 0;
        tabs[boss].rows = 0;
        tabs[boss].item_count = 0;
    }
}

static int socketable_item(const LiveItem *item) {
    if (strstr(item->item_class, "Soul")) return 1;
    if (strstr(item->base, "Rune") || strstr(item->name, "Rune")) return 1;
    if (strstr(item->base, "Idol") || strstr(item->name, "Idol")) return 1;
    return 0;
}

static int stash_grid_shape(uint32_t w, uint32_t h) {
    if (w == 12 && h >= 8 && h <= 16) return 1;
    if (w > 12 && w <= 512 && h >= 1 && h <= 16) return 1;
    return 0;
}

static void collect_small_ids(pid_t pid, unsigned long addr, size_t n, unsigned long *out, int *count, int cap) {
    unsigned char buf[0x400];
    if (!heap_ptr(addr) || n > sizeof(buf)) return;
    if (!read_mem(pid, addr, buf, n)) return;
    for (size_t i = 0; i + 8 <= n && *count < cap; i += 8) {
        unsigned long v = 0;
        memcpy(&v, buf + i, 8);
        if (v < 1 || v > 0x10000) continue;
        int dup = 0;
        for (int k = 0; k < *count; k++) if (out[k] == v) dup = 1;
        if (!dup) out[(*count)++] = v;
    }
}

static void assign_by_inventory_key(pid_t pid, unsigned long image, LiveTab *tabs, int index_count, unsigned long *seen_containers, int seen_count, int *chosen) {
    if (index_count <= 0 || seen_count <= 0) return;
    int limit = seen_count < 120 ? seen_count : 120;
    unsigned long id_ptr[256];
    unsigned long id_key[256];
    int id_n = 0;
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    char line[1024];
    while (maps && id_n < 256 && fgets(line, sizeof(line), maps)) {
        if (past_budget(&start, 6)) break;
        if (strstr(line, "/") || strstr(line, "[")) continue;
        unsigned long start_addr = 0, end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (strcmp(perms, "rw-p") != 0) continue;
        if (start_addr < HEAP_LO || end_addr <= start_addr || end_addr > HEAP_HI) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x10000 || size > 0x40000000UL) continue;
        unsigned char *buf = malloc(1 << 20);
        if (!buf) break;
        for (unsigned long off = 0; off < size && id_n < 256; off += (1 << 20) - 16) {
            if (past_budget(&start, 6)) break;
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            for (size_t i = 8; i + 16 <= want && id_n < 256; i += 8) {
                unsigned long prev = 0, val = 0, next = 0;
                memcpy(&prev, buf + i - 8, 8);
                memcpy(&val, buf + i, 8);
                memcpy(&next, buf + i + 8, 8);
                if (!heap_ptr(val) || next != val - 0x10 || prev < 1 || prev > 0x10000) continue;
                int slot = -1;
                for (int s = 0; s < limit; s++) if (seen_containers[s] == val) slot = s;
                if (slot < 0) continue;
                int dup = 0;
                for (int k = 0; k < id_n; k++) if (id_ptr[k] == val && id_key[k] == prev) dup = 1;
                if (dup) continue;
                id_ptr[id_n] = val;
                id_key[id_n] = prev;
                id_n++;
            }
        }
        free(buf);
    }
    if (maps) fclose(maps);
    if (id_n <= 0) return;
    unsigned long tab_keys[96][24];
    int tab_kn[96];
    memset(tab_kn, 0, sizeof(tab_kn));
    int tabs_n = index_count < 96 ? index_count : 96;
    for (int t = 0; t < tabs_n; t++) {
        if (!heap_ptr(tabs[t].record) || tabs[t].folder[0]) continue;
        if (is_boss_folder(tabs[t].name)) continue;
        collect_small_ids(pid, tabs[t].record, 0xC0, tab_keys[t], &tab_kn[t], 24);
        unsigned long ui = read_u64(pid, tabs[t].record + SIDEBAR_INV_OFF);
        unsigned long button = read_u64(pid, tabs[t].record + 0xA8);
        collect_small_ids(pid, ui, 0x400, tab_keys[t], &tab_kn[t], 24);
        collect_small_ids(pid, button, 0x200, tab_keys[t], &tab_kn[t], 24);
        if (!heap_ptr(ui) || in_image(image, ui)) continue;
        unsigned char head[0x100];
        if (!read_mem(pid, ui, head, sizeof(head))) continue;
        for (unsigned off = 0; off + 8 <= sizeof(head) && tab_kn[t] < 24; off += 8) {
            unsigned long child = 0;
            memcpy(&child, head + off, 8);
            if (!heap_ptr(child) || in_image(image, child)) continue;
            if (!in_image(image, read_u64(pid, child))) continue;
            collect_small_ids(pid, child, 0x80, tab_keys[t], &tab_kn[t], 24);
        }
    }
    for (int s = 0; s < limit; s++) {
        int owner = -1;
        int unique = 0;
        for (int i = 0; i < id_n; i++) {
            if (id_ptr[i] != seen_containers[s]) continue;
            int hits = 0;
            int tab = -1;
            for (int t = 0; t < tabs_n; t++) {
                for (int k = 0; k < tab_kn[t]; k++) {
                    if (tab_keys[t][k] != id_key[i]) continue;
                    hits++;
                    tab = t;
                    break;
                }
            }
            if (hits == 1) {
                if (!unique) { owner = tab; unique = 1; }
                else if (owner != tab) unique = 2;
            }
        }
        if (unique != 1 || owner < 0 || chosen[owner] >= 0) continue;
        if (strcmp(tabs[owner].kind, "folder") == 0) continue;
        if (!tabs[owner].folder[0] && is_boss_folder(tabs[owner].name)) continue;
        int taken = 0;
        for (int t = 0; t < index_count; t++) if (chosen[t] == s) taken = 1;
        if (taken) continue;
        uint32_t gw = read_u32(pid, seen_containers[s] + GRID_W_OFF);
        uint32_t gh = read_u32(pid, seen_containers[s] + GRID_H_OFF);
        if (!stash_grid_shape(gw, gh)) continue;
        chosen[owner] = s;
    }
}

static int live_object(pid_t pid, unsigned long image, unsigned long addr);

static void assign_loaded_pages(pid_t pid, unsigned long image, LiveTab *tabs, int index_count, unsigned long *seen_containers, int seen_count, int *chosen) {
    if (index_count <= 0 || seen_count <= 0) return;
    if (seen_count > 64) seen_count = 64;
    unsigned char best_d[64];
    unsigned char best_n[64];
    int best_tab[64];
    memset(best_d, 0xff, sizeof(best_d));
    memset(best_n, 0, sizeof(best_n));
    for (int s = 0; s < seen_count; s++) best_tab[s] = -1;
    for (int t = 0; t < index_count; t++) {
        if (!heap_ptr(tabs[t].record) || !heap_ptr(tabs[t].inv)) continue;
        if (strcmp(tabs[t].kind, "folder") == 0) continue;
        if (!tabs[t].folder[0] && is_boss_folder(tabs[t].name)) continue;
        unsigned long root = tabs[t].inv;
        if (!heap_ptr(root) || in_image(image, root)) continue;
        if (!live_object(pid, image, root) && read_u64(pid, root) != image + INV_UI_VT_RVA) continue;
        unsigned long queue[512];
        unsigned char qdepth[512];
        unsigned long visited[1024];
        memset(visited, 0, sizeof(visited));
        int qn = 1;
        queue[0] = root;
        qdepth[0] = 0;
        visited[0] = root;
        for (int qi = 0; qi < qn; qi++) {
            if (qdepth[qi] >= 4) continue;
            unsigned char node[0x180];
            if (!read_mem(pid, queue[qi], node, sizeof(node))) continue;
            for (unsigned off = 0; off + 8 <= sizeof(node); off += 8) {
                unsigned long child = 0;
                memcpy(&child, node + off, 8);
                if (!heap_ptr(child) || in_image(image, child)) continue;
                int slot = -1;
                for (int s = 0; s < seen_count; s++) if (seen_containers[s] == child) slot = s;
                if (slot >= 0) {
                    uint32_t gw = read_u32(pid, child + GRID_W_OFF);
                    uint32_t gh = read_u32(pid, child + GRID_H_OFF);
                    if (stash_grid_shape(gw, gh)) {
                        unsigned char depth = (unsigned char)(qdepth[qi] + 1);
                        if (depth < best_d[slot]) {
                            best_d[slot] = depth;
                            best_n[slot] = 1;
                            best_tab[slot] = t;
                        } else if (depth == best_d[slot] && best_tab[slot] != t) {
                            best_n[slot]++;
                        }
                    }
                    continue;
                }
                if (!in_image(image, read_u64(pid, child))) continue;
                unsigned hash = (unsigned)((child >> 4) & 1023);
                int guard = 0;
                while (visited[hash] && visited[hash] != child && guard++ < 1024) hash = (hash + 1) & 1023;
                if (visited[hash] == child || qn >= 512) continue;
                visited[hash] = child;
                queue[qn] = child;
                qdepth[qn] = (unsigned char)(qdepth[qi] + 1);
                qn++;
            }
        }
    }
    for (int s = 0; s < seen_count; s++) {
        if (best_n[s] != 1 || best_tab[s] < 0) continue;
        int tab = best_tab[s];
        if (strcmp(tabs[tab].kind, "folder") == 0 || chosen[tab] >= 0) continue;
        int taken = 0;
        for (int i = 0; i < index_count; i++) if (chosen[i] == s) taken = 1;
        if (taken) continue;
        chosen[tab] = s;
    }
}

static int live_object(pid_t pid, unsigned long image, unsigned long addr) {
    if (!heap_ptr(addr) || in_image(image, addr)) return 0;
    unsigned long vt = read_u64(pid, addr);
    return in_image(image, vt) && in_image(image, read_u64(pid, vt));
}

static unsigned long stash_panel_anchor(pid_t pid, unsigned long image, unsigned long content) {
    if (!live_object(pid, image, content)) return 0;
    unsigned long inner = read_u64(pid, content + 0x28);
    if (!heap_ptr(inner) || in_image(image, inner)) return 0;
    return inner + PANEL_PAGE_OFF;
}

/** Default stash tabs keep the real page content behind a wrapper at content+0x30. */
static unsigned long tab_page_content(pid_t pid, unsigned long image, unsigned long inv) {
    unsigned long content = heap_ptr(inv) ? read_u64(pid, inv + 0x28) : 0;
    if (!live_object(pid, image, content)) return 0;
    unsigned long extra = read_u64(pid, content + 0x30);
    if (!live_object(pid, image, extra)) return content;
    unsigned long wrapped = read_u64(pid, extra + 0x40);
    if (!live_object(pid, image, wrapped)) return content;
    unsigned long inner = read_u64(pid, wrapped + 0x28);
    if (read_u64(pid, wrapped + 0x60) != inner || !live_object(pid, image, inner)) return content;
    return wrapped;
}

static void assign_by_tab_panel(pid_t pid, unsigned long image, LiveTab *tabs, int index_count, unsigned long *seen_containers, int seen_count, int *chosen) {
    if (index_count <= 0 || seen_count <= 0) return;
    int limit = seen_count < 120 ? seen_count : 120;
    int tabs_n = index_count < 96 ? index_count : 96;
    unsigned long anchor[96];
    unsigned long content_vt[96];
    memset(anchor, 0, sizeof(anchor));
    memset(content_vt, 0, sizeof(content_vt));
    for (int t = 0; t < tabs_n; t++) {
        if (!heap_ptr(tabs[t].inv) || strcmp(tabs[t].kind, "folder") == 0) continue;
        unsigned long content = read_u64(pid, tabs[t].inv + 0x28);
        unsigned long found = stash_panel_anchor(pid, image, content);
        int matched = 0;
        if (found) {
            for (int s = 0; s < limit; s++) if (read_u64(pid, seen_containers[s] + PARENT_OFF) == found) matched = 1;
        }
        if (!matched) {
            unsigned long wrapped = tab_page_content(pid, image, tabs[t].inv);
            unsigned long wrapped_anchor = stash_panel_anchor(pid, image, wrapped);
            if (wrapped_anchor) {
                content = wrapped;
                found = wrapped_anchor;
            }
        }
        if (!found) continue;
        anchor[t] = found;
        content_vt[t] = read_u64(pid, content);
    }
    unsigned long panel_vt = 0;
    int panel_votes = 0;
    for (int t = 0; t < tabs_n; t++) {
        if (!content_vt[t]) continue;
        int earlier = 0;
        for (int u = 0; u < t; u++) if (content_vt[u] == content_vt[t]) earlier = 1;
        if (earlier) continue;
        int votes = 0;
        for (int u = 0; u < tabs_n; u++) {
            if (content_vt[u] != content_vt[t] || !anchor[u]) continue;
            int owners = 0;
            for (int v = 0; v < tabs_n; v++) if (anchor[v] == anchor[u]) owners++;
            if (owners != 1) continue;
            int pages = 0;
            for (int s = 0; s < limit; s++) {
                if (read_u64(pid, seen_containers[s] + PARENT_OFF) != anchor[u]) continue;
                uint32_t gw = read_u32(pid, seen_containers[s] + GRID_W_OFF);
                uint32_t gh = read_u32(pid, seen_containers[s] + GRID_H_OFF);
                if (gw == 12 && gh >= 11 && gh <= 12) pages++;
            }
            if (pages == 1) votes++;
        }
        if (votes > panel_votes) {
            panel_votes = votes;
            panel_vt = content_vt[t];
        }
    }
    if (panel_votes < 2) {
        memset(anchor, 0, sizeof(anchor));
    } else {
        for (int t = 0; t < tabs_n; t++) if (content_vt[t] != panel_vt) anchor[t] = 0;
    }
    for (int s = 0; s < limit; s++) {
        uint32_t gw = read_u32(pid, seen_containers[s] + GRID_W_OFF);
        uint32_t gh = read_u32(pid, seen_containers[s] + GRID_H_OFF);
        if (!stash_grid_shape(gw, gh)) continue;
        unsigned long parent = read_u64(pid, seen_containers[s] + PARENT_OFF);
        if (!heap_ptr(parent)) continue;
        int owner = -1;
        int hits = 0;
        for (int t = 0; t < tabs_n; t++) {
            if (!anchor[t] || anchor[t] != parent) continue;
            hits++;
            owner = t;
        }
        if (hits != 1 || owner < 0 || strcmp(tabs[owner].kind, "folder") == 0) continue;
        if (!tabs[owner].folder[0] && is_boss_folder(tabs[owner].name)) continue;
        for (int t = 0; t < tabs_n; t++) {
            if (t != owner && chosen[t] == s) chosen[t] = -1;
        }
        chosen[owner] = s;
    }
}

static int ui_reaches(pid_t pid, unsigned long image, unsigned long start, unsigned long target) {
    if (!heap_ptr(start) || !heap_ptr(target)) return 0;
    if (start == target) return 1;
    unsigned long queue[256];
    unsigned long seen[256];
    unsigned char depth[256];
    int qh = 0, qt = 0, nseen = 0;
    queue[qt] = start;
    depth[qt++] = 0;
    while (qh < qt && nseen < 256) {
        unsigned long cur = queue[qh];
        int d = depth[qh++];
        int already = 0;
        for (int s = 0; s < nseen; s++) if (seen[s] == cur) already = 1;
        if (already) continue;
        seen[nseen++] = cur;
        if (cur == target) return 1;
        if (d >= 5) continue;
        unsigned char raw[0x200];
        if (!read_mem(pid, cur, raw, sizeof(raw))) continue;
        for (unsigned off = 0; off + 8 <= sizeof(raw); off += 8) {
            unsigned long next = 0;
            memcpy(&next, raw + off, 8);
            if (!heap_ptr(next) || in_image(image, next) || qt >= 256) continue;
            if (!in_image(image, read_u64(pid, next)) && next != target) continue;
            queue[qt] = next;
            depth[qt++] = (unsigned char)(d + 1);
        }
    }
    return 0;
}

/** Normal stash tabs keep their page on a separate content object from the sidebar button. */
static void assign_unlinked_pages(pid_t pid, unsigned long image, LiveTab *tabs, int index_count, unsigned long *seen_containers, int seen_count, int *chosen) {
    if (index_count <= 0 || seen_count <= 0) return;
    int limit = seen_count < 120 ? seen_count : 120;
    int tabs_n = index_count < 96 ? index_count : 96;
    for (int s = 0; s < limit; s++) {
        uint32_t gw = read_u32(pid, seen_containers[s] + GRID_W_OFF);
        uint32_t gh = read_u32(pid, seen_containers[s] + GRID_H_OFF);
        if (!(gw == 12 && gh >= 11 && gh <= 12)) continue;
        int taken = 0;
        for (int t = 0; t < index_count; t++) if (chosen[t] == s) taken = 1;
        if (taken) continue;
        unsigned long parent = read_u64(pid, seen_containers[s] + PARENT_OFF);
        if (!heap_ptr(parent) || parent < PANEL_PAGE_OFF) continue;
        unsigned long panel = parent - PANEL_PAGE_OFF;
        unsigned long content = read_u64(pid, panel + PARENT_OFF);
        if (!live_object(pid, image, content)) continue;
        if (read_u64(pid, content + 0x28) != panel && read_u64(pid, content + 0x60) != panel) continue;
        int owner = -1;
        int hits = 0;
        for (int t = 0; t < tabs_n; t++) {
            if (chosen[t] >= 0 || strcmp(tabs[t].kind, "folder") == 0) continue;
            if (!tabs[t].folder[0] && is_boss_folder(tabs[t].name)) continue;
            unsigned long roots[4] = {
                tabs[t].inv,
                tabs[t].record,
                tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0,
                tab_page_content(pid, image, tabs[t].inv)
            };
            int linked = 0;
            for (int r = 0; r < 4 && !linked; r++) {
                if (ui_reaches(pid, image, roots[r], content) || ui_reaches(pid, image, roots[r], panel)) linked = 1;
            }
            if (!linked) continue;
            hits++;
            owner = t;
        }
        if (hits != 1 || owner < 0) continue;
        chosen[owner] = s;
    }
}

static int listed_page_family(pid_t pid, unsigned long image, unsigned long container) {
    LiveItem *sample = calloc(16, sizeof(LiveItem));
    if (!sample) return 0;
    int n = 0;
    walk_inventory(pid, image, container, 0, sample, &n, 16);
    int runes = 0;
    int currency = 0;
    for (int i = 0; i < n; i++) {
        if (socketable_item(&sample[i])) runes++;
        else if (strcmp(sample[i].item_class, "Currency") == 0) currency++;
    }
    free(sample);
    if (n > 0 && runes * 2 >= n) return 1;
    if (n > 0 && currency * 2 >= n) return 2;
    return 0;
}

static int tab_named(LiveTab *tabs, int count, const char *name) {
    for (int i = 0; i < count; i++) if (strcmp(tabs[i].name, name) == 0) return i;
    return -1;
}

static int exe_stamp(pid_t pid, unsigned long *size, unsigned long *mtime) {
    char maps_path[64];
    snprintf(maps_path, sizeof(maps_path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(maps_path, "r");
    if (!maps) return 0;
    char line[1024];
    char exe[512];
    exe[0] = '\0';
    while (fgets(line, sizeof(line), maps)) {
        if (!strstr(line, "PathOfExile") || !strstr(line, ".exe")) continue;
        char *slash = strchr(line, '/');
        if (!slash) continue;
        size_t n = strcspn(slash, "\n");
        if (n >= sizeof(exe)) n = sizeof(exe) - 1;
        memcpy(exe, slash, n);
        exe[n] = '\0';
        break;
    }
    fclose(maps);
    struct stat st;
    if (!exe[0] || stat(exe, &st) != 0) return 0;
    *size = (unsigned long)st.st_size;
    *mtime = (unsigned long)st.st_mtime;
    return 1;
}

static unsigned long cached_container_rva(pid_t pid, unsigned long image) {
    unsigned long size = 0;
    unsigned long mtime = 0;
    if (!exe_stamp(pid, &size, &mtime)) return 0;
    FILE *cache = fopen("/home/deck/.config/reliquary/reliquary/stash-layout", "r");
    if (!cache) return 0;
    unsigned long cached_size = 0;
    unsigned long cached_mtime = 0;
    unsigned long rva = 0;
    int ok = fscanf(cache, "%lx %lx %lx", &cached_size, &cached_mtime, &rva) == 3;
    fclose(cache);
    if (!ok || cached_size != size || cached_mtime != mtime || !rva) return 0;
    if (!in_image(image, read_u64(pid, image + rva))) return 0;
    return rva;
}

static void remember_container_rva(pid_t pid, unsigned long rva) {
    unsigned long size = 0;
    unsigned long mtime = 0;
    if (!rva || !exe_stamp(pid, &size, &mtime)) return;
    FILE *cache = fopen("/home/deck/.config/reliquary/reliquary/stash-layout", "w");
    if (!cache) return;
    fprintf(cache, "%lx %lx %lx\n", size, mtime, rva);
    fclose(cache);
}

static unsigned long learn_container_rva(pid_t pid, unsigned long image) {
    unsigned long cached = cached_container_rva(pid, image);
    if (cached) return cached;
    typedef struct { unsigned long rva; int boxes; } Vote;
    Vote votes[32];
    int nvotes = 0;
    memset(votes, 0, sizeof(votes));
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    if (!maps) return 0;
    char line[1024];
    while (fgets(line, sizeof(line), maps)) {
        if (past_budget(&start, 12)) break;
        if (strstr(line, "/") || strstr(line, "[")) continue;
        unsigned long start_addr = 0;
        unsigned long end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (strcmp(perms, "rw-p") != 0) continue;
        if (start_addr < HEAP_LO || end_addr <= start_addr || end_addr > HEAP_HI) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x10000 || size > 0x40000000UL) continue;
        unsigned char *buf = malloc(1 << 20);
        if (!buf) break;
        for (unsigned long off = 0; off < size; off += (1 << 20) - 0x1a0) {
            if (past_budget(&start, 12)) break;
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            if (want < 0x1a0) continue;
            for (size_t i = 0; i + 0x1a0 <= want; i += 8) {
                unsigned long vt = 0;
                memcpy(&vt, buf + i, 8);
                if (!in_image(image, vt)) continue;
                uint32_t gw = 0;
                uint32_t gh = 0;
                uint32_t gn = 0;
                unsigned long map = 0;
                memcpy(&gw, buf + i + GRID_W_OFF, 4);
                memcpy(&gh, buf + i + GRID_H_OFF, 4);
                memcpy(&gn, buf + i + 0x190, 4);
                memcpy(&map, buf + i + MAP_OFF, 8);
                int box = gw == 12 && gh >= 11 && gh <= 12;
                int wide = gw > 12 && gw <= 512 && gh >= 1 && gh <= 16;
                if ((!box && !wide) || gn > 2000 || !heap_ptr(map)) continue;
                if (!in_image(image, read_u64(pid, vt))) continue;
                unsigned long rva = vt - image;
                int slot = -1;
                for (int v = 0; v < nvotes; v++) if (votes[v].rva == rva) slot = v;
                if (slot < 0 && nvotes < 32) {
                    slot = nvotes++;
                    votes[slot].rva = rva;
                }
                if (slot >= 0 && box) votes[slot].boxes++;
            }
        }
        free(buf);
    }
    fclose(maps);
    int best = -1;
    for (int v = 0; v < nvotes; v++) {
        if (votes[v].boxes < 1) continue;
        if (best < 0 || votes[v].boxes > votes[best].boxes) best = v;
    }
    if (best < 0) return 0;
    remember_container_rva(pid, votes[best].rva);
    return votes[best].rva;
}

static int decode_stash(pid_t pid, unsigned long image) {
    unsigned long vtable = image + ITEM_VIEW_RVA;
    unsigned long box_rva = CONTAINER_VT_RVA;
    unsigned long first = read_u64(pid, vtable);
    unsigned long box_first = read_u64(pid, image + box_rva);
    int view_ok = first >= image && first < image + IMAGE_SIZE;
    int box_ok = box_first >= image && box_first < image + IMAGE_SIZE;
    if (!box_ok) {
        unsigned long learned = learn_container_rva(pid, image);
        if (learned && in_image(image, read_u64(pid, image + learned))) {
            box_rva = learned;
            box_ok = 1;
        }
    }
    if (!view_ok && !box_ok) return 0;
    unsigned long box_vt = image + box_rva;
    unsigned char needle[8];
    unsigned char box_needle[8];
    memcpy(needle, &vtable, 8);
    memcpy(box_needle, &box_vt, 8);
    LiveItem *items = calloc(MAX_ITEMS, sizeof(LiveItem));
    LiveTab *tabs = calloc(MAX_TABS, sizeof(LiveTab));
    if (!items || !tabs) {
        free(items);
        free(tabs);
        return 0;
    }
    int index_count = collect_stash_index(pid, image, tabs, MAX_TABS);
    unsigned long seen_containers[128];
    unsigned long frag_extra[256];
    int frag_extra_n = 0;
    unsigned long seen_view_at[128];
    unsigned long extra_view_at[128][4];
    int extra_view_n[128];
    int seen_views[128];
    int seen_count = 0;
    unsigned long extra_views[8];
    int extra_n = 0;
    int examined = 0;
    int wide12 = 0;
    uint32_t wide_h[8];
    int wide_n = 0;
    int wide_map = 0;
    unsigned long *seen_hash = calloc(8192, sizeof(unsigned long));
    if (!seen_hash) {
        free(items);
        free(tabs);
        return 0;
    }
    uint32_t size_w[16];
    uint32_t size_h[16];
    int size_n[16];
    int size_used = 0;
    memset(size_w, 0, sizeof(size_w));
    memset(size_h, 0, sizeof(size_h));
    memset(size_n, 0, sizeof(size_n));
    unsigned long cand[24];
    unsigned long cand_view[24];
    int cand_n = 0;
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    if (!maps) {
        free(items);
        free(tabs);
        return 0;
    }
    char line[1024];
    while (fgets(line, sizeof(line), maps)) {
        if (past_budget(&start, 6)) break;
        if (strstr(line, "/") || strstr(line, "[")) continue;
        unsigned long start_addr = 0;
        unsigned long end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (strcmp(perms, "rw-p") != 0) continue;
        if (start_addr < HEAP_LO || end_addr <= start_addr || end_addr > HEAP_HI) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x10000 || size > 0x40000000UL) continue;
        unsigned char *buf = malloc(1 << 20);
        if (!buf) break;
        for (unsigned long off = 0; off < size; off += (1 << 20) - 8) {
            if (past_budget(&start, 6)) break;
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            for (size_t i = 0; i + 8 <= want; i += 8) {
                int is_view = view_ok && memcmp(buf + i, needle, 8) == 0;
                int is_box = box_ok && memcmp(buf + i, box_needle, 8) == 0;
                if (!is_view && !is_box) continue;
                unsigned long view = 0;
                unsigned long container = 0;
                if (is_view) {
                    view = start_addr + off + i;
                    container = read_u64(pid, view + VIEW_CONTAINER_OFF);
                } else {
                    container = start_addr + off + i;
                }
                if (!heap_ptr(container) || in_image(image, container)) continue;
                unsigned hash = (unsigned)((container >> 4) & 8191);
                int probes = 0;
                while (seen_hash[hash] && seen_hash[hash] != container && probes < 8192) {
                    hash = (hash + 1) & 8191;
                    probes++;
                }
                if (probes >= 8192) continue;
                if (seen_hash[hash] == container) {
                    for (int s = 0; s < seen_count; s++) {
                        if (seen_containers[s] != container) continue;
                        seen_views[s]++;
                        if (extra_view_n[s] < 4) extra_view_at[s][extra_view_n[s]++] = view;
                    }
                    continue;
                }
                seen_hash[hash] = container;
                examined++;
                uint32_t grid_w = read_u32(pid, container + GRID_W_OFF);
                uint32_t grid_h = read_u32(pid, container + GRID_H_OFF);
                if (grid_w > 0 && grid_w <= 32 && grid_h > 0 && grid_h <= 32) {
                    int bucket = -1;
                    for (int b = 0; b < size_used; b++) if (size_w[b] == grid_w && size_h[b] == grid_h) bucket = b;
                    if (bucket < 0 && size_used < 16) {
                        bucket = size_used++;
                        size_w[bucket] = grid_w;
                        size_h[bucket] = grid_h;
                    }
                    if (bucket >= 0) size_n[bucket]++;
                }
                if (cand_n < 24 && grid_w >= 8 && grid_w <= 24 && grid_h >= 8 && grid_h <= 24) {
                    cand[cand_n] = container;
                    cand_view[cand_n] = view;
                    cand_n++;
                }
                if (grid_w == 12) {
                    wide12++;
                    if (heap_ptr(read_u64(pid, container + MAP_OFF))) wide_map++;
                    if (wide_n < 8) wide_h[wide_n++] = grid_h;
                }
                uint32_t grid_n = read_u32(pid, container + 0x190);
                int standard_page = grid_w == 12 && grid_h >= 5 && grid_h <= 16;
                int listed_page = grid_w > 12 && grid_w <= 512 && grid_h >= 1 && grid_h <= 16 && grid_n >= 1 && grid_n <= 400;
                int special_page = grid_n >= 1 && grid_n <= 400 && grid_w >= 6 && grid_w <= 32 && grid_h >= 6 && grid_h <= 32;
                int fragment_slot = grid_n >= 1 && grid_n <= 8 && grid_w >= 1 && grid_w <= 4 && grid_h >= 1 && grid_h <= 4;
                int empty_tablet = grid_w == 12 && grid_h == 8 && grid_n == 0;
                int stash_page = standard_page || listed_page || special_page;
                if ((empty_tablet || fragment_slot) && heap_ptr(read_u64(pid, container + MAP_OFF)) && frag_extra_n < 256) {
                    int dup = 0;
                    for (int f = 0; f < frag_extra_n; f++) if (frag_extra[f] == container) dup = 1;
                    if (!dup) frag_extra[frag_extra_n++] = container;
                }
                if (!stash_page || !heap_ptr(read_u64(pid, container + MAP_OFF))) continue;
                if (grid_w == 12 && grid_h == 8 && grid_n == 0) continue;
                if (seen_count >= 120) continue;
                int slot = seen_count++;
                seen_containers[slot] = container;
                seen_view_at[slot] = view;
                extra_view_n[slot] = 0;
                seen_views[slot] = 1;
            }
        }
        free(buf);
    }
    fclose(maps);
    if (0 && index_count >= 8) {
        int copies[MAX_TABS];
        memset(copies, 0, sizeof(copies));
        FILE *nf = fopen(path, "r");
        unsigned char *nb = malloc(1 << 20);
        char nl[1024];
        while (nf && nb && fgets(nl, sizeof(nl), nf)) {
            if (strstr(nl, "/") || strstr(nl, "[")) continue;
            unsigned long a = 0, baddr = 0;
            char perms[8];
            if (sscanf(nl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
            unsigned long size = baddr - a;
            if (size < 0x10000 || size > 0x40000000UL) continue;
            for (unsigned long off = 0; off < size; off += (1 << 20) - 8) {
                size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                if (!read_mem(pid, a + off, nb, want)) continue;
                for (int t = 0; t < index_count; t++) {
                    size_t len = strlen(tabs[t].name);
                    if (len < 3 || len > 24) continue;
                    unsigned char pat[48];
                    for (size_t c = 0; c < len; c++) {
                        pat[c * 2] = (unsigned char)tabs[t].name[c];
                        pat[c * 2 + 1] = 0;
                    }
                    unsigned char *p = nb;
                    while ((p = memmem(p, nb + want - p, pat, len * 2)) != NULL) {
                        size_t i = (size_t)(p - nb);
                        unsigned long slen = 0;
                        if (i + 0x18 <= want) memcpy(&slen, nb + i + 0x10, 8);
                        if (slen == len) copies[t]++;
                        p += 2;
                    }
                }
            }
        }
        if (nf) fclose(nf);
        free(nb);
        for (int t = 0; t < index_count; t++) fprintf(stderr, "copies %s %d\n", tabs[t].name, copies[t]);
    }
    goto assign_pages;
    if (index_count >= 8) {
        unsigned char widgets_mem[16][0x80];
        int have = 0;
        memset(widgets_mem, 0, sizeof(widgets_mem));
        for (int t = 0; t < index_count && t < 16; t++) {
            unsigned long widget = heap_ptr(tabs[t].record) ? read_u64(pid, tabs[t].record + 0x20) : 0;
            if (heap_ptr(widget) && read_mem(pid, widget, widgets_mem[t], 0x80)) have++;
        }
        if (have >= 8) {
            for (unsigned off = 0; off < 0x80; off++) {
                int ones = 0;
                int who = -1;
                int zeros = 0;
                for (int t = 0; t < index_count && t < 16; t++) {
                    if (widgets_mem[t][off] == 1) { ones++; who = t; }
                    if (widgets_mem[t][off] == 0) zeros++;
                }
                if (ones == 1 && zeros >= index_count - 2) fprintf(stderr, "flag %s +%02x\n", tabs[who].name, off);
            }
            for (unsigned off = 0; off < 0x80; off++) {
                int best = 0;
                unsigned char mode = 0;
                for (int t = 0; t < index_count && t < 16; t++) {
                    int n = 0;
                    for (int u = 0; u < index_count && u < 16; u++) if (widgets_mem[u][off] == widgets_mem[t][off]) n++;
                    if (n > best) { best = n; mode = widgets_mem[t][off]; }
                }
                if (best >= index_count - 2) {
                    for (int t = 0; t < index_count && t < 16; t++) {
                        if (widgets_mem[t][off] != mode) fprintf(stderr, "widget %s +%02x\n", tabs[t].name, off);
                    }
                }
            }
        }
    }
    if (index_count >= 8 && tabs[0].record) {
        unsigned long heads[6] = {
            read_u64(pid, tabs[0].record - 0xb0),
            read_u64(pid, tabs[0].record - 0x98),
            read_u64(pid, tabs[0].record - 0x38),
            read_u64(pid, tabs[0].record - 0x10),
            read_u64(pid, tabs[0].record - 0x08),
            tabs[0].record - 0x200
        };
        for (int h = 0; h < 6; h++) {
            if (h < 5 && !heap_ptr(heads[h])) continue;
            for (unsigned off = 0; off <= 0x200; off += 8) {
                unsigned long v = read_u64(pid, heads[h] + off);
                for (int t = 0; t < index_count; t++) {
                    unsigned long widget = heap_ptr(tabs[t].record) ? read_u64(pid, tabs[t].record + 0x20) : 0;
                    if (v == tabs[t].record || (widget && v == widget) || (tabs[t].inv && v == tabs[t].inv)) {
                        fprintf(stderr, "head %d +%03x %s\n", h, off, tabs[t].name);
                    }
                    unsigned long first = read_u64(pid, tabs[t].record);
                    unsigned long name_at = heap_ptr(first) ? first : tabs[t].record;
                    if (v == name_at) fprintf(stderr, "headname %d +%03x %s\n", h, off, tabs[t].name);
                    for (int s = 0; s < seen_count; s++) {
                        if (v == seen_containers[s] || v == seen_view_at[s]) fprintf(stderr, "headpage %d +%03x s%d\n", h, off, s);
                    }
                }
            }
        }
    }
    if (index_count >= 8 && tabs[0].record) {
        fprintf(stderr, "hdr");
        for (unsigned off = 4; off <= 0x200; off += 4) {
            uint32_t v = read_u32(pid, tabs[0].record - off);
            if (v > 0 && v < 14) fprintf(stderr, " -%03x:%u", off, v);
        }
        fprintf(stderr, "\n");
        if (heap_ptr(read_u64(pid, tabs[0].record - 0xb0))) {
            unsigned long head = read_u64(pid, tabs[0].record - 0xb0);
            fprintf(stderr, "head");
            for (unsigned off = 0; off <= 0x100; off += 4) {
                uint32_t v = read_u32(pid, head + off);
                if (v < 14) fprintf(stderr, " %x:%u", off, v);
            }
            fprintf(stderr, "\n");
        }
    }
    struct timespec done;
    clock_gettime(CLOCK_MONOTONIC, &done);
    fprintf(stderr, "index %d grids %d examined %d scan %ld wide12 %d mapped %d", index_count, seen_count, examined, (long)(done.tv_sec - start.tv_sec), wide12, wide_map);
    for (int i = 0; i < wide_n; i++) fprintf(stderr, " h%u", wide_h[i]);
    fprintf(stderr, "\n");
    if (index_count >= 8) {
        for (int s = 0; s < seen_count; s++) {
            uint32_t grid_w = read_u32(pid, seen_containers[s] + GRID_W_OFF);
            uint32_t grid_h = read_u32(pid, seen_containers[s] + GRID_H_OFF);
            fprintf(stderr, "stored %ux%u kind %u\n", grid_w, grid_h, read_u32(pid, seen_containers[s] + 0x1e8));
            if (grid_w == 0 || grid_w > 24 || grid_h == 0 || grid_h > 24) continue;
            int bucket = -1;
            for (int b = 0; b < size_used; b++) if (size_w[b] == grid_w && size_h[b] == grid_h) bucket = b;
            if (bucket < 0 && size_used < 16) {
                bucket = size_used++;
                size_w[bucket] = grid_w;
                size_h[bucket] = grid_h;
            }
            if (bucket >= 0) size_n[bucket]++;
            int stash_page = grid_w == 12 && grid_h >= 5 && grid_h <= 16;
            if (!stash_page || !heap_ptr(read_u64(pid, seen_containers[s] + MAP_OFF))) continue;
            int probe_n = 0;
            walk_inventory(pid, image, seen_containers[s], 0, items, &probe_n, MAX_ITEMS);
            unsigned long sentinel = read_u64(pid, seen_containers[s] + MAP_OFF);
            unsigned long root = heap_ptr(sentinel) ? read_u64(pid, sentinel + 8) : 0;
            int nodes = 0;
            int slots = 0;
            int sample_x = -1;
            int sample_y = -1;
            unsigned long node = root;
            unsigned long seen_nodes[64];
            while (heap_ptr(node) && node != sentinel && nodes < 64) {
                int dup = 0;
                for (int n = 0; n < nodes; n++) if (seen_nodes[n] == node) dup = 1;
                if (dup) break;
                seen_nodes[nodes++] = node;
                unsigned long slotv = read_u64(pid, node + 0x28);
                if (heap_ptr(slotv)) {
                    slots++;
                    if (sample_x < 0) {
                        sample_x = (int)read_u32(pid, slotv + 8);
                        sample_y = (int)read_u32(pid, slotv + 12);
                    }
                }
                unsigned long right = read_u64(pid, node + 0x10);
                if (heap_ptr(right) && right != sentinel && read_u8(pid, right + 0x19) == 0) node = right;
                else {
                    unsigned long parent = read_u64(pid, node + 8);
                    if (!heap_ptr(parent) || parent == sentinel) break;
                    node = parent;
                }
            }
            fprintf(stderr, "page %ux%u views %d items %d nodes %d slots %d at %d,%d\n", grid_w, grid_h, seen_views[s], probe_n, nodes, slots, sample_x, sample_y);
            fprintf(stderr, "  mapflag %u left %d right %d slot %d\n", heap_ptr(root) ? read_u8(pid, root + 0x19) : 99, heap_ptr(root) && heap_ptr(read_u64(pid, root)), heap_ptr(root) && heap_ptr(read_u64(pid, root + 0x10)), heap_ptr(root) && heap_ptr(read_u64(pid, root + 0x28)));
            if (grid_h != 5 && grid_h >= 8) {
                int named = tab_from_panel(pid, image, seen_view_at[s], tabs, index_count);
                fprintf(stderr, "  named %d parents %d\n", named, tab_from_parents(pid, image, seen_view_at[s], tabs, index_count));
                if (probe_n > 1) {
                    unsigned long sentinel2 = read_u64(pid, seen_containers[s] + MAP_OFF);
                    unsigned long node2 = heap_ptr(sentinel2) ? read_u64(pid, sentinel2 + 8) : 0;
                    unsigned long slot2 = heap_ptr(node2) ? read_u64(pid, node2 + 0x28) : 0;
                    unsigned long item2 = heap_ptr(slot2) ? read_u64(pid, slot2) : 0;
                    if (heap_ptr(item2)) {
                        fprintf(stderr, "  shared");
                        for (unsigned off = 0; off <= 0x180; off += 4) {
                            uint32_t v = read_u32(pid, item2 + off);
                            if (v > 0 && v < 14) fprintf(stderr, " +%03x:%u", off, v);
                        }
                        fprintf(stderr, "\n");
                    }
                }
                for (int t = 0; t < 0 && t < index_count; t++) {
                    if (!heap_ptr(tabs[t].inv)) continue;
                    for (unsigned off = 0; off <= 0x100; off += 4) {
                        uint32_t id = read_u32(pid, tabs[t].inv + off);
                        if (id < 32) continue;
                        int unique = 1;
                        for (int u = 0; u < index_count && unique; u++) {
                            if (u == t || !heap_ptr(tabs[u].inv)) continue;
                            if (read_u32(pid, tabs[u].inv + off) == id) unique = 0;
                        }
                        if (!unique) continue;
                        for (unsigned po = 0; po <= 0x220; po += 4) {
                            if (read_u32(pid, seen_containers[s] + po) == id) {
                                fprintf(stderr, "  idmatch %s inv+%03x box+%03x\n", tabs[t].name, off, po);
                            }
                        }
                    }
                }
                if (0) {
                    unsigned long queue[200];
                    unsigned long seenq[200];
                    int depthq[200];
                    int qh = 0, qt = 0, nq = 0;
                    queue[qt] = seen_view_at[s];
                    depthq[qt++] = 0;
                    queue[qt] = seen_containers[s];
                    depthq[qt++] = 0;
                    while (qh < qt && nq < 200) {
                        unsigned long cur = queue[qh];
                        int d = depthq[qh++];
                        int already = 0;
                        for (int z = 0; z < nq; z++) if (seenq[z] == cur) already = 1;
                        if (already) continue;
                        seenq[nq++] = cur;
                        unsigned char blob[0x200];
                        if (!read_mem(pid, cur, blob, sizeof(blob))) continue;
                        for (int t = 0; t < index_count; t++) {
                            size_t len = strlen(tabs[t].name);
                            if (len < 3 || len > 24) continue;
                            unsigned char pat[48];
                            for (size_t c = 0; c < len; c++) {
                                pat[c * 2] = (unsigned char)tabs[t].name[c];
                                pat[c * 2 + 1] = 0;
                            }
                            if (memmem(blob, sizeof(blob), pat, len * 2)) fprintf(stderr, "  raw %s depth %d\n", tabs[t].name, d);
                        }
                        if (d >= 4) continue;
                        for (unsigned off = 0; off + 8 <= sizeof(blob); off += 8) {
                            unsigned long next = 0;
                            memcpy(&next, blob + off, 8);
                            if (!heap_ptr(next) || in_image(image, next) || qt >= 200) continue;
                            queue[qt] = next;
                            depthq[qt++] = d + 1;
                        }
                    }
                }
                for (unsigned off = 0; off <= 0x300; off += 8) {
                    unsigned long p = read_u64(pid, seen_view_at[s] + off);
                    if (!heap_ptr(p) || in_image(image, p)) continue;
                    unsigned char blob[0x200];
                    if (!read_mem(pid, p, blob, sizeof(blob))) continue;
                    for (int t = 0; t < index_count; t++) {
                        size_t len = strlen(tabs[t].name);
                        if (len < 3 || len > 24) continue;
                        unsigned char pat[48];
                        for (size_t c = 0; c < len; c++) {
                            pat[c * 2] = (unsigned char)tabs[t].name[c];
                            pat[c * 2 + 1] = 0;
                        }
                        if (memmem(blob, sizeof(blob), pat, len * 2)) fprintf(stderr, "  viewtext %s +%03x\n", tabs[t].name, off);
                    }
                    for (unsigned o2 = 0; o2 <= 0x80; o2 += 8) {
                        unsigned long q = 0;
                        memcpy(&q, blob + o2, 8);
                        if (!heap_ptr(q) || in_image(image, q)) continue;
                        unsigned char blob2[0x180];
                        if (!read_mem(pid, q, blob2, sizeof(blob2))) continue;
                        for (int t = 0; t < index_count; t++) {
                            size_t len = strlen(tabs[t].name);
                            if (len < 3 || len > 24) continue;
                            unsigned char pat[48];
                            for (size_t c = 0; c < len; c++) {
                                pat[c * 2] = (unsigned char)tabs[t].name[c];
                                pat[c * 2 + 1] = 0;
                            }
                            if (memmem(blob2, sizeof(blob2), pat, len * 2)) fprintf(stderr, "  viewtext2 %s +%03x +%03x\n", tabs[t].name, off, o2);
                        }
                    }
                    for (int t = 0; t < 0; t++) {
                        size_t len = 0;
                        if (len) fprintf(stderr, "  viewtext %s +%03x\n", tabs[t].name, off);
                    }
                }
                for (int t = 0; t < index_count; t++) {
                    unsigned long roots[3] = {tabs[t].record, tabs[t].inv, heap_ptr(tabs[t].record) ? read_u64(pid, tabs[t].record + 0x20) : 0};
                    unsigned spans[3] = {0xb0, 0x400, 0x200};
                    for (int r = 0; r < 3; r++) {
                        if (!heap_ptr(roots[r])) continue;
                        for (unsigned off = 0; off <= spans[r]; off += 8) {
                            unsigned long v = read_u64(pid, roots[r] + off);
                            if (v == seen_containers[s] || v == seen_view_at[s]) fprintf(stderr, "  tab %s root %d +%03x\n", tabs[t].name, r, off);
                            if (!heap_ptr(v) || in_image(image, v)) continue;
                            for (unsigned o2 = 0; o2 <= 0x80; o2 += 8) {
                                unsigned long w = read_u64(pid, v + o2);
                                if (w == seen_containers[s] || w == seen_view_at[s]) fprintf(stderr, "  tab %s root %d +%03x hop +%03x\n", tabs[t].name, r, off, o2);
                            }
                        }
                    }
                }
                if (probe_n > 0) {
                    fprintf(stderr, "  viewints");
                    for (unsigned off = 0; off <= 0x300; off += 4) {
                        uint32_t v = read_u32(pid, seen_view_at[s] + off);
                        if (v > 0 && v < 14) fprintf(stderr, " +%03x:%u", off, v);
                    }
                    fprintf(stderr, "\n  boxints");
                    for (unsigned off = 0; off <= 0x220; off += 4) {
                        uint32_t v = read_u32(pid, seen_containers[s] + off);
                        if (v > 0 && v < 14) fprintf(stderr, " +%03x:%u", off, v);
                    }
                    fprintf(stderr, "\n");
                }
                for (int t = 0; t < index_count; t++) {
                    if (tabs[t].inv && tabs[t].inv == seen_containers[s]) fprintf(stderr, "  inv is box %s\n", tabs[t].name);
                    for (unsigned off = 0; off <= 0x280; off += 8) {
                        unsigned long v = read_u64(pid, seen_containers[s] + off);
                        if (tabs[t].inv && v == tabs[t].inv) fprintf(stderr, "  box has inv %s +%03x\n", tabs[t].name, off);
                        if (tabs[t].record && v == tabs[t].record) fprintf(stderr, "  box has record %s +%03x\n", tabs[t].name, off);
                    }
                    for (unsigned off = 0; off <= 0x300; off += 8) {
                        unsigned long v = read_u64(pid, seen_view_at[s] + off);
                        if (tabs[t].inv && v == tabs[t].inv) fprintf(stderr, "  view has inv %s +%03x\n", tabs[t].name, off);
                        if (tabs[t].record && v == tabs[t].record) fprintf(stderr, "  view has record %s +%03x\n", tabs[t].name, off);
                    }
                }
                if (probe_n > 0) {
                    for (unsigned off = 0; off <= 0x200; off += 4) {
                        uint32_t v = read_u32(pid, seen_containers[s] + off);
                        uint32_t prev = off >= 4 ? read_u32(pid, seen_containers[s] + off - 4) : 1;
                        if (v > 0 && v < 14 && prev == 0) fprintf(stderr, "  box+%03x %u\n", off, v);
                    }
                }
                unsigned long sentinel = read_u64(pid, seen_containers[s] + MAP_OFF);
                unsigned long node = heap_ptr(sentinel) ? read_u64(pid, sentinel + 8) : 0;
                unsigned long slotv = heap_ptr(node) ? read_u64(pid, node + 0x28) : 0;
                unsigned long item = heap_ptr(slotv) ? read_u64(pid, slotv) : 0;
                if (heap_ptr(item)) {
                    for (unsigned off = 0; off <= 0x180; off += 4) {
                        uint32_t v = read_u32(pid, item + off);
                        if (v < 16) fprintf(stderr, "  item+%03x %u\n", off, v);
                    }
                }
                for (int t = 0; t < index_count; t++) {
                    unsigned long widget = heap_ptr(tabs[t].record) ? read_u64(pid, tabs[t].record + 0x20) : 0;
                    if (tab_reaches(pid, image, tabs[t].inv, seen_containers[s]) || tab_reaches(pid, image, widget, seen_containers[s]) || tab_reaches(pid, image, tabs[t].record, seen_containers[s])) {
                        fprintf(stderr, "  reaches %s\n", tabs[t].name);
                    }
                }
            }
            if (seen_views[s] >= 20) {
                unsigned char body[0x280];
                if (read_mem(pid, seen_containers[s], body, sizeof(body))) {
                    for (unsigned off = 0x100; off + 8 <= sizeof(body); off += 8) {
                        unsigned long cand = 0;
                        memcpy(&cand, body + off, 8);
                        if (!heap_ptr(cand)) continue;
                        unsigned long child = read_u64(pid, cand + 8);
                        if (!heap_ptr(child)) continue;
                        int found = 0;
                        unsigned long cursor = child;
                        for (int step = 0; step < 8 && heap_ptr(cursor) && cursor != cand; step++) {
                            if (heap_ptr(read_u64(pid, cursor + 0x28))) found++;
                            cursor = read_u64(pid, cursor + 0x10);
                        }
                        if (found >= 3) fprintf(stderr, "  map +%03x slots %d\n", off, found);
                    }
                }
            }
        }
    }
    for (int b = 0; b < size_used; b++) fprintf(stderr, "size %ux%u x%d\n", size_w[b], size_h[b], size_n[b]);
    unsigned long target = 0;
    unsigned long target_view = 0;
    for (int s = 0; s < seen_count; s++) {
        uint32_t page_h = read_u32(pid, seen_containers[s] + GRID_H_OFF);
        if (page_h >= 8 && page_h <= 12 && page_h != 5) {
            target = seen_containers[s];
            target_view = seen_view_at[s];
            break;
        }
    }
    if (index_count >= 8 && seen_count > 0) {
        unsigned long wraps[8];
        int nwraps = 0;
        /* filled below if holders are known; search wrappers after holder pass */
        (void)wraps;
        (void)nwraps;
    }
    if (0 && index_count >= 8 && seen_count > 0) {
        FILE *nf = fopen(path, "r");
        unsigned char *nb = malloc(1 << 20);
        char nl[1024];
        int name_hits = 0;
        while (nf && nb && name_hits < 40 && fgets(nl, sizeof(nl), nf)) {
            if (strstr(nl, "/") || strstr(nl, "[")) continue;
            unsigned long a = 0, baddr = 0;
            char perms[8];
            if (sscanf(nl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
            unsigned long size = baddr - a;
            if (size < 0x10000 || size > 0x40000000UL) continue;
            for (unsigned long off = 0; off < size && name_hits < 40; off += (1 << 20) - 8) {
                size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                if (!read_mem(pid, a + off, nb, want)) continue;
                for (int t = 0; t < index_count && name_hits < 40; t++) {
                    size_t len = strlen(tabs[t].name);
                    if (len < 3 || len > 24) continue;
                    unsigned char pat[52];
                    for (size_t c = 0; c < len; c++) {
                        pat[c * 2] = (unsigned char)tabs[t].name[c];
                        pat[c * 2 + 1] = 0;
                    }
                    unsigned char *p = nb;
                    size_t left = want;
                    while (left >= len * 2 && (p = memmem(p, left, pat, len * 2)) != NULL) {
                        size_t i = (size_t)(p - nb);
                        unsigned long at = a + off + i;
                        int in_sidebar = tabs[0].record && at + 0x40 >= tabs[0].record && at <= tabs[0].record + (unsigned long)index_count * SIDEBAR_STRIDE;
                        if (!in_sidebar) {
                            for (int back = 0; back <= 0x80; back += 8) {
                                unsigned long obj = at - (unsigned)back;
                                for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                                    unsigned long v = read_u64(pid, obj + o2);
                                    for (int s = 0; s < seen_count; s++) {
                                        if (v == seen_containers[s] || v == seen_view_at[s]) {
                                            fprintf(stderr, "label %s s%d back %d +%x\n", tabs[t].name, s, back, o2);
                                            name_hits++;
                                        }
                                    }
                                }
                            }
                        }
                        p += 2;
                        left = want - (size_t)(p - nb);
                    }
                }
            }
        }
        if (nf) fclose(nf);
        free(nb);
        fprintf(stderr, "labels %d\n", name_hits);
    }
    if (index_count >= 8) {
        for (int t = 0; t < index_count; t++) {
            unsigned long inv = tabs[t].inv;
            {
                unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                unsigned long vt = heap_ptr(widget) ? read_u64(pid, widget) : 0;
                fprintf(stderr, "col %s %08x nameptr %d widget %d ui %d", tabs[t].name, read_u32(pid, tabs[t].record + SIDEBAR_COLOR_OFF), heap_ptr(read_u64(pid, tabs[t].record)), heap_ptr(widget), vt >= image && vt < image + IMAGE_SIZE);
            if (heap_ptr(tabs[t].inv)) {
                for (unsigned off = 0; off <= 0x300; off += 8) {
                    unsigned long child = read_u64(pid, tabs[t].inv + off);
                    if (!heap_ptr(child) || in_image(image, child)) continue;
                    uint32_t gw = read_u32(pid, child + GRID_W_OFF);
                    uint32_t gh = read_u32(pid, child + GRID_H_OFF);
                    unsigned long map = read_u64(pid, child + MAP_OFF);
                    if (gw >= 1 && gw <= 24 && gh >= 1 && gh <= 24 && heap_ptr(map)) {
                        int probe_n = 0;
                        walk_inventory(pid, image, child, 0, items, &probe_n, MAX_ITEMS);
                        fprintf(stderr, " invgrid %s +%x %ux%u items %d", tabs[t].name, off, gw, gh, probe_n);
                    }
                    for (unsigned o2 = 0; o2 <= 0x200; o2 += 8) {
                        unsigned long grand = read_u64(pid, child + o2);
                        if (!heap_ptr(grand) || in_image(image, grand)) continue;
                        uint32_t gw2 = read_u32(pid, grand + GRID_W_OFF);
                        uint32_t gh2 = read_u32(pid, grand + GRID_H_OFF);
                        unsigned long map2 = read_u64(pid, grand + MAP_OFF);
                        if (gw2 >= 1 && gw2 <= 24 && gh2 >= 1 && gh2 <= 24 && heap_ptr(map2)) {
                            int probe_n = 0;
                            walk_inventory(pid, image, grand, 0, items, &probe_n, MAX_ITEMS);
                            if (probe_n > 0) fprintf(stderr, " invgrid2 %s +%x +%x %ux%u items %d", tabs[t].name, off, o2, gw2, gh2, probe_n);
                        }
                    }
                }
            }
                for (unsigned off = 0; off < 0xB0; off += 8) {
                    unsigned long p = read_u64(pid, tabs[t].record + off);
                    if (!heap_ptr(p) || in_image(image, p)) continue;
                    unsigned long pvt = read_u64(pid, p);
                    if (pvt >= image && pvt < image + IMAGE_SIZE) fprintf(stderr, " ui+%x", off);
                }
                fprintf(stderr, "\n");
            }
            {
                unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                if (heap_ptr(button)) {
                    for (unsigned off = 0; off <= 0x400; off += 8) {
                        unsigned long v = read_u64(pid, button + off);
                        for (int s = 0; s < seen_count; s++) {
                            if (v == seen_containers[s] || v == seen_view_at[s]) fprintf(stderr, "btn %s +%x s%d\n", tabs[t].name, off, s);
                        }
                        if (!heap_ptr(v) || in_image(image, v)) continue;
                        for (unsigned o2 = 0; o2 <= 0x200; o2 += 8) {
                            unsigned long w = read_u64(pid, v + o2);
                            for (int s = 0; s < seen_count; s++) {
                                if (w == seen_containers[s] || w == seen_view_at[s]) fprintf(stderr, "btn2 %s +%x +%x s%d\n", tabs[t].name, off, o2, s);
                            }
                        }
                    }
                }
            }
            if (heap_ptr(tabs[t].inv)) {
                for (unsigned off = 0; off <= 0x200; off += 8) {
                    unsigned long child = read_u64(pid, tabs[t].inv + off);
                    if (!heap_ptr(child) || in_image(image, child)) continue;
                    for (unsigned o2 = 0; o2 <= 0x800; o2 += 8) {
                        unsigned long v = read_u64(pid, child + o2);
                        for (int s = 0; s < seen_count; s++) {
                            if (v == seen_containers[s] || v == seen_view_at[s]) fprintf(stderr, "invchild %s +%x +%x s%d\n", tabs[t].name, off, o2, s);
                        }
                    }
                }
                for (unsigned off = 0; off <= 0x2000; off += 8) {
                    unsigned long v = read_u64(pid, tabs[t].inv + off);
                    for (int s = 0; s < seen_count; s++) {
                        if (v == seen_containers[s] || v == seen_view_at[s]) fprintf(stderr, "far %s +%x s%d\n", tabs[t].name, off, s);
                    }
                }
            }
            fprintf(stderr, "inv %s %d", tabs[t].name, heap_ptr(inv) ? 1 : 0);
            {
                unsigned long widget = heap_ptr(tabs[t].record) ? read_u64(pid, tabs[t].record + 0x20) : 0;
                fprintf(stderr, " w");
                if (heap_ptr(widget)) {
                    for (unsigned off = 0; off <= 0x120; off += 4) {
                        uint32_t v = read_u32(pid, widget + off);
                        if (v == (uint32_t)t) fprintf(stderr, " %x", off);
                    }
                }
                fprintf(stderr, " r");
                for (unsigned off = 0; off <= 0xA8; off += 4) {
                    if (read_u32(pid, tabs[t].record + off) == (uint32_t)t) fprintf(stderr, " %x", off);
                }
            }
            if (heap_ptr(inv)) {
                for (unsigned off = 0; off <= 0x80; off += 4) {
                    uint32_t v = read_u32(pid, inv + off);
                    if (v > 0 && v < 100000) fprintf(stderr, " %x:%u", off, v);
                }
            }
            if (!heap_ptr(inv)) {
                fprintf(stderr, "\n");
                continue;
            }
            for (unsigned off = 0; off <= 0x200; off += 8) {
                unsigned long v = read_u64(pid, inv + off);
                for (int s = 0; s < seen_count; s++) {
                    if (v == seen_containers[s] || v == seen_view_at[s]) fprintf(stderr, " hit +%x s%d", off, s);
                }
                if (!heap_ptr(v) || in_image(image, v)) continue;
                uint32_t gw = read_u32(pid, v + GRID_W_OFF);
                uint32_t gh = read_u32(pid, v + GRID_H_OFF);
                if (gw >= 1 && gw <= 24 && gh >= 1 && gh <= 24) fprintf(stderr, " grid +%x %ux%u", off, gw, gh);
                for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                    unsigned long w = read_u64(pid, v + o2);
                    for (int s = 0; s < seen_count; s++) {
                        if (w == seen_containers[s] || w == seen_view_at[s]) fprintf(stderr, " hop +%x +%x s%d", off, o2, s);
                    }
                    if (!heap_ptr(w) || in_image(image, w)) continue;
                    uint32_t gw2 = read_u32(pid, w + GRID_W_OFF);
                    uint32_t gh2 = read_u32(pid, w + GRID_H_OFF);
                    if (gw2 >= 1 && gw2 <= 24 && gh2 >= 1 && gh2 <= 24) fprintf(stderr, " g2 +%x +%x %ux%u", off, o2, gw2, gh2);
                }
            }
            fprintf(stderr, "\n");
            unsigned long roots[3] = {tabs[t].record, tabs[t].inv, heap_ptr(tabs[t].record) ? read_u64(pid, tabs[t].record + 0x20) : 0};
            for (int r = 0; r < 3; r++) {
                if (!heap_ptr(roots[r])) continue;
                for (unsigned off = 0; off <= 0x800; off += 8) {
                    unsigned long v = read_u64(pid, roots[r] + off);
                    for (int s = 0; s < seen_count; s++) {
                        if (v == seen_containers[s] || v == seen_view_at[s]) fprintf(stderr, "own %s r%d +%x s%d\n", tabs[t].name, r, off, s);
                    }
                    if (!heap_ptr(v) || in_image(image, v)) continue;
                    unsigned long begin = v;
                    unsigned long end = read_u64(pid, roots[r] + off + 8);
                    if (heap_ptr(end) && end > begin && end - begin < 0x2000) {
                        for (unsigned long at = begin; at + 8 <= end; at += 8) {
                            unsigned long w = read_u64(pid, at);
                            for (int s = 0; s < seen_count; s++) {
                                if (w == seen_containers[s] || w == seen_view_at[s]) fprintf(stderr, "vec %s r%d +%x s%d\n", tabs[t].name, r, off, s);
                            }
                        }
                    }
                    for (unsigned o2 = 0; o2 <= 0x400; o2 += 8) {
                        unsigned long w = read_u64(pid, v + o2);
                        for (int s = 0; s < seen_count; s++) {
                            if (w == seen_containers[s] || w == seen_view_at[s]) fprintf(stderr, "own2 %s r%d +%x +%x s%d\n", tabs[t].name, r, off, o2, s);
                        }
                    }
                }
            }
        }
        unsigned long wrap_addr[8];
        int wrap_page[8];
        int nwrap = 0;
        for (int s = 0; s < seen_count; s++) {
            fprintf(stderr, "box %d", s);
            for (unsigned off = 0; off <= 0x200; off += 8) {
                unsigned long v = read_u64(pid, seen_containers[s] + off);
                for (int t = 0; t < index_count; t++) {
                    if (heap_ptr(tabs[t].inv) && v == tabs[t].inv) fprintf(stderr, " inv %s +%x", tabs[t].name, off);
                    if (tabs[t].record && v == tabs[t].record) fprintf(stderr, " rec %s +%x", tabs[t].name, off);
                }
            }
            for (unsigned off = 0; off <= 0x300; off += 8) {
                unsigned long v = read_u64(pid, seen_view_at[s] + off);
                for (int t = 0; t < index_count; t++) {
                    if (heap_ptr(tabs[t].inv) && v == tabs[t].inv) fprintf(stderr, " vinv %s +%x", tabs[t].name, off);
                    if (tabs[t].record && v == tabs[t].record) fprintf(stderr, " vrec %s +%x", tabs[t].name, off);
                }
            }
            unsigned long roots[2] = {seen_containers[s], seen_view_at[s]};
            for (int r = 0; r < 2; r++) {
                for (unsigned off = 0; off <= 0x300; off += 8) {
                    unsigned long v = read_u64(pid, roots[r] + off);
                    if (!heap_ptr(v) || in_image(image, v)) continue;
                    for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                        unsigned long w = read_u64(pid, v + o2);
                        for (int t = 0; t < index_count; t++) {
                            if (heap_ptr(tabs[t].inv) && w == tabs[t].inv) fprintf(stderr, " hopinv %s r%d +%x +%x", tabs[t].name, r, off, o2);
                            if (tabs[t].record && w == tabs[t].record) fprintf(stderr, " hoprec %s r%d +%x +%x", tabs[t].name, r, off, o2);
                        }
                        if (!heap_ptr(w) || in_image(image, w)) continue;
                        for (unsigned o3 = 0; o3 <= 0x80; o3 += 8) {
                            unsigned long z = read_u64(pid, w + o3);
                            for (int t = 0; t < index_count; t++) {
                                if (heap_ptr(tabs[t].inv) && z == tabs[t].inv) fprintf(stderr, " hop3inv %s r%d +%x +%x +%x", tabs[t].name, r, off, o2, o3);
                            }
                        }
                    }
                }
            }
            fprintf(stderr, "\n");
            unsigned long view = seen_view_at[s];
            fprintf(stderr, "vis %d", s);
            for (unsigned off = 0; off <= 0x80; off += 4) {
                uint32_t v = read_u32(pid, view + off);
                if (v <= 2) fprintf(stderr, " %x:%u", off, v);
            }
            fprintf(stderr, "\n");
            fprintf(stderr, "near %d", s);
            for (unsigned back = 0; back <= 0x2000; back += 8) {
                unsigned long p = read_u64(pid, view - back);
                for (int t = 0; t < index_count; t++) {
                    if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s -%x", tabs[t].name, back);
                    if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s -%x", tabs[t].name, back);
                }
                unsigned long q = read_u64(pid, seen_containers[s] - back);
                for (int t = 0; t < index_count; t++) {
                    if (tabs[t].record && q == tabs[t].record) fprintf(stderr, " brec %s -%x", tabs[t].name, back);
                    if (tabs[t].inv && q == tabs[t].inv) fprintf(stderr, " binv %s -%x", tabs[t].name, back);
                }
            }
            fprintf(stderr, "\n");
            fprintf(stderr, "climb %d", s);
            for (unsigned off = 0; off <= 0x300; off += 8) {
                unsigned long node = read_u64(pid, view + off);
                for (int depth = 0; depth < 8 && heap_ptr(node) && !in_image(image, node); depth++) {
                    for (int t = 0; t < index_count; t++) {
                        if (node == tabs[t].record || (tabs[t].inv && node == tabs[t].inv)) fprintf(stderr, " %s from +%x d%d", tabs[t].name, off, depth);
                    }
                    unsigned long next = read_u64(pid, node + 0xB8);
                    if (!heap_ptr(next) || next == node) {
                        next = read_u64(pid, node + 0xC0);
                    }
                    if (!heap_ptr(next) || next == node || in_image(image, next)) break;
                    node = next;
                }
            }
            fprintf(stderr, "\n");
            fprintf(stderr, "kids %d", s);
            for (unsigned off = 0; off <= 0x300; off += 8) {
                unsigned long child = read_u64(pid, view + off);
                if (!heap_ptr(child) || in_image(image, child)) continue;
                unsigned long vt = read_u64(pid, child);
                if (vt < image || vt >= image + IMAGE_SIZE) continue;
                for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                    unsigned long p = read_u64(pid, child + o2);
                    if (p == view) fprintf(stderr, " back +%x+%x", off, o2);
                    for (int t = 0; t < index_count; t++) {
                        if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                        if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                    }
                }
            }
            fprintf(stderr, "\n");
            fprintf(stderr, "tree %d", s);
            {
                unsigned long queue[128];
                int depthq[128];
                unsigned long seenq[128];
                int qh = 0, qt = 0, ns = 0;
                queue[qt] = view;
                depthq[qt++] = 0;
                while (qh < qt && ns < 96) {
                    unsigned long cur = queue[qh];
                    int d = depthq[qh++];
                    int already = 0;
                    for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                    if (already) continue;
                    seenq[ns++] = cur;
                    for (unsigned off = 0; off <= 0x180; off += 8) {
                        char nm[96];
                        if (read_wstring(pid, cur + off, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) {
                                if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " %s@%d+%x", tabs[t].name, d, off);
                            }
                        }
                        unsigned long next = read_u64(pid, cur + off);
                        if (heap_ptr(next) && !in_image(image, next) && read_wstring(pid, next, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) {
                                if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " p%s@%d+%x", tabs[t].name, d, off);
                            }
                        }
                        if (d >= 3 || !heap_ptr(next) || in_image(image, next) || qt >= 128) continue;
                        unsigned long nvt = read_u64(pid, next);
                        if (nvt < image || nvt >= image + IMAGE_SIZE) continue;
                        queue[qt] = next;
                        depthq[qt++] = d + 1;
                    }
                }
            }
            fprintf(stderr, "\n");
            fprintf(stderr, "plain %d", s);
            for (unsigned off = 0; off <= 0x300; off += 8) {
                unsigned long v = read_u64(pid, view + off);
                if (!heap_ptr(v) || in_image(image, v)) continue;
                unsigned long vt = read_u64(pid, v);
                if (vt >= image && vt < image + IMAGE_SIZE) continue;
                fprintf(stderr, " +%x", off);
                for (unsigned o2 = 0; o2 <= 0x80; o2 += 8) {
                    unsigned long p = read_u64(pid, v + o2);
                    for (int t = 0; t < index_count; t++) {
                        if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                        if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                    }
                    char nm[96];
                    if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                    }
                }
            }
            fprintf(stderr, "\n");
            fprintf(stderr, "vfields %d", s);
            for (unsigned off = 0; off <= 0x300; off += 8) {
                unsigned long v = read_u64(pid, view + off);
                if (!heap_ptr(v) || in_image(image, v)) continue;
                unsigned long vt = read_u64(pid, v);
                if (vt < image || vt >= image + IMAGE_SIZE) continue;
                fprintf(stderr, " +%x", off);
            }
            fprintf(stderr, "\n");
            unsigned long parentish = read_u64(pid, view + 0xB8);
            fprintf(stderr, "b8 %d heap %d image %d raw %lx b0 %lx c0 %lx c8 %lx\n", s, heap_ptr(parentish), in_image(image, parentish), parentish, read_u64(pid, view + 0xB0), read_u64(pid, view + 0xC0), read_u64(pid, view + 0xC8));
            if (s == 0) {
                FILE *sf = fopen(path, "r");
                unsigned char *sb = malloc(1 << 20);
                char sl[1024];
                int hits = 0;
                while (sf && sb && hits < 12 && fgets(sl, sizeof(sl), sf)) {
                    if (strstr(sl, "/")) continue;
                    unsigned long a = 0, baddr = 0;
                    char perms[8];
                    if (sscanf(sl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                    if (perms[0] != 'r' || perms[1] != 'w' || baddr <= a) continue;
                    unsigned long size = baddr - a;
                    if (size > 0x40000000UL) continue;
                    for (unsigned long off = 0; off < size && hits < 12; off += (1 << 20) - 8) {
                        size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                        if (want < 8 || !read_mem(pid, a + off, sb, want)) continue;
                        for (size_t i = 0; i + 8 <= want && hits < 12; i += 8) {
                            unsigned long value = 0;
                            memcpy(&value, sb + i, 8);
                            if (value != view) continue;
                            unsigned long at = a + off + i;
                            if (at >= view && at < view + 0x320) continue;
                            fprintf(stderr, "viewhold %lx\n", at);
                            hits++;
                        }
                        for (size_t i = 0; i + 8 <= want && hits < 12; i += 4) {
                            if ((i & 7) == 0) continue;
                            unsigned long value = 0;
                            memcpy(&value, sb + i, 8);
                            if (value != view) continue;
                            unsigned long at = a + off + i;
                            if (at >= view && at < view + 0x320) continue;
                            fprintf(stderr, "viewhold4 %lx\n", at);
                            hits++;
                        }
                    }
                }
                if (sf) fclose(sf);
                free(sb);
                fprintf(stderr, "viewholds %d extra %d\n", hits, extra_n);
                {
                    FILE *pf = fopen(path, "r");
                    unsigned char *pb = malloc(1 << 20);
                    char pl[1024];
                    int ph = 0;
                    while (pf && pb && ph < 8 && fgets(pl, sizeof(pl), pf)) {
                        if (!strstr(pl, "/")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(pl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (perms[0] != 'r' || perms[1] != 'w' || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && ph < 8; off += (1 << 20) - 8) {
                            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (want < 8 || !read_mem(pid, a + off, pb, want)) continue;
                            for (size_t i = 0; i + 8 <= want && ph < 8; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, pb + i, 8);
                                if (value != view) continue;
                                fprintf(stderr, "filehold\n");
                                ph++;
                            }
                        }
                    }
                    if (pf) fclose(pf);
                    free(pb);
                    fprintf(stderr, "fileholds %d\n", ph);
                }
                for (int e = 0; e < extra_n; e++) {
                    FILE *ef = fopen(path, "r");
                    unsigned char *eb = malloc(1 << 20);
                    char el[1024];
                    int eh = 0;
                    while (ef && eb && eh < 4 && fgets(el, sizeof(el), ef)) {
                        if (strstr(el, "/")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(el, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (perms[0] != 'r' || perms[1] != 'w' || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && eh < 4; off += (1 << 20) - 8) {
                            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (want < 8 || !read_mem(pid, a + off, eb, want)) continue;
                            for (size_t i = 0; i + 8 <= want && eh < 4; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, eb + i, 8);
                                if (value != extra_views[e]) continue;
                                unsigned long at = a + off + i;
                                if (at >= extra_views[e] && at < extra_views[e] + 0x320) continue;
                                fprintf(stderr, "extrahold %d\n", e);
                                eh++;
                            }
                        }
                    }
                    if (ef) fclose(ef);
                    free(eb);
                    fprintf(stderr, "extraholds %d %d\n", e, eh);
                }
            }
            for (int which = 0; which < 2; which++) {
                unsigned long base = which ? seen_containers[s] : view;
                fprintf(stderr, "before %d %s", s, which ? "box" : "view");
                for (unsigned back = 8; back <= 0x400; back += 8) {
                    unsigned long vt = read_u64(pid, base - back);
                    if (vt < image || vt >= image + IMAGE_SIZE) continue;
                    fprintf(stderr, " -%x", back);
                    unsigned long obj = base - back;
                    for (unsigned off = 0; off <= 0x200; off += 8) {
                        char nm[96];
                        if (read_wstring(pid, obj + off, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                        }
                        unsigned long p = read_u64(pid, obj + off);
                        for (int t = 0; t < index_count; t++) {
                            if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                            if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                        }
                    }
                    break;
                }
                fprintf(stderr, "\n");
            }
            if (read_u32(pid, seen_containers[s] + GRID_H_OFF) >= 11 && read_u32(pid, seen_containers[s] + GRID_H_OFF) <= 12) {
                unsigned long sentinel = read_u64(pid, seen_containers[s] + MAP_OFF);
                unsigned long root = heap_ptr(sentinel) ? read_u64(pid, sentinel + 8) : 0;
                unsigned long node = root;
                unsigned long item = 0;
                for (int g = 0; g < 64 && heap_ptr(node) && node != sentinel; g++) {
                    unsigned long value = read_u64(pid, node + 0x28);
                    if (heap_ptr(value)) {
                        item = read_u64(pid, value);
                        if (heap_ptr(item)) break;
                    }
                    node = read_u64(pid, node);
                    if (node == root) break;
                }
                fprintf(stderr, "shared %d", s);
                {
                    unsigned long items_on[64];
                    int ni = 0;
                    unsigned long sent = read_u64(pid, seen_containers[s] + MAP_OFF);
                    unsigned long nd = heap_ptr(sent) ? read_u64(pid, sent + 8) : 0;
                    unsigned long stack[128];
                    int sp = 0;
                    if (heap_ptr(nd)) stack[sp++] = nd;
                    unsigned long seen_nodes[128];
                    int sn = 0;
                    while (sp > 0 && ni < 64 && sn < 128) {
                        unsigned long cur = stack[--sp];
                        if (!heap_ptr(cur) || cur == sent) continue;
                        int dup = 0;
                        for (int z = 0; z < sn; z++) if (seen_nodes[z] == cur) dup = 1;
                        if (dup) continue;
                        seen_nodes[sn++] = cur;
                        if (read_u8(pid, cur + 0x19) != 0) continue;
                        unsigned long value = read_u64(pid, cur + 0x28);
                        if (heap_ptr(value)) {
                            unsigned long ip = read_u64(pid, value);
                            if (heap_ptr(ip)) items_on[ni++] = ip;
                        }
                        unsigned long left = read_u64(pid, cur);
                        unsigned long right = read_u64(pid, cur + 0x10);
                        if (heap_ptr(left) && sp < 126) stack[sp++] = left;
                        if (heap_ptr(right) && sp < 126) stack[sp++] = right;
                    }
                    fprintf(stderr, " n%d", ni);
                    if (ni >= 2) {
                        for (unsigned off = 0; off <= 0x100; off += 4) {
                            uint32_t firstv = read_u32(pid, items_on[0] + off);
                            int same = 1;
                            for (int z = 1; z < ni; z++) if (read_u32(pid, items_on[z] + off) != firstv) same = 0;
                            if (same && firstv < 64) fprintf(stderr, " %x:%u", off, firstv);
                        }
                    }
                    fprintf(stderr, "\n");
                }
                fprintf(stderr, "itemp %d", s);
                if (heap_ptr(item)) {
                    for (unsigned off = 0; off <= 0x120; off += 8) {
                        unsigned long p = read_u64(pid, item + off);
                        if (p == seen_containers[s]) fprintf(stderr, " box+%x", off);
                        if (!heap_ptr(p) || in_image(image, p)) continue;
                        for (unsigned o2 = 0; o2 <= 0x80; o2 += 8) {
                            unsigned long q = read_u64(pid, p + o2);
                            if (q == seen_containers[s]) fprintf(stderr, " box2+%x+%x", off, o2);
                            for (int t = 0; t < index_count; t++) {
                                if (tabs[t].inv && q == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                if (tabs[t].record && q == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                            }
                        }
                    }
                }
                fprintf(stderr, "\n");
                fprintf(stderr, "itemf %d", s);
                if (heap_ptr(item)) {
                    for (unsigned off = 0; off <= 0xC0; off += 4) {
                        uint32_t v = read_u32(pid, item + off);
                        if (v < 64) fprintf(stderr, " %x:%u", off, v);
                    }
                }
                fprintf(stderr, "\n");
                fprintf(stderr, "ids %d", s);
                for (unsigned off = 0; off <= 0x1F0; off += 4) {
                    uint32_t v = read_u32(pid, seen_containers[s] + off);
                    if (v >= 100 && v < 400) fprintf(stderr, " %x:%u", off, v);
                }
                fprintf(stderr, "\n");
                fprintf(stderr, "small %d", s);
                for (unsigned off = 0; off <= 0x1F0; off += 4) {
                    uint32_t v = read_u32(pid, seen_containers[s] + off);
                    if (v < 14) fprintf(stderr, " %x:%u", off, v);
                }
                fprintf(stderr, "\n");
                fprintf(stderr, "boxf %d", s);
                for (unsigned off = 0; off <= 0x1F0; off += 4) {
                    uint32_t v = read_u32(pid, seen_containers[s] + off);
                    if (v < 32) fprintf(stderr, " %x:%u", off, v);
                }
                fprintf(stderr, "\n");
            }
            if (read_u32(pid, seen_containers[s] + GRID_H_OFF) >= 11 && read_u32(pid, seen_containers[s] + GRID_H_OFF) <= 12 && s < 4) {
                FILE *vf = fopen(path, "r");
                unsigned char *vb = malloc(1 << 20);
                char vl[1024];
                int vh = 0;
                while (vf && vb && vh < 8 && fgets(vl, sizeof(vl), vf)) {
                    if (strstr(vl, "/") || strstr(vl, "[")) continue;
                    unsigned long a = 0, baddr = 0;
                    char perms[8];
                    if (sscanf(vl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                    if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                    unsigned long size = baddr - a;
                    if (size < 0x10000 || size > 0x40000000UL) continue;
                    for (unsigned long off = 0; off < size && vh < 8; off += (1 << 20) - 8) {
                        size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                        if (!read_mem(pid, a + off, vb, want)) continue;
                        for (size_t i = 0; i + 8 <= want && vh < 8; i += 8) {
                            unsigned long value = 0;
                            memcpy(&value, vb + i, 8);
                            if (value != seen_containers[s]) continue;
                            unsigned long at = a + off + i;
                            if (at >= view && at < view + 0x320) continue;
                            if (at >= seen_containers[s] && at < seen_containers[s] + 0x200) continue;
                            unsigned long maybe_view = at >= 0x168 ? at - 0x168 : 0;
                            int is_view = maybe_view && read_u64(pid, maybe_view) == image + ITEM_VIEW_RVA;
                            fprintf(stderr, "hold %s viewish %d", value == view ? "view" : "box", is_view);
                            {
                                unsigned char around[0x200];
                                unsigned long base = at > 0x100 ? at - 0x100 : at;
                                if (read_mem(pid, base, around, sizeof(around))) {
                                    for (int t = 0; t < index_count; t++) {
                                        size_t len = strlen(tabs[t].name);
                                        if (len < 3) continue;
                                        if (memmem(around, sizeof(around), tabs[t].name, len)) fprintf(stderr, " ascii %s", tabs[t].name);
                                    }
                                }
                            }
                            if (at >= 0x28) {
                                unsigned long node = at - 0x28;
                                uint32_t key = read_u32(pid, node + 0x20);
                                fprintf(stderr, " key %u flag %u", key, read_u8(pid, node + 0x19));
                                if (key > 0 && key < 10000 && nwrap < 8) {
                                    wrap_addr[nwrap] = at - 0x58;
                                    wrap_page[nwrap] = s;
                                    nwrap++;
                                    fprintf(stderr, "wrapsmall %d", s);
                                    for (unsigned off = 0; off <= 0xB0; off += 4) {
                                        uint32_t v = read_u32(pid, at - 0x58 + off);
                                        if (v < 14) fprintf(stderr, " %x:%u", off, v);
                                    }
                                    fprintf(stderr, "\n");
                                    fprintf(stderr, "wrapnear %d", s);
                                    for (unsigned back = 0; back <= 0x2000; back += 8) {
                                        unsigned long p = read_u64(pid, at - 0x58 - back);
                                        for (int t = 0; t < index_count; t++) {
                                            if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s -%x", tabs[t].name, back);
                                            if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s -%x", tabs[t].name, back);
                                        }
                                    }
                                    fprintf(stderr, "\n");
                                }
                                if (key > 0 && key < 10000) {
                                    unsigned long wrap = at - 0x58;
                                    for (unsigned off = 0; off <= 0xC0; off += 8) {
                                        char nm[96];
                                        if (read_wstring(pid, wrap + off, nm, sizeof(nm))) {
                                            for (int t = 0; t < index_count; t++) {
                                                if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " wrapname %s +%x", tabs[t].name, off);
                                            }
                                        }
                                        unsigned long p = read_u64(pid, wrap + off);
                                        if (heap_ptr(p) && !in_image(image, p) && read_wstring(pid, p, nm, sizeof(nm))) {
                                            for (int t = 0; t < index_count; t++) {
                                                if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " wrapstr %s +%x", tabs[t].name, off);
                                            }
                                        }
                                    }
                                    for (unsigned off = 0; off <= 0xC0; off += 8) {
                                        unsigned long p = read_u64(pid, wrap + off);
                                        for (int t = 0; t < index_count; t++) {
                                            if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " wrapinv %s +%x", tabs[t].name, off);
                                            if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " wraprec %s +%x", tabs[t].name, off);
                                        }
                                    }
                                    for (int t = 0; t < index_count; t++) {
                                        unsigned long roots[3] = {tabs[t].record, tabs[t].inv, tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0};
                                        for (int r = 0; r < 3; r++) {
                                            if (!heap_ptr(roots[r])) continue;
                                            for (unsigned off = 0; off <= 0x400; off += 4) {
                                                if (read_u32(pid, roots[r] + off) == key) fprintf(stderr, " on %s r%d +%x", tabs[t].name, r, off);
                                            }
                                            for (unsigned off = 0; off <= 0x200; off += 8) {
                                                unsigned long child = read_u64(pid, roots[r] + off);
                                                if (!heap_ptr(child) || in_image(image, child)) continue;
                                                for (unsigned o2 = 0; o2 <= 0x200; o2 += 4) {
                                                    if (read_u32(pid, child + o2) == key) fprintf(stderr, " on2 %s r%d +%x +%x", tabs[t].name, r, off, o2);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            if (!is_view) {
                                for (unsigned back = 0; back <= 0x180; back += 8) {
                                    unsigned long vt = read_u64(pid, at - back);
                                    if (vt < image || vt >= image + IMAGE_SIZE) continue;
                                    fprintf(stderr, " obj-%x", back);
                                    fprintf(stderr, " ints");
                                    for (unsigned off = 0; off <= 0x80; off += 4) {
                                        uint32_t v = read_u32(pid, at - back + off);
                                        if (v < 14) fprintf(stderr, " %x:%u", off, v);
                                    }
                                    unsigned long obj = at - back;
                                    for (unsigned off = 0; off <= 0x200; off += 8) {
                                        unsigned long p = read_u64(pid, obj + off);
                                        for (int t = 0; t < index_count; t++) {
                                            if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                            if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                        }
                                        if (!heap_ptr(p) || in_image(image, p)) continue;
                                        char nm[96];
                                        if (!read_wstring(pid, p, nm, sizeof(nm)) && !read_wstring(pid, obj + off, nm, sizeof(nm))) continue;
                                        for (int t = 0; t < index_count; t++) {
                                            if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                                        }
                                    }
                                    char self[96];
                                    if (read_wstring(pid, obj, self, sizeof(self))) fprintf(stderr, " self");
                                    unsigned long queue[96];
                                    int depth[96];
                                    unsigned long seenq[96];
                                    int qh = 0, qt = 0, ns = 0;
                                    queue[qt] = obj;
                                    depth[qt++] = 0;
                                    while (qh < qt && ns < 80) {
                                        unsigned long cur = queue[qh];
                                        int d = depth[qh++];
                                        int already = 0;
                                        for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                                        if (already) continue;
                                        seenq[ns++] = cur;
                                        for (int t = 0; t < index_count; t++) {
                                            unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                                            if (cur == tabs[t].inv || cur == tabs[t].record || (widget && cur == widget)) fprintf(stderr, " reach %s", tabs[t].name);
                                        }
                                        char nm[96];
                                        if (read_wstring(pid, cur, nm, sizeof(nm))) {
                                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " named %s", tabs[t].name);
                                        }
                                        if (d >= 4) continue;
                                        for (unsigned off = 0; off <= 0x100; off += 8) {
                                            unsigned long next = read_u64(pid, cur + off);
                                            if (!heap_ptr(next) || in_image(image, next) || qt >= 96) continue;
                                            unsigned long nvt = read_u64(pid, next);
                                            if (nvt < image || nvt >= image + IMAGE_SIZE) continue;
                                            queue[qt] = next;
                                            depth[qt++] = d + 1;
                                        }
                                    }
                                    break;
                                }
                            }
                            for (int d = -0x200; d <= 0x200; d += 8) {
                                unsigned long p = read_u64(pid, at + d);
                                if (p == view) fprintf(stderr, " v@%d", d);
                                for (int t = 0; t < index_count; t++) {
                                    if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s@%d", tabs[t].name, d);
                                    if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s@%d", tabs[t].name, d);
                                    unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                                    if (widget && p == widget) fprintf(stderr, " wid %s@%d", tabs[t].name, d);
                                }
                                if (!heap_ptr(p) || in_image(image, p)) continue;
                                char nm[96];
                                if (read_wstring(pid, p, nm, sizeof(nm))) {
                                    for (int t = 0; t < index_count; t++) {
                                        if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s@%d", tabs[t].name, d);
                                    }
                                }
                            }
                            fprintf(stderr, "\n");
                            vh++;
                        }
                    }
                }
                if (vf) fclose(vf);
                free(vb);
                fprintf(stderr, "holds %d\n", vh);
            }
            for (unsigned off = 0; off <= 0x300; off += 8) {
                unsigned long child = read_u64(pid, view + off);
                if (!heap_ptr(child) || in_image(image, child)) continue;
                unsigned long vt = read_u64(pid, child);
                if (vt < image || vt >= image + IMAGE_SIZE) continue;
                for (unsigned o2 = 0; o2 <= 0x200; o2 += 8) {
                    if (read_u64(pid, child + o2) == view) fprintf(stderr, "back +%x +%x\n", off, o2);
                }
            }
        }
        for (int w = 0; w < nwrap; w++) {
            for (int t = 0; t < index_count; t++) {
                unsigned long roots[3] = {tabs[t].record, tabs[t].inv, tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0};
                for (int r = 0; r < 3; r++) {
                    if (!heap_ptr(roots[r])) continue;
                    for (unsigned off = 0; off <= 0x400; off += 8) {
                        unsigned long v = read_u64(pid, roots[r] + off);
                        if (v == wrap_addr[w]) fprintf(stderr, "wrapown %s page %d r%d +%x\n", tabs[t].name, wrap_page[w], r, off);
                        if (!heap_ptr(v) || in_image(image, v)) continue;
                        for (unsigned o2 = 0; o2 <= 0x200; o2 += 8) {
                            if (read_u64(pid, v + o2) == wrap_addr[w]) fprintf(stderr, "wrapown2 %s page %d r%d +%x +%x\n", tabs[t].name, wrap_page[w], r, off, o2);
                        }
                    }
                }
            }
        }
            fprintf(stderr, "wraps %d\n", nwrap);
        {
            FILE *af = fopen(path, "r");
            unsigned char *ab = malloc(1 << 20);
            char al[1024];
            int ah = 0;
            while (af && ab && ah < 16 && fgets(al, sizeof(al), af)) {
                if (strstr(al, "/") || strstr(al, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(al, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && ah < 16; off += (1 << 20) - 8) {
                    size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, ab, want)) continue;
                    for (size_t i = 0; i + 8 <= want && ah < 16; i += 8) {
                        unsigned long value = 0;
                        memcpy(&value, ab + i, 8);
                        int which = -1;
                        for (int s = 0; s < seen_count; s++) if (seen_containers[s] == value) which = s;
                        if (which < 0) continue;
                        unsigned long at = a + off + i;
                        int neighbors = 0;
                        for (int d = -13; d <= 13; d++) {
                            if (d == 0) continue;
                            unsigned long p = read_u64(pid, at + d * 8);
                            for (int s = 0; s < seen_count; s++) if (seen_containers[s] == p) neighbors++;
                        }
                        if (neighbors < 1) continue;
                        fprintf(stderr, "array s%d neighbors %d", which, neighbors);
                        for (int d = -13; d <= 13; d++) {
                            unsigned long p = read_u64(pid, at + d * 8);
                            for (int s = 0; s < seen_count; s++) if (seen_containers[s] == p) fprintf(stderr, " [%d]=s%d", d, s);
                        }
                        fprintf(stderr, "\n");
                        ah++;
                    }
                }
            }
            if (af) fclose(af);
            free(ab);
            fprintf(stderr, "arrays %d\n", ah);
            {
                FILE *cf = fopen(path, "r");
                unsigned char *cb = malloc(1 << 20);
                char cl[1024];
                int ch = 0;
                while (cf && cb && ch < 8 && fgets(cl, sizeof(cl), cf)) {
                    if (strstr(cl, "/") || strstr(cl, "[")) continue;
                    unsigned long a = 0, baddr = 0;
                    char perms[8];
                    if (sscanf(cl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                    if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                    unsigned long size = baddr - a;
                    if (size < 0x10000 || size > 0x40000000UL) continue;
                    for (unsigned long off = 0; off < size && ch < 8; off += (1 << 20) - 8) {
                        size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                        if (!read_mem(pid, a + off, cb, want)) continue;
                        for (size_t i = 0; i + 8 <= want && ch < 8; i += 8) {
                            unsigned long value = 0;
                            memcpy(&value, cb + i, 8);
                            int which = -1;
                            for (int s = 0; s < seen_count; s++) {
                                if (seen_containers[s] == value && read_u32(pid, seen_containers[s] + GRID_H_OFF) >= 11) which = s;
                            }
                            if (which < 0) continue;
                            unsigned long at = a + off + i;
                            unsigned long next = read_u64(pid, at + 8);
                            if (!heap_ptr(next)) continue;
                            uint32_t entry_id = read_u32(pid, at + 0x10);
                            if (entry_id > 10000) continue;
                            unsigned long neighbor = read_u64(pid, at + 0x18);
                            if (neighbor != 0 && !heap_ptr(neighbor)) continue;
                            fprintf(stderr, "entry s%d kind %u id %u", which, read_u32(pid, seen_containers[which] + 0x1e8), read_u32(pid, at + 0x10));
                            unsigned long start = at;
                            for (int step = 0; step < 20; step++) {
                                unsigned long prev = read_u64(pid, start - 0x18);
                                int prev_page = 0;
                                for (int s = 0; s < seen_count; s++) if (seen_containers[s] == prev) prev_page = 1;
                                if (!prev_page && prev != 0 && !heap_ptr(prev)) break;
                                if (!prev_page && prev == 0) break;
                                start -= 0x18;
                            }
                            int index = (int)((at - start) / 0x18);
                            fprintf(stderr, " idx %d", index);
                            for (unsigned o2 = 0; o2 <= 0x80; o2 += 8) {
                                unsigned long v = read_u64(pid, next + o2);
                                for (int t = 0; t < index_count; t++) {
                                    if (tabs[t].inv && v == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                    if (tabs[t].record && v == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                }
                                char nm[96];
                                if (read_wstring(pid, next + o2, nm, sizeof(nm))) {
                                    for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                                }
                            }
                            fprintf(stderr, "\n");
                            fprintf(stderr, "around s%d", which);
                            for (int d = -2; d <= 6; d++) {
                                unsigned long p = read_u64(pid, at + d * 0x18);
                                uint32_t id = read_u32(pid, at + d * 0x18 + 0x10);
                                int page = -1;
                                for (int s = 0; s < seen_count; s++) if (seen_containers[s] == p) page = s;
                                fprintf(stderr, " %d:%s/%u", d, page >= 0 ? "page" : (p == 0 ? "0" : (heap_ptr(p) ? "p" : "x")), id);
                            }
                            fprintf(stderr, "\n");
                            if (heap_ptr(next)) {
                                fprintf(stderr, "nextsmall");
                                for (unsigned off = 0; off <= 0x80; off += 4) {
                                    uint32_t v = read_u32(pid, next + off);
                                    if (v < 14) fprintf(stderr, " %x:%u", off, v);
                                }
                                fprintf(stderr, "\n");
                            }
                            ch++;
                        }
                    }
                }
                if (cf) fclose(cf);
                free(cb);
                fprintf(stderr, "entriesfound %d\n", ch);
                {
                    FILE *df = fopen(path, "r");
                    unsigned char *db = malloc(1 << 20);
                    char dl[1024];
                    int dh = 0;
                    while (df && db && dh < 12 && fgets(dl, sizeof(dl), df)) {
                        if (strstr(dl, "/") || strstr(dl, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(dl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && dh < 12; off += (1 << 20) - 8) {
                            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, db, want)) continue;
                            for (size_t i = 0; i + 8 <= want && dh < 12; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, db + i, 8);
                                int which = -1;
                                for (int s = 0; s < seen_count; s++) {
                                    if (seen_containers[s] == value && read_u32(pid, seen_containers[s] + GRID_H_OFF) >= 11) which = s;
                                }
                                if (which < 0) continue;
                                unsigned long at = a + off + i;
                                unsigned long nextp = read_u64(pid, at + 0x18);
                                unsigned long prevp = read_u64(pid, at - 0x18);
                                int linked = 0;
                                for (int s = 0; s < seen_count; s++) {
                                    if (read_u32(pid, seen_containers[s] + GRID_H_OFF) < 11) continue;
                                    if (nextp == seen_containers[s] || prevp == seen_containers[s]) linked = 1;
                                }
                                if (!linked) continue;
                                fprintf(stderr, "list s%d kind %u id %u", which, read_u32(pid, seen_containers[which] + 0x1e8), read_u32(pid, at + 0x10));
                                unsigned long second = read_u64(pid, at + 8);
                                if (heap_ptr(second)) {
                                    for (unsigned o2 = 0; o2 <= 0x100; o2 += 8) {
                                        unsigned long v = read_u64(pid, second + o2);
                                        for (int t = 0; t < index_count; t++) {
                                            if (tabs[t].inv && v == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                            if (tabs[t].record && v == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                        }
                                        char nm[96];
                                        if (read_wstring(pid, second + o2, nm, sizeof(nm))) {
                                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                                        }
                                    }
                                }
                                fprintf(stderr, "\n");
                                dh++;
                            }
                        }
                    }
                    if (df) fclose(df);
                    free(db);
                    fprintf(stderr, "lists %d\n", dh);
                    {
                        FILE *ef = fopen(path, "r");
                        unsigned char *eb = malloc(1 << 20);
                        char el[1024];
                        int eh = 0;
                        while (ef && eb && eh < 16 && fgets(el, sizeof(el), ef)) {
                            if (strstr(el, "/") || strstr(el, "[")) continue;
                            unsigned long a = 0, baddr = 0;
                            char perms[8];
                            if (sscanf(el, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                            unsigned long size = baddr - a;
                            if (size < 0x10000 || size > 0x40000000UL) continue;
                            for (unsigned long off = 0; off < size && eh < 16; off += (1 << 20) - 8) {
                                size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                                if (!read_mem(pid, a + off, eb, want)) continue;
                                for (size_t i = 0; i + 8 <= want && eh < 16; i += 8) {
                                    unsigned long value = 0;
                                    memcpy(&value, eb + i, 8);
                                    int which = -1;
                                    for (int s = 0; s < seen_count; s++) {
                                        if (seen_containers[s] == value && read_u32(pid, seen_containers[s] + GRID_H_OFF) >= 11) which = s;
                                    }
                                    if (which < 0) continue;
                                    unsigned long at = a + off + i;
                                    unsigned long second = read_u64(pid, at + 8);
                                    uint32_t id = read_u32(pid, at + 0x10);
                                    unsigned long nextp = read_u64(pid, at + 0x18);
                                    if (!heap_ptr(second) || id > 1000) continue;
                                    int next_ok = nextp == 0 || heap_ptr(nextp);
                                    if (!next_ok) continue;
                                    fprintf(stderr, "slot s%d kind %u id %u next %s", which, read_u32(pid, seen_containers[which] + 0x1e8), id, nextp == 0 ? "0" : "p");
                                    for (int s = 0; s < seen_count; s++) if (nextp == seen_containers[s]) fprintf(stderr, " nextpage s%d", s);
                                    if (heap_ptr(second)) {
                                        for (unsigned o2 = 0; o2 <= 0xC0; o2 += 8) {
                                            unsigned long v = read_u64(pid, second + o2);
                                            for (int t = 0; t < index_count; t++) {
                                                if (tabs[t].inv && v == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                                if (tabs[t].record && v == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                            }
                                            char nm[96];
                                            if (read_wstring(pid, second + o2, nm, sizeof(nm))) {
                                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                                            }
                                        }
                                    }
                                    fprintf(stderr, "\n");
                                    eh++;
                                }
                            }
                        }
                        if (ef) fclose(ef);
                        free(eb);
                        fprintf(stderr, "slotsfound %d\n", eh);
                    }
                }
            }
            if (ah > 0) {
                /* Re-find the first array hit and print slot kinds. */
                FILE *bf = fopen(path, "r");
                unsigned char *bb = malloc(1 << 20);
                char bl[1024];
                int found_array = 0;
                while (bf && bb && !found_array && fgets(bl, sizeof(bl), bf)) {
                    if (strstr(bl, "/") || strstr(bl, "[")) continue;
                    unsigned long a = 0, baddr = 0;
                    char perms[8];
                    if (sscanf(bl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                    if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                    unsigned long size = baddr - a;
                    if (size < 0x10000 || size > 0x40000000UL) continue;
                    for (unsigned long off = 0; off < size && !found_array; off += (1 << 20) - 8) {
                        size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                        if (!read_mem(pid, a + off, bb, want)) continue;
                        for (size_t i = 0; i + 8 <= want && !found_array; i += 8) {
                            unsigned long value = 0;
                            memcpy(&value, bb + i, 8);
                            int which = -1;
                            for (int s = 0; s < seen_count; s++) if (seen_containers[s] == value) which = s;
                            if (which < 0) continue;
                            if (read_u32(pid, seen_containers[which] + GRID_H_OFF) < 11) continue;
                            unsigned long at = a + off + i;
                            int neighbors = 0;
                            for (int d = -13; d <= 13; d++) {
                                if (d == 0) continue;
                                unsigned long p = read_u64(pid, at + d * 8);
                                for (int s = 0; s < seen_count; s++) {
                                    if (seen_containers[s] == p && read_u32(pid, seen_containers[s] + GRID_H_OFF) >= 11) neighbors++;
                                }
                            }
                            if (neighbors < 1) continue;
                            unsigned long start = at;
                            for (int step = 0; step < 32; step++) {
                                unsigned long prev = read_u64(pid, start - 8);
                                if (prev != 0 && !heap_ptr(prev)) break;
                                start -= 8;
                            }
                            fprintf(stderr, "entryq");
                            for (int d = 0; d < 4; d++) {
                                unsigned long q = read_u64(pid, start + d * 0x18 + 8);
                                unsigned long p = read_u64(pid, start + d * 0x18);
                                if (!heap_ptr(q)) continue;
                                fprintf(stderr, " %d", d);
                                for (unsigned off = 0; off <= 0xC0; off += 8) {
                                    if (read_u64(pid, q + off) == p) fprintf(stderr, " holds+%x", off);
                                }
                                uint32_t gw = read_u32(pid, q + GRID_W_OFF);
                                uint32_t gh = read_u32(pid, q + GRID_H_OFF);
                                if (gw < 64 && gh < 64) fprintf(stderr, " grid %ux%u", gw, gh);
                            }
                            fprintf(stderr, "\n");
                            fprintf(stderr, "entrylink");
                            for (int d = 0; d < 8; d++) {
                                unsigned long q = read_u64(pid, start + d * 0x18 + 8);
                                unsigned long p = read_u64(pid, start + d * 0x18);
                                if (!heap_ptr(q) && !heap_ptr(p)) continue;
                                fprintf(stderr, " %d", d);
                                for (int t = 0; t < index_count; t++) {
                                    if (tabs[t].inv && (q == tabs[t].inv || p == tabs[t].inv)) fprintf(stderr, " inv %s", tabs[t].name);
                                    if (tabs[t].record && (q == tabs[t].record || p == tabs[t].record)) fprintf(stderr, " rec %s", tabs[t].name);
                                    unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                                    if (button && (q == button || p == button)) fprintf(stderr, " btn %s", tabs[t].name);
                                }
                                for (int w = 0; w < nwrap; w++) if (q == wrap_addr[w] || p == wrap_addr[w]) fprintf(stderr, " wrap%d", wrap_page[w]);
                                if (heap_ptr(q)) {
                                    for (unsigned off = 0; off <= 0x80; off += 8) {
                                        unsigned long v = read_u64(pid, q + off);
                                        for (int t = 0; t < index_count; t++) {
                                            if (tabs[t].inv && v == tabs[t].inv) fprintf(stderr, " qinv %s", tabs[t].name);
                                            if (tabs[t].record && v == tabs[t].record) fprintf(stderr, " qrec %s", tabs[t].name);
                                        }
                                        char nm[96];
                                        if (read_wstring(pid, q + off, nm, sizeof(nm))) {
                                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " qname %s", tabs[t].name);
                                        }
                                    }
                                }
                            }
                            fprintf(stderr, "\n");
                            fprintf(stderr, "entryid");
                            for (int d = 0; d < 8; d++) {
                                uint32_t id = read_u32(pid, start + d * 0x18 + 0x10);
                                if (id == 0 || id > 100000) continue;
                                for (int t = 0; t < index_count; t++) {
                                    unsigned long roots[3] = {tabs[t].record, tabs[t].inv, tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0};
                                    for (int r = 0; r < 3; r++) {
                                        if (!heap_ptr(roots[r])) continue;
                                        for (unsigned off = 0; off <= 0x200; off += 4) {
                                            if (read_u32(pid, roots[r] + off) == id) fprintf(stderr, " %u %s r%d +%x", id, tabs[t].name, r, off);
                                        }
                                    }
                                }
                            }
                            fprintf(stderr, "\n");
                            fprintf(stderr, "entries");
                            for (int d = 0; d < 16; d++) {
                                unsigned long p = read_u64(pid, start + d * 0x18);
                                unsigned long q = read_u64(pid, start + d * 0x18 + 8);
                                uint32_t third = read_u32(pid, start + d * 0x18 + 0x10);
                                int page = -1;
                                for (int s = 0; s < seen_count; s++) if (seen_containers[s] == p) page = s;
                                fprintf(stderr, " %d:%s/%s/%u", d, page >= 0 ? "page" : (p == 0 ? "0" : (heap_ptr(p) ? "p" : "x")), q == 0 ? "0" : (heap_ptr(q) ? "p" : "x"), third);
                                if (page >= 0) fprintf(stderr, "s%d", page);
                            }
                            fprintf(stderr, "\n");
                            fprintf(stderr, "slots");
                            for (int d = 0; d < 20; d++) {
                                unsigned long p = read_u64(pid, start + d * 8);
                                int page = -1;
                                for (int s = 0; s < seen_count; s++) if (seen_containers[s] == p) page = s;
                                if (page >= 0) fprintf(stderr, " %d:s%d", d, page);
                                else if (p == 0) fprintf(stderr, " %d:0", d);
                                else if (heap_ptr(p)) fprintf(stderr, " %d:p", d);
                                else fprintf(stderr, " %d:x", d);
                            }
                            fprintf(stderr, "\n");
                            found_array = 1;
                        }
                    }
                }
                if (bf) fclose(bf);
                free(bb);
            }
        }
        {
            if (0) {
            int copies[MAX_TABS];
            memset(copies, 0, sizeof(copies));
            FILE *nf = fopen(path, "r");
            unsigned char *nb = malloc(1 << 20);
            char nl[1024];
            while (nf && nb && fgets(nl, sizeof(nl), nf)) {
                if (strstr(nl, "/") || strstr(nl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(nl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size; off += (1 << 20) - 8) {
                    size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, nb, want)) continue;
                    for (int t = 0; t < index_count; t++) {
                        size_t len = strlen(tabs[t].name);
                        if (len < 4 || len > 24) continue;
                        unsigned char pat[52];
                        for (size_t c = 0; c < len; c++) {
                            pat[c * 2] = (unsigned char)tabs[t].name[c];
                            pat[c * 2 + 1] = 0;
                        }
                        unsigned char *p = nb;
                        size_t left = want;
                        while (left >= len * 2 && (p = memmem(p, left, pat, len * 2)) != NULL) {
                            size_t i = (size_t)(p - nb);
                            unsigned long at = a + off + i;
                            int in_sidebar = tabs[0].record && at + 0x40 >= tabs[0].record && at <= tabs[0].record + (unsigned long)index_count * SIDEBAR_STRIDE + 0x40;
                            if (!in_sidebar) copies[t]++;
                            p += 2;
                            left = want - (size_t)(p - nb);
                        }
                    }
                }
            }
            if (nf) fclose(nf);
            free(nb);
            for (int t = 0; t < index_count; t++) fprintf(stderr, "copies %s %d\n", tabs[t].name, copies[t]);
            FILE *lf = fopen(path, "r");
            unsigned char *lb = malloc(1 << 20);
            char ll[1024];
            int lh = 0;
            while (lf && lb && lh < 12 && fgets(ll, sizeof(ll), lf)) {
                if (strstr(ll, "/") || strstr(ll, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(ll, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && lh < 12; off += (1 << 20) - 8) {
                    size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, lb, want)) continue;
                    for (int t = 0; t < index_count && lh < 12; t++) {
                        size_t len = strlen(tabs[t].name);
                        if (len < 8 || len > 24) continue;
                        unsigned char pat[52];
                        for (size_t c = 0; c < len; c++) {
                            pat[c * 2] = (unsigned char)tabs[t].name[c];
                            pat[c * 2 + 1] = 0;
                        }
                        unsigned char *p = lb;
                        size_t left = want;
                        while (left >= len * 2 && lh < 12 && (p = memmem(p, left, pat, len * 2)) != NULL) {
                            size_t i = (size_t)(p - lb);
                            unsigned long at = a + off + i;
                            int in_sidebar = tabs[0].record && at + 0x40 >= tabs[0].record && at <= tabs[0].record + (unsigned long)index_count * SIDEBAR_STRIDE + 0x40;
                            if (!in_sidebar) {
                                for (int d = -0x800; d <= 0x800; d += 8) {
                                    unsigned long v = read_u64(pid, at + d);
                                    for (int s = 0; s < seen_count; s++) {
                                        if (v == seen_containers[s] || v == seen_view_at[s]) {
                                            fprintf(stderr, "nearname %s s%d d%d\n", tabs[t].name, s, d);
                                            lh++;
                                        }
                                    }
                                }
                            }
                            p += 2;
                            left = want - (size_t)(p - lb);
                        }
                    }
                }
            }
            if (lf) fclose(lf);
            free(lb);
            fprintf(stderr, "nearnames %d\n", lh);
            }
        }
            for (int w = 0; w < nwrap; w++) {
                uint32_t key = read_u32(pid, wrap_addr[w] + 0x50);
                for (int t = 0; t < index_count; t++) {
                    unsigned long roots[4] = {
                        tabs[t].record,
                        tabs[t].inv,
                        tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0,
                        tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0
                    };
                    for (int r = 0; r < 4; r++) {
                        if (!heap_ptr(roots[r])) continue;
                        for (unsigned off = 0; off <= 0x300; off += 2) {
                            uint16_t v = 0;
                            unsigned char raw[2];
                            if (!read_mem(pid, roots[r] + off, raw, 2)) break;
                            memcpy(&v, raw, 2);
                            if (v == key) fprintf(stderr, "u16 %s key %u r%d +%x\n", tabs[t].name, key, r, off);
                        }
                    }
                }
            }
            for (int w = 0; w < nwrap; w++) {
                unsigned long queue[64];
                int depthq[64];
                unsigned long seenq[64];
                int qh = 0, qt = 0, ns = 0;
                queue[qt] = wrap_addr[w];
                depthq[qt++] = 0;
                fprintf(stderr, "wrapwalk %d", wrap_page[w]);
                while (qh < qt && ns < 48) {
                    unsigned long cur = queue[qh];
                    int d = depthq[qh++];
                    int already = 0;
                    for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                    if (already) continue;
                    seenq[ns++] = cur;
                    for (int t = 0; t < index_count; t++) {
                        if (cur == tabs[t].record || (tabs[t].inv && cur == tabs[t].inv)) fprintf(stderr, " hit %s", tabs[t].name);
                    }
                    char nm[96];
                    if (read_wstring(pid, cur, nm, sizeof(nm))) {
                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                    }
                    if (d >= 3) continue;
                    for (unsigned off = 0; off <= 0xC0; off += 8) {
                        unsigned long next = read_u64(pid, cur + off);
                        if (!heap_ptr(next) || in_image(image, next) || qt >= 64) continue;
                        queue[qt] = next;
                        depthq[qt++] = d + 1;
                    }
                }
                fprintf(stderr, "\n");
            }
        if (nwrap > 0) {
            uint32_t keys[8];
            int nkeys = 0;
            for (int w = 0; w < nwrap && nkeys < 8; w++) {
                uint32_t key = read_u32(pid, wrap_addr[w] + 0x50);
                keys[nkeys++] = key;
                fprintf(stderr, "wrapkey %d %u\n", wrap_page[w], key);
            }
            FILE *kf = fopen(path, "r");
            unsigned char *kb = malloc(1 << 20);
            char kl[1024];
            int kh = 0;
            while (kf && kb && kh < 20 && fgets(kl, sizeof(kl), kf)) {
                if (strstr(kl, "/") || strstr(kl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(kl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && kh < 20; off += (1 << 20) - 8) {
                    size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, kb, want)) continue;
                    for (int t = 0; t < index_count && kh < 20; t++) {
                        size_t len = strlen(tabs[t].name);
                        if (len < 3 || len > 24) continue;
                        unsigned char pat[52];
                        for (size_t c = 0; c < len; c++) {
                            pat[c * 2] = (unsigned char)tabs[t].name[c];
                            pat[c * 2 + 1] = 0;
                        }
                        unsigned char *p = kb;
                        size_t left = want;
                        while (left >= len * 2 && (p = memmem(p, left, pat, len * 2)) != NULL) {
                            size_t i = (size_t)(p - kb);
                            unsigned long at = a + off + i;
                            int in_sidebar = tabs[0].record && at + 0x40 >= tabs[0].record && at <= tabs[0].record + (unsigned long)index_count * SIDEBAR_STRIDE;
                            if (!in_sidebar) {
                                for (int d = -0x200; d <= 0x200; d += 4) {
                                    uint32_t v = read_u32(pid, at + d);
                                    for (int k = 0; k < nkeys; k++) {
                                        if (v == keys[k]) {
                                            fprintf(stderr, "keyname %s %u d%d\n", tabs[t].name, v, d);
                                            kh++;
                                        }
                                    }
                                }
                            }
                            p += 2;
                            left = want - (size_t)(p - kb);
                        }
                    }
                }
            }
            if (kf) fclose(kf);
            free(kb);
            fprintf(stderr, "keynames %d\n", kh);
        }
        {
            unsigned char mem[16][0x180];
            int have = 0;
            memset(mem, 0, sizeof(mem));
            for (int t = 0; t < index_count && t < 16; t++) {
                if (heap_ptr(tabs[t].inv) && read_mem(pid, tabs[t].inv, mem[t], 0x180)) have++;
            }
            if (have >= 8) {
                for (unsigned off = 0; off < 0x180; off++) {
                    int ones = 0, zeros = 0, who = -1;
                    for (int t = 0; t < index_count && t < 16; t++) {
                        if (!heap_ptr(tabs[t].inv)) continue;
                        if (mem[t][off] == 1) { ones++; who = t; }
                        if (mem[t][off] == 0) zeros++;
                    }
                    if (ones == 1 && zeros >= have - 2) fprintf(stderr, "invflag %s +%02x\n", tabs[who].name, off);
                }
            }
        }
        {
            unsigned char mem[16][0x100];
            int have = 0;
            memset(mem, 0, sizeof(mem));
            for (int t = 0; t < index_count && t < 16; t++) {
                unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                if (heap_ptr(button) && read_mem(pid, button, mem[t], 0x100)) have++;
            }
            if (have >= 8) {
                for (unsigned off = 0; off < 0x100; off++) {
                    int best = 0;
                    unsigned char mode = 0;
                    for (int t = 0; t < index_count && t < 16; t++) {
                        int n = 0;
                        for (int u = 0; u < index_count && u < 16; u++) if (mem[u][off] == mem[t][off]) n++;
                        if (n > best) { best = n; mode = mem[t][off]; }
                    }
                    if (best >= have - 1) {
                        for (int t = 0; t < index_count && t < 16; t++) {
                            if (mem[t][off] != mode) fprintf(stderr, "btndiff %s +%02x %u vs %u\n", tabs[t].name, off, mem[t][off], mode);
                        }
                    }
                }
            }
        }
        {
            unsigned long widgets[MAX_TABS];
            for (int t = 0; t < index_count; t++) widgets[t] = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
            FILE *wf = fopen(path, "r");
            unsigned char *wb = malloc(1 << 20);
            char wl[1024];
            int wh = 0;
            while (wf && wb && wh < 20 && fgets(wl, sizeof(wl), wf)) {
                if (strstr(wl, "/") || strstr(wl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(wl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && wh < 20; off += (1 << 20) - 8) {
                    size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, wb, want)) continue;
                    for (size_t i = 0; i + 8 <= want && wh < 20; i += 8) {
                        unsigned long value = 0;
                        memcpy(&value, wb + i, 8);
                        int which = -1;
                        for (int t = 0; t < index_count; t++) if (widgets[t] && value == widgets[t]) which = t;
                        if (which < 0) continue;
                        unsigned long at = a + off + i;
                        if (tabs[which].record && at >= tabs[which].record && at < tabs[which].record + 0xB0) continue;
                        fprintf(stderr, "widhold %s", tabs[which].name);
                        int nearby = 0;
                        for (int d = -0x80; d <= 0x80; d += 8) {
                            unsigned long p = read_u64(pid, at + d);
                            for (int t = 0; t < index_count; t++) if (widgets[t] && p == widgets[t]) nearby++;
                            for (int s = 0; s < seen_count; s++) {
                                if (p == seen_containers[s] || p == seen_view_at[s]) fprintf(stderr, " page s%d", s);
                            }
                        }
                        fprintf(stderr, " near %d", nearby);
                        for (int d = -0x20; d <= 0x20; d += 4) {
                            uint32_t v = read_u32(pid, at + d);
                            if (v < 14) fprintf(stderr, " %+d:%u", d, v);
                        }
                        fprintf(stderr, "\n");
                        wh++;
                    }
                }
            }
            if (wf) fclose(wf);
            free(wb);
            fprintf(stderr, "widholds %d\n", wh);
        }
        if (seen_count > 0) {
            unsigned long want_view = 0;
            unsigned long want_box = 0;
            for (int s = 0; s < seen_count; s++) {
                if (read_u32(pid, seen_containers[s] + GRID_H_OFF) >= 11) {
                    want_view = seen_view_at[s];
                    want_box = seen_containers[s];
                    break;
                }
            }
            FILE *tf = fopen(path, "r");
            unsigned char *tb = malloc(1 << 20);
            char tl[1024];
            int th = 0;
            while (tf && tb && want_view && th < 16 && fgets(tl, sizeof(tl), tf)) {
                if (!strstr(tl, "[stack]")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(tl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                unsigned long size = baddr - a;
                if (size > (1 << 20)) size = 1 << 20;
                if (!read_mem(pid, baddr - size, tb, (size_t)size) && !read_mem(pid, a, tb, (size_t)size)) continue;
                unsigned long base = baddr - size;
                for (size_t i = 0; i + 8 <= size && th < 16; i += 8) {
                    unsigned long value = 0;
                    memcpy(&value, tb + i, 8);
                    if (value != want_view && value != want_box) continue;
                    fprintf(stderr, "stack %s", value == want_view ? "view" : "box");
                    for (int d = -0x40; d <= 0x40; d += 8) {
                        long at = (long)i + d;
                        if (at < 0 || at + 8 > (long)size) continue;
                        unsigned long p = 0;
                        memcpy(&p, tb + at, 8);
                        for (int t = 0; t < index_count; t++) {
                            if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                            if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                            unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                            if (widget && p == widget) fprintf(stderr, " wid %s", tabs[t].name);
                        }
                        if (p < 14) fprintf(stderr, " i%d:%lu", d, p);
                    }
                    fprintf(stderr, "\n");
                    th++;
                }
                (void)base;
            }
            if (tf) fclose(tf);
            free(tb);
            fprintf(stderr, "stacks %d\n", th);
        }
        {
            unsigned long name_at[MAX_TABS];
            for (int t = 0; t < index_count; t++) {
                unsigned long first = read_u64(pid, tabs[t].record);
                name_at[t] = heap_ptr(first) ? first : tabs[t].record;
            }
            FILE *sf = fopen(path, "r");
            unsigned char *sb = malloc(1 << 20);
            char sl[1024];
            int sh = 0;
            while (sf && sb && sh < 40 && fgets(sl, sizeof(sl), sf)) {
                if (strstr(sl, "/") || strstr(sl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(sl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && sh < 40; off += (1 << 20) - 8) {
                    size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, sb, want)) continue;
                    for (size_t i = 0; i + 8 <= want && sh < 40; i += 8) {
                        unsigned long value = 0;
                        memcpy(&value, sb + i, 8);
                        int which = -1;
                        for (int t = 0; t < index_count; t++) if (name_at[t] == value) which = t;
                        if (which < 0) continue;
                        unsigned long at = a + off + i;
                        if (tabs[which].record && at >= tabs[which].record && at < tabs[which].record + 0xB0) continue;
                        int linked = 0;
                        for (int d = -0x100; d <= 0x200; d += 8) {
                            unsigned long p = read_u64(pid, at + d);
                            for (int s = 0; s < seen_count; s++) {
                                if (p == seen_containers[s] || p == seen_view_at[s]) {
                                    fprintf(stderr, "namelink %s s%d d%d\n", tabs[which].name, s, d);
                                    linked = 1;
                                }
                            }
                        }
                        if (!linked && sh < 8) fprintf(stderr, "nameptr %s\n", tabs[which].name);
                        sh++;
                    }
                }
            }
            if (sf) fclose(sf);
            free(sb);
            fprintf(stderr, "nameptrs %d\n", sh);
        }
        if (nwrap > 0) {
            FILE *wf = fopen(path, "r");
            unsigned char *wb = malloc(1 << 20);
            char wl[1024];
            int wh = 0;
            while (wf && wb && wh < 24 && fgets(wl, sizeof(wl), wf)) {
                if (strstr(wl, "/") || strstr(wl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(wl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && wh < 24; off += (1 << 20) - 8) {
                    size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, wb, want)) continue;
                    for (size_t i = 0; i + 8 <= want && wh < 24; i += 8) {
                        unsigned long value = 0;
                        memcpy(&value, wb + i, 8);
                        int which = -1;
                        for (int w = 0; w < nwrap; w++) if (wrap_addr[w] == value) which = w;
                        if (which < 0) continue;
                        unsigned long at = a + off + i;
                        if (at >= wrap_addr[which] && at < wrap_addr[which] + 0xC0) continue;
                        fprintf(stderr, "wraphold page %d", wrap_page[which]);
                        for (int t = 0; t < index_count; t++) {
                            unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                            if (tabs[t].record && at >= tabs[t].record && at < tabs[t].record + 0xB0) fprintf(stderr, " inrec %s", tabs[t].name);
                            if (tabs[t].inv && at >= tabs[t].inv && at < tabs[t].inv + 0x800) fprintf(stderr, " ininv %s", tabs[t].name);
                            if (widget && at >= widget && at < widget + 0x400) fprintf(stderr, " inwid %s", tabs[t].name);
                        }
                        for (int d = -0x80; d <= 0x80; d += 8) {
                            unsigned long p = read_u64(pid, at + d);
                            for (int t = 0; t < index_count; t++) {
                                if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                            }
                            if (!heap_ptr(p) || in_image(image, p)) continue;
                            char nm[96];
                            if (read_wstring(pid, p, nm, sizeof(nm))) {
                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                            }
                        }
                        fprintf(stderr, "\n");
                        wh++;
                    }
                }
            }
            if (wf) fclose(wf);
            free(wb);
            fprintf(stderr, "wrapholds %d\n", wh);
        }
    }
    if (0 && target && index_count >= 8) {
        unsigned long widgets[MAX_TABS];
        for (int i = 0; i < index_count; i++) widgets[i] = heap_ptr(tabs[i].record) ? read_u64(pid, tabs[i].record + 0x20) : 0;
        FILE *hf = fopen(path, "r");
        unsigned char *hb = malloc(1 << 20);
        int hits = 0;
        char hl[1024];
        while (hf && hb && hits < 16 && fgets(hl, sizeof(hl), hf)) {
            if (strstr(hl, "/") || strstr(hl, "[")) continue;
            unsigned long a = 0, baddr = 0;
            char perms[8];
            if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
            unsigned long size = baddr - a;
            if (size < 0x10000 || size > 0x40000000UL) continue;
            for (unsigned long off = 0; off < size && hits < 16; off += (1 << 20) - 8) {
                size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                if (!read_mem(pid, a + off, hb, want)) continue;
                for (size_t i = 0; i + 8 <= want && hits < 16; i += 8) {
                    unsigned long value = 0;
                    memcpy(&value, hb + i, 8);
                    if (value != target && value != target_view) continue;
                    unsigned long at = a + off + i;
                    if (at >= target && at < target + 0x200) continue;
                    if (at >= target_view && at < target_view + 0x200) continue;
                    int found = 0;
                    for (int d = -0x100; d <= 0x100; d += 8) {
                        unsigned long v = read_u64(pid, at + (long)d);
                        for (int t = 0; t < index_count; t++) {
                            if ((tabs[t].record && v == tabs[t].record) || (tabs[t].inv && v == tabs[t].inv) || (widgets[t] && v == widgets[t])) {
                                fprintf(stderr, "holder %s %s\n", value == target ? "box" : "view", tabs[t].name);
                                found = 1;
                            }
                        }
                        if (!heap_ptr(v) || in_image(image, v)) continue;
                        char nm[96];
                        if (read_wstring(pid, v, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) {
                                if (strcmp(nm, tabs[t].name) == 0) {
                                    fprintf(stderr, "holder name %s\n", tabs[t].name);
                                    found = 1;
                                }
                            }
                        }
                        for (unsigned off = 0; off <= 0x80; off += 8) {
                            unsigned long w = read_u64(pid, v + off);
                            for (int t = 0; t < index_count; t++) {
                                if ((tabs[t].record && w == tabs[t].record) || (tabs[t].inv && w == tabs[t].inv)) {
                                    fprintf(stderr, "holder hop %s\n", tabs[t].name);
                                    found = 1;
                                }
                            }
                        }
                    }
                    if (!found) {
                        unsigned char around[0x800];
                        unsigned long base = at > 0x400 ? at - 0x400 : at;
                        if (read_mem(pid, base, around, sizeof(around))) {
                            for (int t = 0; t < index_count; t++) {
                                size_t len = strlen(tabs[t].name);
                                if (len < 3 || len > 24) continue;
                                unsigned char pat[52];
                                for (size_t c = 0; c < len; c++) {
                                    pat[c * 2] = (unsigned char)tabs[t].name[c];
                                    pat[c * 2 + 1] = 0;
                                }
                                pat[len * 2] = 0;
                                pat[len * 2 + 1] = 0;
                                if (memmem(around, sizeof(around), pat, len * 2 + 2)) {
                                    fprintf(stderr, "holder text %s\n", tabs[t].name);
                                    found = 1;
                                }
                            }
                        }
                    }
                    if (!found) {
                        fprintf(stderr, "holder ints");
                        for (int d = -0x20; d <= 0x20; d += 4) {
                            uint32_t v = read_u32(pid, at + (long)d);
                            if (v < 14) fprintf(stderr, " %+d:%u", d, v);
                        }
                        fprintf(stderr, "\n");
                    }
                    hits++;
                }
            }
        }
        if (hf) fclose(hf);
        free(hb);
        fprintf(stderr, "holders %d\n", hits);
    }
    assign_pages:
    goto assign_real;
    if (0) {
        unsigned char *ib = malloc(1 << 20);
        int names = 0;
        for (unsigned long off = 0; ib && off < IMAGE_SIZE && names < 80; off += (1 << 20) - 64) {
            size_t chunk = (size_t)((IMAGE_SIZE - off) > (1 << 20) ? (1 << 20) : (IMAGE_SIZE - off));
            if (!read_mem(pid, image + off, ib, chunk)) continue;
            for (size_t i = 0; i + 8 < chunk && names < 80; i++) {
                if (ib[i] != '.' || ib[i + 1] != '?' || ib[i + 2] != 'A') continue;
                char text[96];
                size_t n = 0;
                while (i + n < chunk && n + 1 < sizeof(text) && ib[i + n] >= 0x20 && ib[i + n] < 0x7f) {
                    text[n] = (char)ib[i + n];
                    n++;
                }
                text[n] = '\0';
                if (!strstr(text, "StashPanelContent@") && !strstr(text, "StashTabContainer") && !strstr(text, ".?AVStashView")) continue;
                if (strstr(text, "lambda") && names > 8) continue;
                fprintf(stderr, "rtti %s @%lx\n", text, off + i);
                names++;
                if (names >= 80) break;
            }
        }
        free(ib);
        fprintf(stderr, "rtti names %d\n", names);
    }
    if (0 && index_count >= 8) {
        unsigned long buttons[MAX_TABS];
        unsigned long array_at = 0;
        unsigned long array_obj = 0;
        for (int t = 0; t < index_count; t++) buttons[t] = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
        FILE *bf = fopen(path, "r");
        unsigned char *bb = malloc(1 << 20);
        char bl[1024];
        int groups = 0;
        while (bf && bb && groups < 12 && fgets(bl, sizeof(bl), bf)) {
            if (strstr(bl, "/") || strstr(bl, "[")) continue;
            unsigned long a = 0, baddr = 0;
            char perms[8];
            if (sscanf(bl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
            unsigned long size = baddr - a;
            if (size < 0x10000 || size > 0x40000000UL) continue;
            for (unsigned long off = 0; off < size && groups < 12; off += (1 << 20) - 8) {
                size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                if (!read_mem(pid, a + off, bb, chunk)) continue;
                for (size_t i = 0; i + 8 <= chunk && groups < 12; i += 8) {
                    unsigned long value = 0;
                    memcpy(&value, bb + i, 8);
                    int which = -1;
                    for (int t = 0; t < index_count; t++) if (buttons[t] && value == buttons[t]) which = t;
                    if (which < 0) continue;
                    unsigned long at = a + off + i;
                    int hits = 0;
                    int seen_tab[MAX_TABS];
                    memset(seen_tab, 0, sizeof(seen_tab));
                    for (int d = 0; d < 32; d++) {
                        unsigned long p = read_u64(pid, at + (unsigned)d * 8);
                        for (int t = 0; t < index_count; t++) {
                            if (buttons[t] && p == buttons[t] && !seen_tab[t]) {
                                seen_tab[t] = 1;
                                hits++;
                            }
                        }
                    }
                    if (hits < 8) continue;
                    if (!array_at) array_at = at;
                    groups++;
                    if (groups >= 2) break;
                    fprintf(stderr, "btngroup hits %d", hits);
                    fprintf(stderr, " layout");
                    for (int d = 0; d < 48; d++) {
                        unsigned long p = read_u64(pid, at + (unsigned)d * 8);
                        for (int t = 0; t < index_count; t++) if (buttons[t] && p == buttons[t]) fprintf(stderr, " %d:%s", d, tabs[t].name);
                    }
                    fprintf(stderr, " slots");
                    for (int d = 0; d < 24; d++) {
                        unsigned long p = read_u64(pid, at + (unsigned)d * 8);
                        uint32_t v = read_u32(pid, at + (unsigned)d * 8);
                        int named = 0;
                        for (int t = 0; t < index_count; t++) if (buttons[t] && p == buttons[t]) named = 1;
                        if (named) continue;
                        fprintf(stderr, " %d=", d);
                        if (v < 32) fprintf(stderr, "%u", v);
                        else if (heap_ptr(p)) fprintf(stderr, "p");
                        else fprintf(stderr, "x");
                        for (int s = 0; s < seen_count; s++) if (p == seen_containers[s]) fprintf(stderr, "page%d", s);
                    }
                    for (int d = 13; d <= 14; d++) {
                        unsigned long p = read_u64(pid, at + (unsigned)d * 8);
                        if (!heap_ptr(p)) continue;
                        fprintf(stderr, " slot%d", d);
                        unsigned long vt = read_u64(pid, p);
                        if (vt >= image && vt < image + IMAGE_SIZE) fprintf(stderr, " vt/%lx", vt - image);
                        for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                            unsigned long q = read_u64(pid, p + o2);
                            for (int s = 0; s < seen_count; s++) if (q == seen_containers[s]) fprintf(stderr, " page%d+%x", s, o2);
                            for (int t = 0; t < index_count; t++) {
                                if (buttons[t] && q == buttons[t]) fprintf(stderr, " btn %s+%x", tabs[t].name, o2);
                                if (tabs[t].record && q == tabs[t].record) fprintf(stderr, " rec %s+%x", tabs[t].name, o2);
                                if (tabs[t].inv && q == tabs[t].inv) fprintf(stderr, " inv %s+%x", tabs[t].name, o2);
                            }
                            if (!heap_ptr(q) || in_image(image, q)) continue;
                            uint32_t gw = read_u32(pid, q + GRID_W_OFF);
                            uint32_t gh = read_u32(pid, q + GRID_H_OFF);
                            if (gw >= 5 && gw <= 24 && gh >= 2 && gh <= 24) fprintf(stderr, " g+%x %ux%u", o2, gw, gh);
                            char nm[96];
                            if (read_wstring(pid, q, nm, sizeof(nm))) {
                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s+%x", nm, o2);
                            }
                        }
                    }
                    fprintf(stderr, " before");
                    for (int d = 1; d <= 24; d++) {
                        uint32_t v = read_u32(pid, at - (unsigned)d * 4);
                        if (v < 16) fprintf(stderr, " -%d:%u", d, v);
                    }
                    fprintf(stderr, " near");
                    for (int d = -16; d < 64; d++) {
                        unsigned long p = read_u64(pid, at + d * 8);
                        if (!heap_ptr(p) || in_image(image, p)) continue;
                        uint32_t gw = read_u32(pid, p + GRID_W_OFF);
                        uint32_t gh = read_u32(pid, p + GRID_H_OFF);
                        if (gw >= 5 && gw <= 24 && gh >= 2 && gh <= 24) fprintf(stderr, " g%d %ux%u", d, gw, gh);
                        for (unsigned o2 = 0; o2 <= 0x80; o2 += 8) {
                            unsigned long q = read_u64(pid, p + o2);
                            for (int s = 0; s < seen_count; s++) if (q == seen_containers[s]) fprintf(stderr, " p%d+%x s%d", d, o2, s);
                        }
                    }
                    for (int t = 0; t < index_count; t++) if (seen_tab[t]) fprintf(stderr, " %s", tabs[t].name);
                    for (int d = -8; d < 40; d++) {
                        unsigned long p = read_u64(pid, at + d * 8);
                        for (int s = 0; s < seen_count; s++) if (p == seen_containers[s]) fprintf(stderr, " page%d@%d", s, d);
                        uint32_t v = read_u32(pid, at + d * 8);
                        if (v < 14) fprintf(stderr, " %d:%u", d, v);
                    }
                    fprintf(stderr, "\n");
                    i += 32 * 8;
                }
            }
        }
        if (bf) fclose(bf);
        free(bb);
        fprintf(stderr, "btngroups %d array %d\n", groups, array_at ? 1 : 0);
        if (array_at) {
            FILE *af = fopen(path, "r");
            unsigned char *ab = malloc(1 << 20);
            char al[1024];
            int ah = 0;
            while (af && ab && ah < 8 && fgets(al, sizeof(al), af)) {
                if (strstr(al, "/") || strstr(al, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(al, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && ah < 8; off += (1 << 20) - 8) {
                    size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, ab, chunk)) continue;
                    for (size_t i = 0; i + 8 <= chunk && ah < 8; i += 8) {
                        unsigned long value = 0;
                        memcpy(&value, ab + i, 8);
                            if (value != array_at) continue;
                        unsigned long at = a + off + i;
                        if (!array_obj) array_obj = at - 0x10;
                        ah++;
                        fprintf(stderr, "arrayhold");
                        unsigned long obj = 0;
                        for (unsigned back = 0; back <= 0x100; back += 8) {
                            unsigned long vt = read_u64(pid, at - back);
                            if (vt >= image && vt < image + IMAGE_SIZE) {
                                obj = at - back;
                                fprintf(stderr, " vt-%x/%lx", back, vt - image);
                                break;
                            }
                        }
                        if (obj) {
                            for (unsigned o2 = 0; o2 <= 0x200; o2 += 4) {
                                uint32_t v = read_u32(pid, obj + o2);
                                if (v < 14) fprintf(stderr, " %x:%u", o2, v);
                            }
                            for (unsigned o2 = 0; o2 <= 0x200; o2 += 8) {
                                unsigned long p = read_u64(pid, obj + o2);
                                for (int s = 0; s < seen_count; s++) if (p == seen_containers[s]) fprintf(stderr, " page%d+%x", s, o2);
                                char nm[96];
                                if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                                    for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s+%x", nm, o2);
                                }
                            }
                        }
                        fprintf(stderr, "\n");
                    }
                }
            }
            if (af) fclose(af);
            free(ab);
            fprintf(stderr, "arrayholds %d obj %d\n", ah, array_obj ? 1 : 0);
            {
                unsigned char mem[MAX_TABS][0x200];
                int have[MAX_TABS];
                memset(have, 0, sizeof(have));
                for (int t = 0; t < index_count; t++) {
                    if (heap_ptr(buttons[t]) && read_mem(pid, buttons[t], mem[t], 0x200)) have[t] = 1;
                }
                for (unsigned off = 0; off < 0x200; off++) {
                    int ones = 0;
                    int zeros = 0;
                    int who = -1;
                    int present = 0;
                    for (int t = 0; t < index_count; t++) {
                        if (!have[t]) continue;
                        present++;
                        if (mem[t][off] == 1) { ones++; who = t; }
                        if (mem[t][off] == 0) zeros++;
                    }
                    if (ones == 1 && zeros >= present - 1 && present >= 8) fprintf(stderr, "selflag %s +%x\n", tabs[who].name, off);
                }
            }
            for (int t = 0; t < index_count; t++) {
                unsigned long button = buttons[t];
                if (!heap_ptr(button)) continue;
                unsigned long queue[96];
                int depthq[96];
                unsigned long seenq[96];
                int qh = 0, qt = 0, ns = 0;
                queue[qt] = button;
                depthq[qt++] = 0;
                int found_page = 0;
                while (qh < qt && ns < 80) {
                    unsigned long cur = queue[qh];
                    int d = depthq[qh++];
                    int already = 0;
                    for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                    if (already) continue;
                    seenq[ns++] = cur;
                    for (int s = 0; s < seen_count; s++) {
                        if (cur == seen_containers[s] && read_u32(pid, cur + GRID_H_OFF) >= 8) {
                            fprintf(stderr, "btnreach %s s%d d%d %ux%u items %u\n", tabs[t].name, s, d, read_u32(pid, cur + GRID_W_OFF), read_u32(pid, cur + GRID_H_OFF), read_u32(pid, cur + 0x190));
                            found_page = 1;
                        }
                    }
                    if (d >= 4) continue;
                    for (unsigned off = 0; off <= 0x180; off += 8) {
                        unsigned long next = read_u64(pid, cur + off);
                        if (!heap_ptr(next) || in_image(image, next) || qt >= 96) continue;
                        queue[qt] = next;
                        depthq[qt++] = d + 1;
                    }
                }
                (void)found_page;
            }
            if (array_obj) {
                fprintf(stderr, "arrayobjfields");
                for (unsigned off = 0; off <= 0x180; off += 4) {
                    uint32_t v = read_u32(pid, array_obj + off);
                    if (v > 0 && v < 14) fprintf(stderr, " %x:%u", off, v);
                }
                fprintf(stderr, "\n");
                for (unsigned off = 0; off <= 0x180; off += 8) {
                    unsigned long p = read_u64(pid, array_obj + off);
                    for (int s = 0; s < seen_count; s++) if (p == seen_containers[s]) fprintf(stderr, "arrayobj page%d +%x\n", s, off);
                    char nm[96];
                    if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, "arrayobj name %s +%x\n", nm, off);
                    }
                    if (!heap_ptr(p) || in_image(image, p)) continue;
                    for (unsigned o2 = 0; o2 <= 0x100; o2 += 8) {
                        unsigned long q = read_u64(pid, p + o2);
                        for (int s = 0; s < seen_count; s++) if (q == seen_containers[s]) fprintf(stderr, "arrayobj page%d +%x +%x\n", s, off, o2);
                        if (heap_ptr(q) && read_wstring(pid, q, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, "arrayobj name %s +%x +%x\n", nm, off, o2);
                        }
                    }
                }
            }
            {
                unsigned long header = read_u64(pid, array_at - 0x10) ? array_at - 0x10 : 0;
                (void)header;
                fprintf(stderr, "arrayobj");
                unsigned long obj = array_at - 0x10;
                for (unsigned off = 0; off <= 0x80; off += 8) {
                    unsigned long p = read_u64(pid, obj + off);
                    fprintf(stderr, " %x", off);
                    if (p == array_at) fprintf(stderr, "=array");
                    for (int t = 0; t < index_count; t++) {
                        if (tabs[t].record && p == tabs[t].record) fprintf(stderr, "=rec:%s", tabs[t].name);
                        if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, "=inv:%s", tabs[t].name);
                    }
                    if (!heap_ptr(p) || in_image(image, p)) continue;
                    char nm[96];
                    if (read_wstring(pid, p, nm, sizeof(nm))) fprintf(stderr, "=str");
                    unsigned long vt = read_u64(pid, p);
                    if (vt >= image && vt < image + IMAGE_SIZE) fprintf(stderr, "=vt/%lx", vt - image);
                }
                fprintf(stderr, "\n");
                FILE *hf = fopen(path, "r");
                unsigned char *hb = malloc(1 << 20);
                char hl[1024];
                int hh = 0;
                unsigned long objaddr = array_at - 0x10;
                while (hf && hb && hh < 8 && fgets(hl, sizeof(hl), hf)) {
                    if (strstr(hl, "/") || strstr(hl, "[")) continue;
                    unsigned long a = 0, baddr = 0;
                    char perms[8];
                    if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                    if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                    unsigned long size = baddr - a;
                    if (size < 0x10000 || size > 0x40000000UL) continue;
                    for (unsigned long off = 0; off < size && hh < 8; off += (1 << 20) - 8) {
                        size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                        if (!read_mem(pid, a + off, hb, chunk)) continue;
                        for (size_t i = 0; i + 8 <= chunk && hh < 8; i += 8) {
                            unsigned long value = 0;
                            memcpy(&value, hb + i, 8);
                            if (value != objaddr && value != array_at) continue;
                            unsigned long at = a + off + i;
                            if (at >= objaddr && at < objaddr + 0x90) continue;
                            hh++;
                            fprintf(stderr, "objhold");
                            unsigned long parent = 0;
                            for (unsigned back = 0; back <= 0x120; back += 8) {
                                unsigned long vt = read_u64(pid, at - back);
                                if (vt >= image && vt < image + IMAGE_SIZE) {
                                    parent = at - back;
                                    fprintf(stderr, " vt-%x/%lx", back, vt - image);
                                    break;
                                }
                            }
                            if (parent) {
                                for (unsigned o2 = 0; o2 <= 0x240; o2 += 4) {
                                    uint32_t v = read_u32(pid, parent + o2);
                                    if (v > 0 && v < 14) fprintf(stderr, " %x:%u", o2, v);
                                }
                                for (unsigned o2 = 0; o2 <= 0x240; o2 += 8) {
                                    unsigned long p = read_u64(pid, parent + o2);
                                    for (int s = 0; s < seen_count; s++) if (p == seen_containers[s]) fprintf(stderr, " page%d+%x", s, o2);
                                    char nm[96];
                                    if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s+%x", nm, o2);
                                    }
                                    for (int t = 0; t < index_count; t++) {
                                        if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s+%x", tabs[t].name, o2);
                                        if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s+%x", tabs[t].name, o2);
                                    }
                                }
                            }
                            fprintf(stderr, "\n");
                        }
                    }
                }
                if (hf) fclose(hf);
                free(hb);
                fprintf(stderr, "objholds %d\n", hh);
            }
            {
                unsigned long owner = 0;
                for (unsigned back = 0; back <= 0x400; back += 8) {
                    unsigned long vt = read_u64(pid, array_at - back);
                    if (vt >= image && vt < image + IMAGE_SIZE) {
                        owner = array_at - back;
                        fprintf(stderr, "arrayowner back %x vt %lx\n", back, vt - image);
                        break;
                    }
                }
                if (owner) {
                    fprintf(stderr, "arrayownerfields");
                    for (unsigned off = 0; off <= 0x300; off += 4) {
                        uint32_t v = read_u32(pid, owner + off);
                        if (v > 0 && v < 14) fprintf(stderr, " %x:%u", off, v);
                    }
                    fprintf(stderr, "\n");
                    for (unsigned off = 0; off <= 0x300; off += 8) {
                        unsigned long p = read_u64(pid, owner + off);
                        for (int s = 0; s < seen_count; s++) if (p == seen_containers[s]) fprintf(stderr, "arrayowner page%d +%x\n", s, off);
                        char nm[96];
                        if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, "arrayowner name %s +%x\n", nm, off);
                        }
                    }
                }
            }
            fprintf(stderr, "arraybefore");
            for (int d = 1; d <= 16; d++) {
                unsigned long p = read_u64(pid, array_at - (unsigned)d * 8);
                uint32_t v = read_u32(pid, array_at - (unsigned)d * 8);
                fprintf(stderr, " -%d:", d);
                if (v < 32) fprintf(stderr, "%u", v);
                else if (heap_ptr(p)) fprintf(stderr, "p");
                else if (p >= image && p < image + IMAGE_SIZE) fprintf(stderr, "img");
                else fprintf(stderr, "x");
            }
            fprintf(stderr, "\n");
            for (unsigned back = 0; back <= 0x800; back += 8) {
                unsigned long vt = read_u64(pid, array_at - back);
                if (vt < image || vt >= image + IMAGE_SIZE) continue;
                fprintf(stderr, "arrayvt %x %lx\n", back, vt - image);
                break;
            }
        }
        if (array_at) {
            unsigned long panel = 0;
            for (unsigned back = 0; back <= 0x200; back += 8) {
                unsigned long vt = read_u64(pid, array_at - back);
                if (vt >= image && vt < image + IMAGE_SIZE) {
                    panel = array_at - back;
                    fprintf(stderr, "panelback %x vt %lx\n", back, vt - image);
                    break;
                }
            }
            if (panel) {
                fprintf(stderr, "panelfields");
                for (unsigned off = 0; off <= 0x280; off += 4) {
                    uint32_t v = read_u32(pid, panel + off);
                    if (v < 14) fprintf(stderr, " %x:%u", off, v);
                }
                fprintf(stderr, "\n");
                for (unsigned off = 0; off <= 0x280; off += 8) {
                    unsigned long p = read_u64(pid, panel + off);
                    for (int s = 0; s < seen_count; s++) if (p == seen_containers[s]) fprintf(stderr, "panelpage %x s%d\n", off, s);
                    char nm[96];
                    if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, "panelname %x %s\n", off, nm);
                    }
                    if (read_wstring(pid, panel + off, nm, sizeof(nm))) {
                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, "panelinline %x %s\n", off, nm);
                    }
                }
            }
        }
        {
            unsigned char mem[MAX_TABS][0x180];
            int have[MAX_TABS];
            memset(mem, 0, sizeof(mem));
            memset(have, 0, sizeof(have));
            for (int t = 0; t < index_count; t++) {
                if (heap_ptr(buttons[t]) && read_mem(pid, buttons[t], mem[t], 0x180)) have[t] = 1;
            }
            for (unsigned off = 0; off < 0x180; off++) {
                int best = 0;
                unsigned char mode = 0;
                for (int t = 0; t < index_count; t++) {
                    if (!have[t]) continue;
                    int n = 0;
                    for (int u = 0; u < index_count; u++) if (have[u] && mem[u][off] == mem[t][off]) n++;
                    if (n > best) { best = n; mode = mem[t][off]; }
                }
                int differ = 0;
                int who = -1;
                for (int t = 0; t < index_count; t++) {
                    if (have[t] && mem[t][off] != mode) { differ++; who = t; }
                }
                if (differ == 1) fprintf(stderr, "selbtn %s +%x %u vs %u\n", tabs[who].name, off, mem[who][off], mode);
            }
            unsigned char wmem[MAX_TABS][0x120];
            int whave[MAX_TABS];
            memset(wmem, 0, sizeof(wmem));
            memset(whave, 0, sizeof(whave));
            for (int t = 0; t < index_count; t++) {
                unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                if (heap_ptr(widget) && read_mem(pid, widget, wmem[t], 0x120)) whave[t] = 1;
            }
            for (unsigned off = 0; off < 0x120; off++) {
                int best = 0;
                unsigned char mode = 0;
                for (int t = 0; t < index_count; t++) {
                    if (!whave[t]) continue;
                    int n = 0;
                    for (int u = 0; u < index_count; u++) if (whave[u] && wmem[u][off] == wmem[t][off]) n++;
                    if (n > best) { best = n; mode = wmem[t][off]; }
                }
                int differ = 0;
                int who = -1;
                for (int t = 0; t < index_count; t++) {
                    if (whave[t] && wmem[t][off] != mode) { differ++; who = t; }
                }
                if (differ == 1) fprintf(stderr, "selwid %s +%x %u vs %u\n", tabs[who].name, off, wmem[who][off], mode);
            }
        }
        for (int s = 0; s < seen_count; s++) {
            if (read_u32(pid, seen_containers[s] + GRID_H_OFF) < 8) continue;
            fprintf(stderr, "btnlink s%d", s);
            for (int t = 0; t < index_count; t++) {
                unsigned long button = buttons[t];
                if (!heap_ptr(button)) continue;
                for (unsigned off = 0; off < 0x400; off += 8) {
                    unsigned long v = read_u64(pid, button + off);
                    if (v == seen_containers[s]) fprintf(stderr, " %s +%x", tabs[t].name, off);
                    if (!heap_ptr(v) || in_image(image, v)) continue;
                    for (unsigned o2 = 0; o2 < 0x200; o2 += 8) {
                        if (read_u64(pid, v + o2) == seen_containers[s]) fprintf(stderr, " %s +%x +%x", tabs[t].name, off, o2);
                    }
                }
            }
            fprintf(stderr, "\n");
        }
    }
    if (0 && index_count >= 8) {
        unsigned long needles[MAX_TABS];
        int nneedles = 0;
        for (int t = 0; t < index_count; t++) {
            unsigned long first = read_u64(pid, tabs[t].record);
            if (heap_ptr(first)) needles[nneedles++] = first;
        }
        fprintf(stderr, "nameptrs %d\n", nneedles);
        FILE *hf = fopen(path, "r");
        unsigned char *hb = malloc(1 << 20);
        char hl[1024];
        int hh = 0;
        while (hf && hb && hh < 40 && fgets(hl, sizeof(hl), hf)) {
            if (strstr(hl, "/") || strstr(hl, "[")) continue;
            unsigned long a = 0, baddr = 0;
            char perms[8];
            if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
            unsigned long size = baddr - a;
            if (size < 0x10000 || size > 0x40000000UL) continue;
            for (unsigned long off = 0; off < size && hh < 40; off += (1 << 20) - 8) {
                size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                if (!read_mem(pid, a + off, hb, chunk)) continue;
                for (size_t i = 0; i + 8 <= chunk && hh < 40; i += 8) {
                    unsigned long value = 0;
                    memcpy(&value, hb + i, 8);
                    int which = -1;
                    for (int n = 0; n < nneedles; n++) if (value == needles[n]) which = n;
                    if (which < 0) continue;
                    unsigned long at = a + off + i;
                    int in_record = 0;
                    for (int t = 0; t < index_count; t++) {
                        if (at >= tabs[t].record && at < tabs[t].record + SIDEBAR_STRIDE) in_record = 1;
                    }
                    if (in_record) continue;
                    hh++;
                    fprintf(stderr, "nameptrhold %d", which);
                    for (int d = -6; d <= 10; d++) {
                        char nm[96];
                        if (read_wstring(pid, at + d * 8, nm, sizeof(nm))) fprintf(stderr, " w%d:%s", d, nm);
                        unsigned long p = read_u64(pid, at + d * 8);
                        if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) fprintf(stderr, " p%d:%s", d, nm);
                    }
                    for (int d = -4; d <= 8; d++) {
                        unsigned long p = read_u64(pid, at + d * 8);
                        for (int s = 0; s < seen_count; s++) if (p == seen_containers[s]) fprintf(stderr, " page%d@%d", s, d);
                        if (!heap_ptr(p)) continue;
                        uint32_t gw = read_u32(pid, p + GRID_W_OFF);
                        uint32_t gh = read_u32(pid, p + GRID_H_OFF);
                        if (gw >= 5 && gw <= 24 && gh >= 2 && gh <= 24) fprintf(stderr, " g@%d %ux%u", d, gw, gh);
                    }
                    fprintf(stderr, "\n");
                }
            }
        }
        if (hf) fclose(hf);
        free(hb);
        fprintf(stderr, "nameptrholds %d\n", hh);
    }
    if (index_count >= 8) {
        FILE *gf = fopen(path, "r");
        unsigned char *gb = malloc(1 << 20);
        char gl[1024];
        int added = 0;
        while (gf && gb && fgets(gl, sizeof(gl), gf)) {
            if (strstr(gl, "/") || strstr(gl, "[")) continue;
            unsigned long a = 0, baddr = 0;
            char perms[8];
            if (sscanf(gl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
            unsigned long size = baddr - a;
            if (size < 0x10000 || size > 0x40000000UL) continue;
            for (unsigned long off = 0; off < size; off += (1 << 20) - 8) {
                size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                if (!read_mem(pid, a + off, gb, chunk)) continue;
                for (size_t i = 0; i + 8 <= chunk; i += 4) {
                    uint32_t gw = 0, gh = 0;
                    memcpy(&gw, gb + i, 4);
                    memcpy(&gh, gb + i + 4, 4);
                    if (gw != 12 || gh < 8 || gh > 12) continue;
                    unsigned long container = a + off + i - GRID_W_OFF;
                    if (!heap_ptr(read_u64(pid, container + MAP_OFF))) continue;
                    int known = 0;
                    for (int s = 0; s < seen_count; s++) if (seen_containers[s] == container) known = 1;
                    if (known) continue;
                    int probe_n = 0;
                    walk_inventory(pid, image, container, 0, items, &probe_n, MAX_ITEMS);
                    uint32_t stored = read_u32(pid, container + 0x190);
                    if (probe_n <= 0 || stored != (uint32_t)probe_n) continue;
                    if (seen_count >= 32) continue;
                    int slot = seen_count++;
                    seen_containers[slot] = container;
                    seen_view_at[slot] = container;
                    seen_views[slot] = 1;
                    added++;
                    fprintf(stderr, "found %ux%u items %d stored %u kind %u\n", gw, gh, probe_n, stored, read_u32(pid, container + 0x1e8));
                }
            }
        }
        if (gf) fclose(gf);
        free(gb);
        fprintf(stderr, "found extra %d\n", added);
        if (added > 0 || seen_count > 1) {
            FILE *nf = fopen(path, "r");
            unsigned char *nb = malloc(1 << 20);
            char nl[1024];
            int hits = 0;
            while (0 && nf && nb && hits < 30 && fgets(nl, sizeof(nl), nf)) {
                if (strstr(nl, "/") || strstr(nl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(nl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && hits < 30; off += (1 << 20) - 96) {
                    size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, nb, chunk)) continue;
                    for (int t = 0; t < index_count && hits < 30; t++) {
                        size_t len = strlen(tabs[t].name);
                        if (len < 3 || len > 24) continue;
                        unsigned char pat[48];
                        for (size_t c = 0; c < len; c++) {
                            pat[c * 2] = (unsigned char)tabs[t].name[c];
                            pat[c * 2 + 1] = 0;
                        }
                        unsigned char *p = nb;
                        while (hits < 30 && (p = memmem(p, nb + chunk - p, pat, len * 2)) != NULL) {
                            unsigned long addr = a + off + (unsigned long)(p - nb);
                            int sidebar = 0;
                            for (int u = 0; u < index_count; u++) {
                                if (addr >= tabs[u].record && addr < tabs[u].record + SIDEBAR_STRIDE) sidebar = 1;
                                unsigned long first = read_u64(pid, tabs[u].record);
                                if (heap_ptr(first) && addr >= first && addr < first + 64) sidebar = 1;
                            }
                            if (!sidebar) {
                                for (int d = -0x80; d <= 0x80; d += 8) {
                                    unsigned long v = read_u64(pid, addr + d);
                                    for (int s = 0; s < seen_count; s++) {
                                        if (v == seen_containers[s] && read_u32(pid, seen_containers[s] + GRID_H_OFF) >= 8) {
                                            fprintf(stderr, "nearname %s s%d d%d\n", tabs[t].name, s, d);
                                            hits++;
                                        }
                                    }
                                }
                            }
                            p += 2;
                        }
                    }
                }
            }
            if (nf) fclose(nf);
            free(nb);
            fprintf(stderr, "nearnames %d\n", hits);
            for (int s = 0; s < seen_count; s++) {
                unsigned long container = seen_containers[s];
                if (read_u32(pid, container + 0x190) == 0 || read_u32(pid, container + 0x190) > 200) continue;
                unsigned long item_ptrs[8];
                int nitem = 0;
                unsigned long sentinel = read_u64(pid, container + MAP_OFF);
                unsigned long root = heap_ptr(sentinel) ? read_u64(pid, sentinel + 8) : 0;
                unsigned long node = root;
                for (int guard = 0; guard < 256 && heap_ptr(node) && node != sentinel; guard++) {
                    unsigned long left = read_u64(pid, node);
                    if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                    node = left;
                }
                unsigned long visited[128];
                int seen_nodes = 0;
                while (heap_ptr(node) && node != sentinel && read_u8(pid, node + 0x19) == 0 && seen_nodes < 128 && nitem < 8) {
                    int dup = 0;
                    for (int z = 0; z < seen_nodes; z++) if (visited[z] == node) dup = 1;
                    if (dup) break;
                    visited[seen_nodes++] = node;
                    unsigned long value = read_u64(pid, node + 0x28);
                    unsigned long item_ptr = heap_ptr(value) ? read_u64(pid, value) : 0;
                    if (heap_ptr(item_ptr)) item_ptrs[nitem++] = item_ptr;
                    unsigned long right = read_u64(pid, node + 0x10);
                    if (heap_ptr(right) && right != sentinel && read_u8(pid, right + 0x19) == 0) {
                        node = right;
                        for (int guard = 0; guard < 64; guard++) {
                            unsigned long left = read_u64(pid, node);
                            if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                            node = left;
                        }
                        continue;
                    }
                    int climbed = 0;
                    for (;;) {
                        unsigned long parent = read_u64(pid, node + 8);
                        if (!heap_ptr(parent) || parent == sentinel) { climbed = 1; node = 0; break; }
                        if (read_u64(pid, parent + 0x10) == node) { node = parent; continue; }
                        node = parent;
                        break;
                    }
                    if (climbed) break;
                }
                fprintf(stderr, "itemshare s%d n %d kind %u", s, nitem, read_u32(pid, container + 0x1e8));
                if (nitem > 0) {
                    uint32_t keys[2] = {read_u32(pid, item_ptrs[0] + 0x38), read_u32(pid, item_ptrs[0] + 4)};
                    for (int k = 0; k < 2; k++) {
                        fprintf(stderr, " key %u", keys[k]);
                        for (int t = 0; t < index_count; t++) {
                            unsigned long roots[3] = {tabs[t].record, tabs[t].inv, tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0};
                            for (int r = 0; r < 3; r++) {
                                if (r == 0 && !tabs[t].record) continue;
                                if (r != 0 && !heap_ptr(roots[r])) continue;
                                unsigned span = r == 0 ? 0xB0 : 0x200;
                                for (unsigned o2 = 0; o2 < span; o2 += 4) {
                                    if (read_u32(pid, roots[r] + o2) == keys[k]) fprintf(stderr, " %s r%d +%x", tabs[t].name, r, o2);
                                }
                            }
                        }
                    }
                }
                if (nitem > 1) {
                    for (unsigned off = 0; off <= 0xC0; off += 4) {
                        uint32_t first = read_u32(pid, item_ptrs[0] + off);
                        int same = 1;
                        for (int k = 1; k < nitem; k++) if (read_u32(pid, item_ptrs[k] + off) != first) same = 0;
                        if (!same || first < 16 || first > 1000000) continue;
                        fprintf(stderr, " %x:%u", off, first);
                    }
                }
                fprintf(stderr, "\n");
            }
            for (int s = 0; s < seen_count; s++) {
                if (read_u32(pid, seen_containers[s] + GRID_H_OFF) < 8) continue;
                unsigned long container = seen_containers[s];
                FILE *vf = fopen(path, "r");
                unsigned char *vb = malloc(1 << 20);
                char vl[1024];
                int views = 0;
                unsigned long view = 0;
                while (vf && vb && views < 4 && fgets(vl, sizeof(vl), vf)) {
                    if (strstr(vl, "/") || strstr(vl, "[")) continue;
                    unsigned long a = 0, baddr = 0;
                    char perms[8];
                    if (sscanf(vl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                    if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                    unsigned long size = baddr - a;
                    if (size < 0x10000 || size > 0x40000000UL) continue;
                    for (unsigned long off = 0; off < size && views < 4; off += (1 << 20) - 8) {
                        size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                        if (!read_mem(pid, a + off, vb, chunk)) continue;
                        for (size_t i = 0; i + 8 <= chunk && views < 4; i += 8) {
                            unsigned long value = 0;
                            memcpy(&value, vb + i, 8);
                            if (value != container) continue;
                            unsigned long at = a + off + i;
                            if (at < VIEW_CONTAINER_OFF) continue;
                            unsigned long cand = at - VIEW_CONTAINER_OFF;
                            if (read_u64(pid, cand) != image + ITEM_VIEW_RVA) continue;
                            views++;
                            view = cand;
                        }
                    }
                }
                if (vf) fclose(vf);
                free(vb);
                fprintf(stderr, "pageviews s%d %d\n", s, views);
                if (view) {
                    fprintf(stderr, "viewtab s%d", s);
                    unsigned long roots[12];
                    int nroots = 0;
                    roots[nroots++] = view;
                    for (unsigned off = 0; off <= 0x300 && nroots < 12; off += 8) {
                        unsigned long child = read_u64(pid, view + off);
                        if (!heap_ptr(child) || in_image(image, child)) continue;
                        unsigned long vt = read_u64(pid, child);
                        if (vt < image || vt >= image + IMAGE_SIZE) continue;
                        roots[nroots++] = child;
                    }
                    for (int r = 0; r < nroots; r++) {
                        for (unsigned off = 0; off <= 0x300; off += 8) {
                            unsigned long p = read_u64(pid, roots[r] + off);
                            for (int t = 0; t < index_count; t++) {
                                unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                                unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                                if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s r%d +%x", tabs[t].name, r, off);
                                if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s r%d +%x", tabs[t].name, r, off);
                                if (widget && p == widget) fprintf(stderr, " wid %s r%d +%x", tabs[t].name, r, off);
                                if (button && p == button) fprintf(stderr, " btn %s r%d +%x vt %d", tabs[t].name, r, off, in_image(image, read_u64(pid, button)));
                            }
                        }
                    }
                    fprintf(stderr, "\n");
                }
                if (read_u32(pid, container + 0x190) > 0 && read_u32(pid, container + 0x190) < 200) {
                    fprintf(stderr, "invdeep s%d", s);
                    for (int t = 0; t < index_count; t++) {
                        if (!heap_ptr(tabs[t].inv)) continue;
                        unsigned long queue[64];
                        int depthq[64];
                        unsigned long seenq[64];
                        int qh = 0, qt = 0, ns = 0;
                        queue[qt] = tabs[t].inv;
                        depthq[qt++] = 0;
                        int hit = 0;
                        while (qh < qt && ns < 48 && !hit) {
                            unsigned long cur = queue[qh];
                            int d = depthq[qh++];
                            int already = 0;
                            for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                            if (already) continue;
                            seenq[ns++] = cur;
                            if (cur == container || cur == view) {
                                fprintf(stderr, " %s d%d", tabs[t].name, d);
                                hit = 1;
                                break;
                            }
                            if (d >= 3) continue;
                            for (unsigned off = 0; off <= 0x200; off += 8) {
                                unsigned long next = read_u64(pid, cur + off);
                                if (next == container || (view && next == view)) {
                                    fprintf(stderr, " %s d%d +%x", tabs[t].name, d, off);
                                    hit = 1;
                                    break;
                                }
                                if (!heap_ptr(next) || in_image(image, next) || qt >= 64) continue;
                                queue[qt] = next;
                                depthq[qt++] = d + 1;
                            }
                        }
                    }
                    fprintf(stderr, "\n");
                }
                if (read_u32(pid, container + 0x190) > 0 && read_u32(pid, container + 0x190) < 200) {
                    unsigned long queue[96];
                    int depthq[96];
                    unsigned long seenq[96];
                    int qh = 0, qt = 0, ns = 0;
                    queue[qt] = container;
                    depthq[qt++] = 0;
                    fprintf(stderr, "boxdeep s%d", s);
                    while (qh < qt && ns < 80) {
                        unsigned long cur = queue[qh];
                        int d = depthq[qh++];
                        int already = 0;
                        for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                        if (already) continue;
                        seenq[ns++] = cur;
                        char nm[96];
                        if (read_wstring(pid, cur, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " %s d%d", nm, d);
                        }
                        for (int t = 0; t < index_count; t++) {
                            if (tabs[t].inv && cur == tabs[t].inv) fprintf(stderr, " inv %s d%d", tabs[t].name, d);
                            if (tabs[t].record && cur == tabs[t].record) fprintf(stderr, " rec %s d%d", tabs[t].name, d);
                        }
                        if (d >= 3) continue;
                        for (unsigned off = 0; off <= 0x200; off += 8) {
                            unsigned long next = read_u64(pid, cur + off);
                            if (!heap_ptr(next) || in_image(image, next) || qt >= 96) continue;
                            queue[qt] = next;
                            depthq[qt++] = d + 1;
                        }
                    }
                    fprintf(stderr, "\n");
                }
                if (view) {
                    FILE *hf = fopen(path, "r");
                    unsigned char *hb = malloc(1 << 20);
                    char hl[1024];
                    int hh = 0;
                    int ch = 0;
                    while (hf && hb && hh < 6 && fgets(hl, sizeof(hl), hf)) {
                        if (strstr(hl, "/") || strstr(hl, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && hh < 6; off += (1 << 20) - 8) {
                            size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, hb, chunk)) continue;
                            for (size_t i = 0; i + 8 <= chunk && hh < 6; i += 4) {
                                unsigned long value = 0;
                                memcpy(&value, hb + i, 8);
                                if (value == container) ch++;
                                if (value != view && value != view - 8 && value != view - 0x10 && value != view - 0x18 && value != view - 0x20) continue;
                                unsigned long at = a + off + i;
                                if (at >= view && at < view + 0x310) continue;
                                hh++;
                                fprintf(stderr, "viewhold s%d", s);
                                for (int d = -4; d <= 8; d++) {
                                    unsigned long p = read_u64(pid, at + d * 8);
                                    if (!heap_ptr(p)) continue;
                                    if (read_u64(pid, p) == image + ITEM_VIEW_RVA) fprintf(stderr, " view@%d", d);
                                }
                                fprintf(stderr, "\n");
                            }
                        }
                    }
                    if (hf) fclose(hf);
                    free(hb);
                    fprintf(stderr, "viewholds s%d %d viewok %d containerholds %d\n", s, hh, read_u64(pid, view) == image + ITEM_VIEW_RVA && read_u64(pid, view + VIEW_CONTAINER_OFF) == container, ch);
                    {
                        unsigned long start = view;
                        int back = 0;
                        for (; back < 64; back++) {
                            unsigned long prev = start - 0x310;
                            if (read_u64(pid, prev) != image + ITEM_VIEW_RVA) break;
                            start = prev;
                        }
                        fprintf(stderr, "viewcluster s%d back %d", s, back);
                        for (unsigned delta = 0x40; delta <= 0x8000; delta += 8) {
                            if (read_u64(pid, view - delta) != image + ITEM_VIEW_RVA) continue;
                            unsigned long other = read_u64(pid, view - delta + VIEW_CONTAINER_OFF);
                            if (other != container) continue;
                            fprintf(stderr, " prevsame %x", delta);
                            break;
                        }
                        for (unsigned delta = 0x40; delta <= 0x8000; delta += 8) {
                            if (read_u64(pid, view + delta) != image + ITEM_VIEW_RVA) continue;
                            unsigned long other = read_u64(pid, view + delta + VIEW_CONTAINER_OFF);
                            if (other != container) continue;
                            fprintf(stderr, " nextsame %x", delta);
                            break;
                        }
                        fprintf(stderr, "\n");
                        unsigned long pool = view;
                        for (int step = 0; step < 32; step++) {
                            unsigned long found_prev = 0;
                            for (unsigned delta = 0x40; delta <= 0x2000; delta += 8) {
                                if (read_u64(pid, pool - delta) != image + ITEM_VIEW_RVA) continue;
                                if (read_u64(pid, pool - delta + VIEW_CONTAINER_OFF) != container) continue;
                                found_prev = pool - delta;
                                break;
                            }
                            if (!found_prev) break;
                            pool = found_prev;
                        }
                        FILE *cf = fopen(path, "r");
                        unsigned char *cb = malloc(1 << 20);
                        char cl[1024];
                        int chits = 0;
                        while (cf && cb && chits < 6 && fgets(cl, sizeof(cl), cf)) {
                            unsigned long a = 0, baddr = 0;
                            char perms[8];
                            if (sscanf(cl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                            if (perms[0] != 'r' || perms[1] != 'w' || baddr <= a) continue;
                            unsigned long size = baddr - a;
                            if (size < 0x1000 || size > 0x40000000UL) continue;
                            for (unsigned long off = 0; off < size && chits < 6; off += (1 << 20) - 8) {
                                size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                                if (!read_mem(pid, a + off, cb, chunk)) continue;
                                for (size_t i = 0; i + 8 <= chunk && chits < 6; i += 8) {
                                    unsigned long value = 0;
                                    memcpy(&value, cb + i, 8);
                                    if (value != start && value != view && value != pool) continue;
                                    unsigned long at = a + off + i;
                                    if (at >= view - 0x4000 && at < view + 0x4000) continue;
                                    chits++;
                                    fprintf(stderr, "clusterhold s%d", s);
                                    for (unsigned b = 0; b <= 0x80; b += 8) {
                                        unsigned long vt = read_u64(pid, at - b);
                                        if (vt < image || vt >= image + IMAGE_SIZE) continue;
                                        fprintf(stderr, " vt-%x/%lx", b, vt - image);
                                        unsigned long obj = at - b;
                                        for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                                            unsigned long q = read_u64(pid, obj + o2);
                                            for (int t = 0; t < index_count; t++) {
                                                if (tabs[t].inv && q == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                                if (tabs[t].record && q == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                            }
                                            char nm[96];
                                            if (heap_ptr(q) && read_wstring(pid, q, nm, sizeof(nm))) {
                                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", nm);
                                            }
                                        }
                                        break;
                                    }
                                    fprintf(stderr, "\n");
                                }
                            }
                        }
                        if (cf) fclose(cf);
                        free(cb);
                        fprintf(stderr, "clusterholds s%d %d\n", s, chits);
                    }
                }
                if (view) {
                    fprintf(stderr, "viewparent s%d", s);
                    {
                        FILE *hf = fopen(path, "r");
                        unsigned char *hb = malloc(1 << 20);
                        char hl[1024];
                        int hh = 0;
                        while (hf && hb && hh < 8 && fgets(hl, sizeof(hl), hf)) {
                            unsigned long a = 0, baddr = 0;
                            char perms[8];
                            if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                            if (perms[0] != 'r' || perms[1] != 'w' || baddr <= a) continue;
                            unsigned long size = baddr - a;
                            if (size < 0x10000 || size > 0x40000000UL) continue;
                            for (unsigned long off = 0; off < size && hh < 8; off += (1 << 20) - 8) {
                                size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                                if (!read_mem(pid, a + off, hb, chunk)) continue;
                                for (size_t i = 0; i + 8 <= chunk && hh < 8; i += 8) {
                                    unsigned long value = 0;
                                    memcpy(&value, hb + i, 8);
                                    if (value != view) continue;
                                    unsigned long at = a + off + i;
                                    if (at >= view && at < view + 0x310) continue;
                                    hh++;
                                    fprintf(stderr, " hold");
                                    for (unsigned back = 0; back <= 0x80; back += 8) {
                                        unsigned long vt = read_u64(pid, at - back);
                                        if (vt < image || vt >= image + IMAGE_SIZE) continue;
                                        fprintf(stderr, " vt-%x/%lx", back, vt - image);
                                        unsigned long obj = at - back;
                                        for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                                            unsigned long q = read_u64(pid, obj + o2);
                                            for (int t = 0; t < index_count; t++) {
                                                if (tabs[t].inv && q == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                                if (tabs[t].record && q == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                            }
                                            char nm[96];
                                            if (heap_ptr(q) && read_wstring(pid, q, nm, sizeof(nm))) {
                                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", nm);
                                            }
                                        }
                                        break;
                                    }
                                }
                            }
                        }
                        if (hf) fclose(hf);
                        free(hb);
                        fprintf(stderr, " holds %d", hh);
                    }
                    for (unsigned off = 0; off <= 0x300; off += 8) {
                        unsigned long p = read_u64(pid, view + off);
                        if (!heap_ptr(p) || in_image(image, p)) continue;
                        int back = 0;
                        for (unsigned o2 = 0; o2 <= 0x200; o2 += 8) {
                            if (read_u64(pid, p + o2) == view) { back = 1; break; }
                        }
                        if (!back) continue;
                        fprintf(stderr, " +%x", off);
                        for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                            unsigned long q = read_u64(pid, p + o2);
                            for (int t = 0; t < index_count; t++) {
                                if (tabs[t].inv && q == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                if (tabs[t].record && q == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                            }
                            char nm[96];
                            if (heap_ptr(q) && read_wstring(pid, q, nm, sizeof(nm))) {
                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", nm);
                            }
                        }
                        for (unsigned o2 = 0; o2 <= 0x180; o2 += 4) {
                            uint32_t v = read_u32(pid, p + o2);
                            if (v > 0 && v < 14) fprintf(stderr, " %x:%u", o2, v);
                        }
                    }
                    fprintf(stderr, "\n");
                    if (view) {
                        fprintf(stderr, "viewid s%d", s);
                        for (unsigned off = 0; off <= 0x300; off += 4) {
                            uint32_t id = read_u32(pid, view + off);
                            if (id < 16 || id > 100000) continue;
                            int owners = 0;
                            int owner = -1;
                            for (int t = 0; t < index_count; t++) {
                                int hit = 0;
                                unsigned long roots[4] = {tabs[t].record, tabs[t].inv, tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0, tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0};
                                for (int r = 0; r < 4; r++) {
                                    if (r == 0 && !tabs[t].record) continue;
                                    if (r != 0 && !heap_ptr(roots[r])) continue;
                                    unsigned span = r == 0 ? 0xB0 : 0x180;
                                    for (unsigned o2 = 0; o2 < span; o2 += 4) if (read_u32(pid, roots[r] + o2) == id) hit = 1;
                                }
                                if (hit) { owners++; owner = t; }
                            }
                            if (owners == 1) {
                                fprintf(stderr, " %x:%u %s", off, id, tabs[owner].name);
                                unsigned long roots[4] = {tabs[owner].record, tabs[owner].inv, tabs[owner].record ? read_u64(pid, tabs[owner].record + 0x20) : 0, tabs[owner].record ? read_u64(pid, tabs[owner].record + 0xA8) : 0};
                                for (int r = 0; r < 4; r++) {
                                    if (r == 0 && !tabs[owner].record) continue;
                                    if (r != 0 && !heap_ptr(roots[r])) continue;
                                    unsigned span = r == 0 ? 0xB0 : 0x180;
                                    for (unsigned o2 = 0; o2 < span; o2 += 4) if (read_u32(pid, roots[r] + o2) == id) fprintf(stderr, "@r%d+%x", r, o2);
                                }
                            }
                        }
                        fprintf(stderr, "\n");
                    }
                }
                if (view) {
                    unsigned long queue[160];
                    int depthq[160];
                    int fromq[160];
                    unsigned fromoff[160];
                    unsigned long seenq[160];
                    int qh = 0, qt = 0, ns = 0;
                    queue[qt] = view;
                    depthq[qt] = 0;
                    fromq[qt] = -1;
                    fromoff[qt] = 0;
                    qt++;
                    while (qh < qt && ns < 140) {
                        unsigned long cur = queue[qh];
                        int d = depthq[qh];
                        int self = qh;
                        qh++;
                        int already = 0;
                        for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                        if (already) continue;
                        seenq[ns++] = cur;
                        for (int t = 0; t < index_count; t++) {
                            if ((tabs[t].inv && cur == tabs[t].inv) || (tabs[t].record && cur == tabs[t].record)) {
                                fprintf(stderr, "invpath s%d %s", s, tabs[t].name);
                                int node = self;
                                int guard = 0;
                                while (node >= 0 && guard++ < 8) {
                                    fprintf(stderr, " +%x", fromoff[node]);
                                    node = fromq[node];
                                }
                                fprintf(stderr, "\n");
                            }
                        }
                        if (d >= 5) continue;
                        for (unsigned off = 0; off <= 0x200; off += 8) {
                            unsigned long next = read_u64(pid, cur + off);
                            if (!heap_ptr(next) || in_image(image, next) || qt >= 160) continue;
                            queue[qt] = next;
                            depthq[qt] = d + 1;
                            fromq[qt] = self;
                            fromoff[qt] = off;
                            qt++;
                        }
                    }
                }
                if (view) {
                    unsigned long queue[128];
                    int depthq[128];
                    unsigned long seenq[128];
                    int qh = 0, qt = 0, ns = 0;
                    int hits[MAX_TABS];
                    memset(hits, 0, sizeof(hits));
                    queue[qt] = view;
                    depthq[qt++] = 0;
                    while (qh < qt && ns < 120) {
                        unsigned long cur = queue[qh];
                        int d = depthq[qh++];
                        int already = 0;
                        for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                        if (already) continue;
                        seenq[ns++] = cur;
                        for (int t = 0; t < index_count; t++) {
                            if (tabs[t].inv && cur == tabs[t].inv) hits[t]++;
                            if (tabs[t].record && cur == tabs[t].record) hits[t]++;
                        }
                        if (d >= 5) continue;
                        for (unsigned off = 0; off <= 0x200; off += 8) {
                            unsigned long next = read_u64(pid, cur + off);
                            if (!heap_ptr(next) || in_image(image, next) || qt >= 128) continue;
                            unsigned long vt = read_u64(pid, next);
                            int known = 0;
                            for (int t = 0; t < index_count; t++) if (next == tabs[t].inv || next == tabs[t].record) known = 1;
                            if (!known && (vt < image || vt >= image + IMAGE_SIZE)) continue;
                            queue[qt] = next;
                            depthq[qt++] = d + 1;
                        }
                    }
                    fprintf(stderr, "invhit s%d %ux%u items %u", s, read_u32(pid, container + GRID_W_OFF), read_u32(pid, container + GRID_H_OFF), read_u32(pid, container + 0x190));
                    for (int t = 0; t < index_count; t++) if (hits[t]) fprintf(stderr, " %s:%d", tabs[t].name, hits[t]);
                    fprintf(stderr, "\n");
                }
                if (views == 0 && read_u32(pid, container + 0x190) > 0 && read_u32(pid, container + 0x190) < 200) {
                    unsigned long owners[8];
                    int nowners = 0;
                    FILE *hf = fopen(path, "r");
                    unsigned char *hb = malloc(1 << 20);
                    char hl[1024];
                    while (hf && hb && nowners < 8 && fgets(hl, sizeof(hl), hf)) {
                        if (strstr(hl, "/") || strstr(hl, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && nowners < 8; off += (1 << 20) - 8) {
                            size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, hb, chunk)) continue;
                            for (size_t i = 0; i + 8 <= chunk && nowners < 8; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, hb + i, 8);
                                if (value != container) continue;
                                unsigned long at = a + off + i;
                                if (at >= container && at < container + 0x200) continue;
                                for (unsigned back = 0; back <= 0x80; back += 8) {
                                    unsigned long vt = read_u64(pid, at - back);
                                    if (vt >= image && vt < image + IMAGE_SIZE) {
                                        owners[nowners++] = at - back;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    if (hf) fclose(hf);
                    free(hb);
                    fprintf(stderr, "holdname s%d n %d", s, nowners);
                    for (int o = 0; o < nowners; o++) {
                        unsigned long queue[80];
                        int depthq[80];
                        unsigned long seenq[80];
                        int qh = 0, qt = 0, ns = 0;
                        queue[qt] = owners[o];
                        depthq[qt++] = 0;
                        while (qh < qt && ns < 60) {
                            unsigned long cur = queue[qh];
                            int d = depthq[qh++];
                            int already = 0;
                            for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                            if (already) continue;
                            seenq[ns++] = cur;
                            char nm[96];
                            if (read_wstring(pid, cur, nm, sizeof(nm))) {
                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " %s d%d", nm, d);
                            }
                            for (unsigned off = 0; off <= 0xC0; off += 8) {
                                unsigned long p = read_u64(pid, cur + off);
                                if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                                    for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " %s d%d", nm, d);
                                }
                                for (int t = 0; t < index_count; t++) {
                                    if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s d%d", tabs[t].name, d);
                                    if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s d%d", tabs[t].name, d);
                                }
                            }
                            if (d >= 4) continue;
                            for (unsigned off = 0; off <= 0x100; off += 8) {
                                unsigned long next = read_u64(pid, cur + off);
                                if (!heap_ptr(next) || in_image(image, next) || qt >= 80) continue;
                                unsigned long vt = read_u64(pid, next);
                                if (vt < image || vt >= image + IMAGE_SIZE) continue;
                                queue[qt] = next;
                                depthq[qt++] = d + 1;
                            }
                        }
                    }
                    fprintf(stderr, "\n");
                }
                if (view) {
                    fprintf(stderr, "viewfields s%d", s);
                    for (unsigned off = 0; off <= 0x300; off += 4) {
                        uint32_t v = read_u32(pid, view + off);
                        if (v > 0 && v < 14) fprintf(stderr, " %x:%u", off, v);
                    }
                    fprintf(stderr, "\n");
                    for (unsigned off = 0; off <= 0x300; off += 8) {
                        unsigned long p = read_u64(pid, view + off);
                        if (!heap_ptr(p) || in_image(image, p)) continue;
                        unsigned long vt = read_u64(pid, p);
                        if (vt < image || vt >= image + IMAGE_SIZE) continue;
                        fprintf(stderr, "viewchild s%d +%x", s, off);
                        for (unsigned o2 = 0; o2 <= 0x80; o2 += 4) {
                            uint32_t v = read_u32(pid, p + o2);
                            if (v > 0 && v < 14) fprintf(stderr, " %x:%u", o2, v);
                        }
                        char nm[96];
                        if (read_wstring(pid, p, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", nm);
                        }
                        fprintf(stderr, "\n");
                    }
                }
                if (read_u32(pid, container + 0x190) > 0 && read_u32(pid, container + 0x190) < 200) {
                    unsigned long owners[12];
                    int nowners = 0;
                    FILE *hf = fopen(path, "r");
                    unsigned char *hb = malloc(1 << 20);
                    char hl[1024];
                    while (hf && hb && nowners < 12 && fgets(hl, sizeof(hl), hf)) {
                        if (strstr(hl, "/") || strstr(hl, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && nowners < 12; off += (1 << 20) - 8) {
                            size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, hb, chunk)) continue;
                            for (size_t i = 0; i + 8 <= chunk && nowners < 12; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, hb + i, 8);
                                if (value != container) continue;
                                unsigned long at = a + off + i;
                                if (at >= container && at < container + 0x200) continue;
                                for (unsigned back = 0; back <= 0x80; back += 8) {
                                    unsigned long vt = read_u64(pid, at - back);
                                    if (vt >= image && vt < image + IMAGE_SIZE) {
                                        owners[nowners++] = at - back;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    if (hf) fclose(hf);
                    fprintf(stderr, "ownerarr s%d n %d\n", s, nowners);
                    FILE *pf = fopen(path, "r");
                    char pl[1024];
                    int ph = 0;
                    while (pf && hb && ph < 16 && fgets(pl, sizeof(pl), pf)) {
                        if (strstr(pl, "/") || strstr(pl, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(pl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && ph < 16; off += (1 << 20) - 8) {
                            size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, hb, chunk)) continue;
                            for (size_t i = 0; i + 8 <= chunk && ph < 16; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, hb + i, 8);
                                int which = -1;
                                for (int o = 0; o < nowners; o++) if (value == owners[o]) which = o;
                                if (which < 0) continue;
                                unsigned long at = a + off + i;
                                unsigned long vt = read_u64(pid, owners[which]);
                                int same = 0;
                                int idx = 0;
                                unsigned long start = at;
                                for (int back = 0; back < 20; back++) {
                                    unsigned long prev = read_u64(pid, start - 8);
                                    if (!heap_ptr(prev)) break;
                                    unsigned long pvt = read_u64(pid, prev);
                                    if (pvt != vt && prev != 0) break;
                                    start -= 8;
                                    idx++;
                                }
                                for (int d = -2; d <= 16; d++) {
                                    unsigned long p = read_u64(pid, at + d * 8);
                                    if (!heap_ptr(p)) continue;
                                    if (read_u64(pid, p) == vt) same++;
                                }
                                if (same < 2) continue;
                                ph++;
                                fprintf(stderr, "ownerlist s%d o%d idx %d same %d vt %lx", s, which, idx, same, vt >= image && vt < image + IMAGE_SIZE ? vt - image : 0);
                                for (int d = 0; d < 16; d++) {
                                    unsigned long p = read_u64(pid, start + (unsigned)d * 8);
                                    if (!heap_ptr(p)) { fprintf(stderr, " %d:0", d); continue; }
                                    fprintf(stderr, " %d", d);
                                    for (unsigned o2 = 0; o2 <= 0x180; o2 += 8) {
                                        unsigned long q = read_u64(pid, p + o2);
                                        uint32_t gw = heap_ptr(q) ? read_u32(pid, q + GRID_W_OFF) : 0;
                                        uint32_t gh = heap_ptr(q) ? read_u32(pid, q + GRID_H_OFF) : 0;
                                        if (gw == 12 && gh >= 5 && gh <= 16) fprintf(stderr, ":%ux%u/%u", gw, gh, read_u32(pid, q + 0x190));
                                        for (int u = 0; u < seen_count; u++) if (q == seen_containers[u]) fprintf(stderr, ":s%d", u);
                                    }
                                }
                                fprintf(stderr, "\n");
                            }
                        }
                    }
                    if (pf) fclose(pf);
                    free(hb);
                    fprintf(stderr, "ownerlists s%d %d\n", s, ph);
                }
                if (read_u32(pid, container + 0x190) > 0) {
                    fprintf(stderr, "pagesmall s%d %ux%u kind %u", s, read_u32(pid, container + GRID_W_OFF), read_u32(pid, container + GRID_H_OFF), read_u32(pid, container + 0x1e8));
                    for (unsigned off = 0; off <= 0x1F0; off += 4) {
                        uint32_t v = read_u32(pid, container + off);
                        if (v < 14) fprintf(stderr, " %x:%u", off, v);
                    }
                    fprintf(stderr, "\n");
                }
                if (read_u32(pid, container + 0x190) > 0) {
                    fprintf(stderr, "boxname s%d", s);
                    unsigned char blob[0x400];
                    if (read_mem(pid, container, blob, sizeof(blob))) {
                        for (int t = 0; t < index_count; t++) {
                            size_t len = strlen(tabs[t].name);
                            unsigned char pat[48];
                            for (size_t c = 0; c < len; c++) {
                                pat[c * 2] = (unsigned char)tabs[t].name[c];
                                pat[c * 2 + 1] = 0;
                            }
                            if (memmem(blob, sizeof(blob), pat, len * 2)) fprintf(stderr, " %s", tabs[t].name);
                        }
                    }
                    for (unsigned off = 0; off <= 0x200; off += 8) {
                        unsigned long child = read_u64(pid, container + off);
                        if (!heap_ptr(child) || in_image(image, child)) continue;
                        unsigned char cblob[0x200];
                        if (!read_mem(pid, child, cblob, sizeof(cblob))) continue;
                        for (int t = 0; t < index_count; t++) {
                            size_t len = strlen(tabs[t].name);
                            unsigned char pat[48];
                            for (size_t c = 0; c < len; c++) {
                                pat[c * 2] = (unsigned char)tabs[t].name[c];
                                pat[c * 2 + 1] = 0;
                            }
                            if (memmem(cblob, sizeof(cblob), pat, len * 2)) fprintf(stderr, " %s+%x", tabs[t].name, off);
                        }
                    }
                    fprintf(stderr, "\n");
                }
                if (view && read_u32(pid, container + 0x190) > 0) {
                    unsigned long queue[128];
                    int depthq[128];
                    unsigned long seenq[128];
                    int qh = 0, qt = 0, ns = 0;
                    queue[qt] = view;
                    depthq[qt++] = 0;
                    fprintf(stderr, "rawname s%d", s);
                    while (qh < qt && ns < 100) {
                        unsigned long cur = queue[qh];
                        int d = depthq[qh++];
                        int already = 0;
                        for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                        if (already) continue;
                        seenq[ns++] = cur;
                        unsigned char blob[0x200];
                        if (read_mem(pid, cur, blob, sizeof(blob))) {
                            for (int t = 0; t < index_count; t++) {
                                size_t len = strlen(tabs[t].name);
                                if (len < 3) continue;
                                unsigned char pat[48];
                                for (size_t c = 0; c < len; c++) {
                                    pat[c * 2] = (unsigned char)tabs[t].name[c];
                                    pat[c * 2 + 1] = 0;
                                }
                                unsigned char *hit = memmem(blob, sizeof(blob), pat, len * 2);
                                if (!hit) continue;
                                size_t at = (size_t)(hit - blob);
                                int before_ok = at < 2 || blob[at - 2] == 0;
                                int after_ok = at + len * 2 + 1 < sizeof(blob) && blob[at + len * 2] == 0 && blob[at + len * 2 + 1] == 0;
                                if (before_ok && after_ok) fprintf(stderr, " %s d%d", tabs[t].name, d);
                            }
                        }
                        if (d >= 4) continue;
                        for (unsigned off = 0; off <= 0x180; off += 8) {
                            unsigned long next = read_u64(pid, cur + off);
                            if (!heap_ptr(next) || in_image(image, next) || qt >= 128) continue;
                            queue[qt] = next;
                            depthq[qt++] = d + 1;
                        }
                    }
                    fprintf(stderr, "\n");
                }
                if (read_u32(pid, container + 0x190) > 0 && views == 0) {
                    FILE *hf = fopen(path, "r");
                    unsigned char *hb = malloc(1 << 20);
                    char hl[1024];
                    int hh = 0;
                    fprintf(stderr, "holdwalk s%d", s);
                    while (hf && hb && hh < 12 && fgets(hl, sizeof(hl), hf)) {
                        if (strstr(hl, "/") || strstr(hl, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && hh < 12; off += (1 << 20) - 8) {
                            size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, hb, chunk)) continue;
                            for (size_t i = 0; i + 8 <= chunk && hh < 12; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, hb + i, 8);
                                if (value != container) continue;
                                unsigned long at = a + off + i;
                                if (at >= container && at < container + 0x200) continue;
                                hh++;
                                for (int d = -0x100; d <= 0x100; d += 8) {
                                    unsigned long p = read_u64(pid, at + d);
                                    char nm[96];
                                    if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", nm);
                                    }
                                    if (read_wstring(pid, at + d, nm, sizeof(nm))) {
                                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " inline %s", nm);
                                    }
                                    for (int t = 0; t < index_count; t++) {
                                        if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                        if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                        unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                                        if (widget && p == widget) fprintf(stderr, " wid %s", tabs[t].name);
                                        unsigned long first = read_u64(pid, tabs[t].record);
                                        if (heap_ptr(first) && p == first) fprintf(stderr, " nameptr %s", tabs[t].name);
                                    }
                                }
                            }
                        }
                    }
                    if (hf) fclose(hf);
                    free(hb);
                    fprintf(stderr, " holders %d\n", hh);
                    {
                        unsigned long owners[16];
                        int nowners = 0;
                        FILE *of = fopen(path, "r");
                        unsigned char *ob = malloc(1 << 20);
                        char ol[1024];
                        while (of && ob && nowners < 16 && fgets(ol, sizeof(ol), of)) {
                            if (strstr(ol, "/") || strstr(ol, "[")) continue;
                            unsigned long a = 0, baddr = 0;
                            char perms[8];
                            if (sscanf(ol, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                            unsigned long size = baddr - a;
                            if (size < 0x10000 || size > 0x40000000UL) continue;
                            for (unsigned long off = 0; off < size && nowners < 16; off += (1 << 20) - 8) {
                                size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                                if (!read_mem(pid, a + off, ob, chunk)) continue;
                                for (size_t i = 0; i + 8 <= chunk && nowners < 16; i += 8) {
                                    unsigned long value = 0;
                                    memcpy(&value, ob + i, 8);
                                    if (value != container) continue;
                                    unsigned long at = a + off + i;
                                    if (at >= container && at < container + 0x200) continue;
                                    for (unsigned back = 0; back <= 0x80; back += 8) {
                                        unsigned long vt = read_u64(pid, at - back);
                                        if (vt >= image && vt < image + IMAGE_SIZE) {
                                            owners[nowners++] = at - back;
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                        if (of) fclose(of);
                        free(ob);
                        fprintf(stderr, "ownlink s%d n %d", s, nowners);
                        for (int t = 0; t < index_count; t++) {
                            unsigned long roots[4] = {
                                tabs[t].record,
                                tabs[t].inv,
                                tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0,
                                tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0
                            };
                            for (int r = 0; r < 4; r++) {
                                if (r == 0 && !tabs[t].record) continue;
                                if (r != 0 && !heap_ptr(roots[r])) continue;
                                unsigned span = r == 0 ? 0xB0 : 0x400;
                                for (unsigned off = 0; off < span; off += 8) {
                                    unsigned long v = read_u64(pid, roots[r] + off);
                                    for (int o = 0; o < nowners; o++) if (v == owners[o]) fprintf(stderr, " %s r%d +%x", tabs[t].name, r, off);
                                    if (!heap_ptr(v) || in_image(image, v)) continue;
                                    for (unsigned o2 = 0; o2 < 0x180; o2 += 8) {
                                        unsigned long w = read_u64(pid, v + o2);
                                        for (int o = 0; o < nowners; o++) if (w == owners[o]) fprintf(stderr, " %s r%d +%x +%x", tabs[t].name, r, off, o2);
                                    }
                                }
                            }
                        }
                        fprintf(stderr, "\n");
                    }
                }
                if (read_u32(pid, container + 0x190) > 0) {
                    fprintf(stderr, "idmatch s%d", s);
                    for (unsigned off = 0; off <= 0x1F0; off += 4) {
                        uint32_t id = read_u32(pid, container + off);
                        if (id < 16 || id == 957 || id == 958 || id > 1000000) continue;
                        int owners = 0;
                        int owner = -1;
                        unsigned owner_off = 0;
                        int owner_root = -1;
                        for (int t = 0; t < index_count; t++) {
                            unsigned long roots[3] = {tabs[t].record, tabs[t].inv, tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0};
                            int hit = 0;
                            for (int r = 0; r < 3; r++) {
                                if (r == 0 && !tabs[t].record) continue;
                                if (r != 0 && !heap_ptr(roots[r])) continue;
                                unsigned span = r == 0 ? 0xB0 : 0x300;
                                for (unsigned o2 = 0; o2 < span; o2 += 4) {
                                    if (read_u32(pid, roots[r] + o2) == id) {
                                        hit = 1;
                                        owner_off = o2;
                                        owner_root = r;
                                    }
                                }
                            }
                            if (hit) { owners++; owner = t; }
                        }
                        if (owners == 1) fprintf(stderr, " %x:%u %s r%d +%x", off, id, tabs[owner].name, owner_root, owner_off);
                    }
                    fprintf(stderr, "\n");
                }
                if (!view) continue;
                unsigned long queue[160];
                int depthq[160];
                unsigned long seenq[160];
                int qh = 0, qt = 0, ns = 0;
                queue[qt] = view;
                depthq[qt++] = 0;
                fprintf(stderr, "viewwalk s%d", s);
                while (qh < qt && ns < 140) {
                    unsigned long cur = queue[qh];
                    int d = depthq[qh++];
                    int already = 0;
                    for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                    if (already) continue;
                    seenq[ns++] = cur;
                    char nm[96];
                    if (read_wstring(pid, cur, nm, sizeof(nm))) {
                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s d%d", nm, d);
                    }
                    for (unsigned off = 0; off <= 0x100; off += 8) {
                        unsigned long p = read_u64(pid, cur + off);
                        if (heap_ptr(p) && read_wstring(pid, p, nm, sizeof(nm))) {
                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " pname %s d%d +%x", nm, d, off);
                        }
                        for (int t = 0; t < index_count; t++) {
                            if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s d%d", tabs[t].name, d);
                            if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s d%d", tabs[t].name, d);
                        }
                    }
                    if (d >= 5) continue;
                    for (unsigned off = 0; off <= 0x1C0; off += 8) {
                        unsigned long next = read_u64(pid, cur + off);
                        if (!heap_ptr(next) || in_image(image, next) || qt >= 160) continue;
                        queue[qt] = next;
                        depthq[qt++] = d + 1;
                    }
                }
                fprintf(stderr, " nodes %d\n", ns);
            }
        }
    }
    fprintf(stderr, "sizes");
    for (int b = 0; b < size_used; b++) fprintf(stderr, " %ux%u:%d", size_w[b], size_h[b], size_n[b]);
    fprintf(stderr, "\n");
    for (int c = 0; c < cand_n; c++) {
        int probe_n = 0;
        walk_inventory(pid, image, cand[c], 0, items, &probe_n, MAX_ITEMS);
        fprintf(stderr, "cand %ux%u items %d map %d kind %u\n",
                read_u32(pid, cand[c] + GRID_W_OFF), read_u32(pid, cand[c] + GRID_H_OFF), probe_n,
                heap_ptr(read_u64(pid, cand[c] + MAP_OFF)), read_u32(pid, cand[c] + 0x1e8));
        {
            unsigned long queue[128];
            int depthq[128];
            unsigned long seenq[128];
            int qh = 0, qt = 0, ns = 0;
            queue[qt] = cand_view[c];
            depthq[qt++] = 0;
            queue[qt] = cand[c];
            depthq[qt++] = 0;
            fprintf(stderr, "candname");
            while (qh < qt && ns < 120) {
                unsigned long cur = queue[qh];
                int d = depthq[qh++];
                int already = 0;
                for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                if (already) continue;
                seenq[ns++] = cur;
                char nm[96];
                if (read_wstring(pid, cur, nm, sizeof(nm))) {
                    for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " %s d%d", nm, d);
                }
                for (int t = 0; t < index_count; t++) {
                    if (cur == tabs[t].record || (tabs[t].inv && cur == tabs[t].inv)) fprintf(stderr, " hit %s d%d", tabs[t].name, d);
                }
                if (d >= 4) continue;
                for (unsigned off = 0; off <= 0x180; off += 8) {
                    unsigned long next = read_u64(pid, cur + off);
                    if (!heap_ptr(next) || in_image(image, next) || qt >= 128) continue;
                    queue[qt] = next;
                    depthq[qt++] = d + 1;
                }
            }
            fprintf(stderr, " nodes %d\n", ns);
        }
    }
    if (0 && index_count >= 8) {
        static const char *want[] = {"Trial&Trash", "Essences&Currency", "Individual Public"};
        FILE *nf = fopen(path, "r");
        unsigned char *nb = malloc(1 << 20);
        char nl[1024];
        int hits = 0;
        while (nf && nb && hits < 24 && fgets(nl, sizeof(nl), nf)) {
            if (strstr(nl, "/") || strstr(nl, "[")) continue;
            unsigned long a = 0, baddr = 0;
            char perms[8];
            if (sscanf(nl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
            unsigned long size = baddr - a;
            if (size < 0x10000 || size > 0x40000000UL) continue;
            for (unsigned long off = 0; off < size && hits < 24; off += (1 << 20) - 96) {
                size_t wantn = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                if (!read_mem(pid, a + off, nb, wantn)) continue;
                for (int w = 0; w < 3 && hits < 24; w++) {
                    size_t len = strlen(want[w]);
                    unsigned char pat[48];
                    for (size_t c = 0; c < len; c++) {
                        pat[c * 2] = (unsigned char)want[w][c];
                        pat[c * 2 + 1] = 0;
                    }
                    unsigned char *p = nb;
                    while (hits < 24 && (p = memmem(p, nb + wantn - p, pat, len * 2)) != NULL) {
                        unsigned long addr = a + off + (unsigned long)(p - nb);
                        int sidebar = 0;
                        for (int t = 0; t < index_count; t++) {
                            if (addr >= tabs[t].record && addr < tabs[t].record + SIDEBAR_STRIDE) sidebar = 1;
                            unsigned long first = read_u64(pid, tabs[t].record);
                            if (heap_ptr(first) && addr >= first && addr < first + 64) sidebar = 1;
                        }
                        if (!sidebar) {
                            hits++;
                            fprintf(stderr, "copy %s pre", want[w]);
                            for (int back = 0x20; back >= 0; back -= 4) fprintf(stderr, " %x", read_u32(pid, addr - (unsigned)back));
                            fprintf(stderr, " |");
                            for (unsigned back = 0; back <= 0x200; back += 8) {
                                unsigned long vt = read_u64(pid, addr - back);
                                if (vt < image || vt >= image + IMAGE_SIZE) continue;
                                fprintf(stderr, " vt-%x/%lx", back, vt - image);
                                unsigned long obj = addr - back;
                                for (unsigned o2 = 0; o2 <= 0x200; o2 += 8) {
                                    unsigned long v = read_u64(pid, obj + o2);
                                    if (!heap_ptr(v) || in_image(image, v)) continue;
                                    uint32_t gw = read_u32(pid, v + GRID_W_OFF);
                                    uint32_t gh = read_u32(pid, v + GRID_H_OFF);
                                    if (gw >= 5 && gw <= 24 && gh >= 2 && gh <= 24) fprintf(stderr, " g+%x %ux%u", o2, gw, gh);
                                    for (int s = 0; s < seen_count; s++) if (v == seen_containers[s]) fprintf(stderr, " page+%x s%d", o2, s);
                                }
                                break;
                            }
                            for (int back = 0; back <= 0x40; back += 8) {
                                unsigned long owner = addr - (unsigned)back;
                                char nm[96];
                                if (read_wstring(pid, owner, nm, sizeof(nm)) && strcmp(nm, want[w]) == 0) {
                                    fprintf(stderr, " wstr-%x", back);
                                    for (unsigned o2 = 0; o2 <= 0x80; o2 += 8) {
                                        unsigned long v = read_u64(pid, owner + o2);
                                        if (!heap_ptr(v)) continue;
                                        uint32_t gw = read_u32(pid, v + GRID_W_OFF);
                                        uint32_t gh = read_u32(pid, v + GRID_H_OFF);
                                        if (gw > 0 && gw <= 24 && gh > 0 && gh <= 24) fprintf(stderr, " grid+%x %ux%u", o2, gw, gh);
                                    }
                                }
                            }
                            fprintf(stderr, "\n");
                        }
                        p += 2;
                    }
                }
            }
        }
        if (nf) fclose(nf);
        free(nb);
        fprintf(stderr, "copies extra %d\n", hits);
        {
            unsigned long names_at[8];
            int nnames = 0;
            FILE *sf = fopen(path, "r");
            unsigned char *sb = malloc(1 << 20);
            char sl[1024];
            const char *wantn = "Essences&Currency";
            size_t len = strlen(wantn);
            unsigned char pat[48];
            for (size_t c = 0; c < len; c++) {
                pat[c * 2] = (unsigned char)wantn[c];
                pat[c * 2 + 1] = 0;
            }
            while (sf && sb && nnames < 8 && fgets(sl, sizeof(sl), sf)) {
                if (strstr(sl, "/") || strstr(sl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(sl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && nnames < 8; off += (1 << 20) - 96) {
                    size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, sb, chunk)) continue;
                    unsigned char *p = sb;
                    while (nnames < 8 && (p = memmem(p, sb + chunk - p, pat, len * 2)) != NULL) {
                        unsigned long addr = a + off + (unsigned long)(p - sb);
                        int sidebar = 0;
                        for (int t = 0; t < index_count; t++) {
                            unsigned long first = read_u64(pid, tabs[t].record);
                            if (heap_ptr(first) && addr >= first && addr < first + 64) sidebar = 1;
                        }
                        if (!sidebar) names_at[nnames++] = addr;
                        p += 2;
                    }
                }
            }
            if (sf) fclose(sf);
            fprintf(stderr, "nameaddrs %d\n", nnames);
            FILE *hf = fopen(path, "r");
            char hl[1024];
            int hh = 0;
            while (hf && sb && hh < 24 && fgets(hl, sizeof(hl), hf)) {
                if (strstr(hl, "/") || strstr(hl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size && hh < 24; off += (1 << 20) - 8) {
                    size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, sb, chunk)) continue;
                    for (size_t i = 0; i + 8 <= chunk && hh < 24; i += 8) {
                        unsigned long value = 0;
                        memcpy(&value, sb + i, 8);
                        int which = -1;
                        for (int n = 0; n < nnames; n++) if (value == names_at[n]) which = n;
                        if (which < 0) continue;
                        unsigned long at = a + off + i;
                        hh++;
                        fprintf(stderr, "namehold %d", which);
                        unsigned long obj = 0;
                        for (unsigned back = 0; back <= 0x40; back += 8) {
                            unsigned long vt = read_u64(pid, at - back);
                            if (vt >= image && vt < image + IMAGE_SIZE) {
                                fprintf(stderr, " vt-%x/%lx", back, vt - image);
                                obj = at - back;
                                break;
                            }
                        }
                        char nm[96];
                        if (read_wstring(pid, at, nm, sizeof(nm))) fprintf(stderr, " self");
                        if (at >= 0x10 && read_wstring(pid, at - 0x10, nm, sizeof(nm))) fprintf(stderr, " wstr-10 %s", nm);
                        for (unsigned o2 = 0; o2 <= 0x100; o2 += 8) {
                            unsigned long baseobj = obj ? obj : (at > 0x40 ? at - 0x40 : at);
                            unsigned long v = read_u64(pid, baseobj + o2);
                            if (!heap_ptr(v) || in_image(image, v)) continue;
                            uint32_t gw = read_u32(pid, v + GRID_W_OFF);
                            uint32_t gh = read_u32(pid, v + GRID_H_OFF);
                            if (gw >= 5 && gw <= 24 && gh >= 2 && gh <= 24) fprintf(stderr, " g+%x %ux%u", o2, gw, gh);
                            if (read_wstring(pid, v, nm, sizeof(nm))) {
                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name+%x %s", o2, nm);
                            }
                        }
                        fprintf(stderr, "\n");
                    }
                }
            }
            if (hf) fclose(hf);
            free(sb);
            fprintf(stderr, "nameholds %d\n", hh);
        }
        if (seen_count > 0) {
            unsigned long bag = 0;
            for (int s = 0; s < seen_count; s++) {
                if (read_u32(pid, seen_containers[s] + GRID_W_OFF) == 12 && read_u32(pid, seen_containers[s] + GRID_H_OFF) == 5) bag = seen_containers[s];
            }
            fprintf(stderr, "bag %d\n", bag ? 1 : 0);
            if (bag) {
                FILE *bf = fopen(path, "r");
                unsigned char *bb = malloc(1 << 20);
                char bl[1024];
                int bh = 0;
                while (bf && bb && bh < 16 && fgets(bl, sizeof(bl), bf)) {
                    if (strstr(bl, "/") || strstr(bl, "[")) continue;
                    unsigned long a = 0, baddr = 0;
                    char perms[8];
                    if (sscanf(bl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                    if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                    unsigned long size = baddr - a;
                    if (size < 0x10000 || size > 0x40000000UL) continue;
                    for (unsigned long off = 0; off < size && bh < 16; off += (1 << 20) - 8) {
                        size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                        if (!read_mem(pid, a + off, bb, chunk)) continue;
                        for (size_t i = 0; i + 8 <= chunk && bh < 16; i += 8) {
                            unsigned long value = 0;
                            memcpy(&value, bb + i, 8);
                            if (value != bag) continue;
                            unsigned long at = a + off + i;
                            if (at >= bag && at < bag + 0x200) continue;
                            bh++;
                            fprintf(stderr, "baghold");
                            for (int d = -8; d <= 16; d++) {
                                unsigned long p = read_u64(pid, at + d * 8);
                                if (!heap_ptr(p)) continue;
                                uint32_t gw = read_u32(pid, p + GRID_W_OFF);
                                uint32_t gh = read_u32(pid, p + GRID_H_OFF);
                                if (gw > 0 && gw <= 24 && gh > 0 && gh <= 24) fprintf(stderr, " [%d]%ux%u", d, gw, gh);
                            }
                            fprintf(stderr, "\n");
                        }
                    }
                }
                if (bf) fclose(bf);
                free(bb);
                fprintf(stderr, "bagholds %d\n", bh);
            }
        }
        if (0) {
            FILE *gf = fopen(path, "r");
            unsigned char *gb = malloc(1 << 20);
            char gl[1024];
            int found = 0;
            int shown = 0;
            unsigned long dim_boxes[16];
            int dim_n = 0;
            while (gf && gb && fgets(gl, sizeof(gl), gf)) {
                if (strstr(gl, "/") || strstr(gl, "[")) continue;
                unsigned long a = 0, baddr = 0;
                char perms[8];
                if (sscanf(gl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                unsigned long size = baddr - a;
                if (size < 0x10000 || size > 0x40000000UL) continue;
                for (unsigned long off = 0; off < size; off += (1 << 20) - 8) {
                    size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                    if (!read_mem(pid, a + off, gb, chunk)) continue;
                    for (size_t i = 0; i + 8 <= chunk; i += 4) {
                        uint32_t gw = 0, gh = 0;
                        memcpy(&gw, gb + i, 4);
                        memcpy(&gh, gb + i + 4, 4);
                        if (gw < 8 || gw > 16 || gh < 8 || gh > 16) continue;
                        unsigned long container = a + off + i - GRID_W_OFF;
                        unsigned long sentinel = read_u64(pid, container + MAP_OFF);
                        if (!heap_ptr(sentinel)) continue;
                        unsigned long root = read_u64(pid, sentinel + 8);
                        if (!heap_ptr(root)) continue;
                        int probe_n = 0;
                        walk_inventory(pid, image, container, 0, items, &probe_n, MAX_ITEMS);
                        if (probe_n <= 0) continue;
                        found++;
                        if (dim_n < 16) dim_boxes[dim_n++] = container;
                        if (shown < 16) {
                            fprintf(stderr, "dim %ux%u items %d kind %u count %u\n", gw, gh, probe_n, read_u32(pid, container + 0x1e8), read_u32(pid, container + 0x190));
                            shown++;
                        }
                    }
                }
            }
            if (gf) fclose(gf);
            free(gb);
            fprintf(stderr, "dims %d\n", found);
            for (int t = 0; t < index_count; t++) {
                unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                int same = 0;
                for (int u = 0; u < index_count; u++) {
                    unsigned long other = tabs[u].record ? read_u64(pid, tabs[u].record + 0xA8) : 0;
                    if (other && other == button) same++;
                }
                fprintf(stderr, "button %s %d same %d vt %d\n", tabs[t].name, button ? 1 : 0, same, button && in_image(image, read_u64(pid, button)));
            }
            for (int d = 0; d < dim_n; d++) {
                unsigned long container = dim_boxes[d];
                fprintf(stderr, "dimtab %d", d);
                for (int t = 0; t < index_count; t++) {
                    unsigned long roots[4] = {
                        tabs[t].record,
                        tabs[t].inv,
                        tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0,
                        tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0
                    };
                    for (int r = 0; r < 4; r++) {
                        if (r != 0 && !heap_ptr(roots[r])) continue;
                        if (r == 0 && !tabs[t].record) continue;
                        unsigned span = r == 0 ? 0xB0 : 0x400;
                        for (unsigned off = 0; off < span; off += 8) {
                            unsigned long v = read_u64(pid, roots[r] + off);
                            if (v == container) fprintf(stderr, " %s r%d +%x", tabs[t].name, r, off);
                            if (!heap_ptr(v) || in_image(image, v)) continue;
                            for (unsigned o2 = 0; o2 < 0x200; o2 += 8) {
                                if (read_u64(pid, v + o2) == container) fprintf(stderr, " %s r%d +%x +%x", tabs[t].name, r, off, o2);
                            }
                        }
                    }
                }
                fprintf(stderr, "\n");
                int views = 0;
                for (int c = 0; c < cand_n; c++) if (cand[c] == container) views++;
                fprintf(stderr, "dimview %d candmatch %d\n", d, views);
                FILE *hf = fopen(path, "r");
                unsigned char *hb = malloc(1 << 20);
                char hl[1024];
                int hh = 0;
                while (hf && hb && hh < 20 && fgets(hl, sizeof(hl), hf)) {
                    if (strstr(hl, "/") || strstr(hl, "[")) continue;
                    unsigned long a = 0, baddr = 0;
                    char perms[8];
                    if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                    if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                    unsigned long size = baddr - a;
                    if (size < 0x10000 || size > 0x40000000UL) continue;
                    for (unsigned long off = 0; off < size && hh < 20; off += (1 << 20) - 8) {
                        size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                        if (!read_mem(pid, a + off, hb, chunk)) continue;
                        for (size_t i = 0; i + 8 <= chunk && hh < 20; i += 8) {
                            unsigned long value = 0;
                            memcpy(&value, hb + i, 8);
                            if (value != container) continue;
                            unsigned long at = a + off + i;
                            if (at >= container && at < container + 0x200) continue;
                            hh++;
                            fprintf(stderr, "dimhold %d", d);
                            for (int back = -0x40; back <= 0x40; back += 8) {
                                unsigned long p = read_u64(pid, at + back);
                                for (int t = 0; t < index_count; t++) {
                                    if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                    if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                    unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                                    if (widget && p == widget) fprintf(stderr, " wid %s", tabs[t].name);
                                    unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                                    if (button && p == button) fprintf(stderr, " btn %s", tabs[t].name);
                                }
                                if (!heap_ptr(p) || in_image(image, p)) continue;
                                char nm[96];
                                if (read_wstring(pid, p, nm, sizeof(nm))) {
                                    for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                                }
                            }
                            unsigned long holder_obj = 0;
                            for (unsigned back = 0; back <= 0x60; back += 8) {
                                unsigned long vt = read_u64(pid, at - back);
                                if (vt >= image && vt < image + IMAGE_SIZE) {
                                    fprintf(stderr, " vt-%x/%lx", back, vt - image);
                                    holder_obj = at - back;
                                    break;
                                }
                            }
                            if (holder_obj && hh <= 6) {
                                unsigned long queue[96];
                                int depthq[96];
                                unsigned long seenq[96];
                                int qh = 0, qt = 0, ns = 0;
                                queue[qt] = holder_obj;
                                depthq[qt++] = 0;
                                while (qh < qt && ns < 80) {
                                    unsigned long cur = queue[qh];
                                    int depth = depthq[qh++];
                                    int already = 0;
                                    for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                                    if (already) continue;
                                    seenq[ns++] = cur;
                                    char nm[96];
                                    if (read_wstring(pid, cur, nm, sizeof(nm))) {
                                        for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " walk %s d%d", tabs[t].name, depth);
                                    }
                                    for (int t = 0; t < index_count; t++) {
                                        if (cur == tabs[t].record || (tabs[t].inv && cur == tabs[t].inv)) fprintf(stderr, " walkhit %s d%d", tabs[t].name, depth);
                                    }
                                    if (depth >= 5) continue;
                                    for (unsigned o2 = 0; o2 <= 0x120; o2 += 8) {
                                        unsigned long next = read_u64(pid, cur + o2);
                                        if (!heap_ptr(next) || in_image(image, next) || qt >= 96) continue;
                                        unsigned long nvt = read_u64(pid, next);
                                        if (nvt < image || nvt >= image + IMAGE_SIZE) continue;
                                        queue[qt] = next;
                                        depthq[qt++] = depth + 1;
                                    }
                                }
                            }
                            fprintf(stderr, "\n");
                        }
                    }
                }
                if (hf) fclose(hf);
                free(hb);
                fprintf(stderr, "dimholds %d %d\n", d, hh);
                {
                    FILE *bf = fopen(path, "r");
                    unsigned char *bb = malloc(1 << 20);
                    char bl[1024];
                    int hits[MAX_TABS];
                    memset(hits, 0, sizeof(hits));
                    int scanned = 0;
                    while (bf && bb && scanned < 80 && fgets(bl, sizeof(bl), bf)) {
                        if (strstr(bl, "/") || strstr(bl, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(bl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && scanned < 80; off += (1 << 20) - 8) {
                            size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, bb, chunk)) continue;
                            for (size_t i = 0; i + 8 <= chunk && scanned < 80; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, bb + i, 8);
                                if (value != container) continue;
                                unsigned long at = a + off + i;
                                if (at >= container && at < container + 0x200) continue;
                                scanned++;
                                for (int dist = -0x80; dist <= 0x80; dist += 8) {
                                    unsigned long p = read_u64(pid, at + dist);
                                    if (!p) continue;
                                    for (int t = 0; t < index_count; t++) {
                                        unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                                        unsigned long widget = tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0;
                                        if (button && p == button) {
                                            hits[t]++;
                                            fprintf(stderr, "btnnear %d %s dist %d\n", d, tabs[t].name, dist);
                                        }
                                        if (widget && p == widget) fprintf(stderr, "widnear %d %s dist %d\n", d, tabs[t].name, dist);
                                        if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, "invnear %d %s dist %d\n", d, tabs[t].name, dist);
                                        if (tabs[t].record && p == tabs[t].record) fprintf(stderr, "recnear %d %s dist %d\n", d, tabs[t].name, dist);
                                    }
                                }
                            }
                        }
                    }
                    if (bf) fclose(bf);
                    free(bb);
                    fprintf(stderr, "holdfields %d", d);
                    {
                        FILE *ff = fopen(path, "r");
                        unsigned char *fb = malloc(1 << 20);
                        char fl[1024];
                        int fh = 0;
                        while (ff && fb && fh < 4 && fgets(fl, sizeof(fl), ff)) {
                            if (strstr(fl, "/") || strstr(fl, "[")) continue;
                            unsigned long a = 0, baddr = 0;
                            char perms[8];
                            if (sscanf(fl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                            if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                            unsigned long size = baddr - a;
                            if (size < 0x10000 || size > 0x40000000UL) continue;
                            for (unsigned long off = 0; off < size && fh < 4; off += (1 << 20) - 8) {
                                size_t chunk = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                                if (!read_mem(pid, a + off, fb, chunk)) continue;
                                for (size_t i = 0; i + 8 <= chunk && fh < 4; i += 8) {
                                    unsigned long value = 0;
                                    memcpy(&value, fb + i, 8);
                                    if (value != container) continue;
                                    unsigned long at = a + off + i;
                                    if (at >= container && at < container + 0x200) continue;
                                    unsigned long obj = 0;
                                    unsigned long vt = 0;
                                    for (unsigned back = 0; back <= 0x60; back += 8) {
                                        unsigned long candvt = read_u64(pid, at - back);
                                        if (candvt >= image && candvt < image + IMAGE_SIZE) {
                                            obj = at - back;
                                            vt = candvt - image;
                                            break;
                                        }
                                    }
                                    if (!obj || vt != 0x3939d38) continue;
                                    fh++;
                                    fprintf(stderr, " vt");
                                    for (unsigned o2 = 0; o2 <= 0x80; o2 += 4) {
                                        uint32_t v = read_u32(pid, obj + o2);
                                        if (v > 0 && v < 64) fprintf(stderr, " %x:%u", o2, v);
                                    }
                                }
                            }
                        }
                        if (ff) fclose(ff);
                        free(fb);
                    }
                    fprintf(stderr, "\n");
                    fprintf(stderr, "btnscore %d", d);
                    for (int t = 0; t < index_count; t++) if (hits[t]) fprintf(stderr, " %s:%d", tabs[t].name, hits[t]);
                    fprintf(stderr, " holders %d\n", scanned);
                }
            }
        }
    }
    assign_real:
    if (index_count >= 8) {
        int nitems = 0;
        int chosen[MAX_TABS];
        int chosen_views[MAX_TABS];
        for (int i = 0; i < index_count; i++) {
            chosen[i] = -1;
            chosen_views[i] = -1;
        }
        for (int s = 0; s < seen_count; s++) {
            if (heap_ptr(seen_view_at[s]) && read_u64(pid, seen_view_at[s]) == image + ITEM_VIEW_RVA) {
                unsigned long live = read_u64(pid, seen_view_at[s] + VIEW_CONTAINER_OFF);
                if (heap_ptr(live)) seen_containers[s] = live;
            }
            int width = 0;
            int height = 0;
            int known_grid = wide_grid(pid, seen_containers[s], &width, &height);
            if (known_grid && ((width == 12 && height == 5) || (width == 5 && height == 2))) continue;
            if (0) {
                int probe_n = 0;
                walk_inventory(pid, image, seen_containers[s], 0, items, &probe_n, MAX_ITEMS);
                fprintf(stderr, "page %dx%d items %d views %d kind %u count %u\n", width, height, probe_n, seen_views[s], read_u32(pid, seen_containers[s] + 0x1e8), read_u32(pid, seen_containers[s] + 0x190));
                if (probe_n == 0 && read_u32(pid, seen_containers[s] + 0x190) > 0 && read_u32(pid, seen_containers[s] + 0x190) < 200) {
                    unsigned long container = seen_containers[s];
                    unsigned long sentinel = read_u64(pid, container + MAP_OFF);
                    unsigned long root = heap_ptr(sentinel) ? read_u64(pid, sentinel + 8) : 0;
                    fprintf(stderr, "failwalk sent %d root %d", heap_ptr(sentinel), heap_ptr(root));
                    unsigned long node = root;
                    for (int guard = 0; guard < 256 && heap_ptr(node) && node != sentinel; guard++) {
                        unsigned long left = read_u64(pid, node);
                        if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                        node = left;
                    }
                    int nodes = 0, valued = 0, placed = 0, filled = 0;
                    unsigned long visited[128];
                    int seen_nodes = 0;
                    while (heap_ptr(node) && node != sentinel && read_u8(pid, node + 0x19) == 0 && seen_nodes < 128) {
                        int dup = 0;
                        for (int z = 0; z < seen_nodes; z++) if (visited[z] == node) dup = 1;
                        if (dup) break;
                        visited[seen_nodes++] = node;
                        nodes++;
                        unsigned long value = read_u64(pid, node + 0x28);
                        if (heap_ptr(value)) {
                            valued++;
                            unsigned long item_ptr = read_u64(pid, value);
                            int x = (int)read_u32(pid, value + 8);
                            int y = (int)read_u32(pid, value + 12);
                            int x_end = (int)read_u32(pid, value + 16);
                            int y_end = (int)read_u32(pid, value + 20);
                            int w = x_end - x;
                            int h = y_end - y;
                            if (nodes <= 3) fprintf(stderr, " pos %d,%d %dx%d item %d", x, y, w, h, heap_ptr(item_ptr));
                            if (x >= 0 && y >= 0 && w > 0 && h > 0 && heap_ptr(item_ptr)) {
                                placed++;
                                LiveItem tmp;
                                if (fill_item(pid, image, item_ptr, x, y, w, h, 0, 0, &tmp)) filled++;
                                else if (filled == 0 && placed <= 2) {
                                    char pathbuf[80];
                                    fprintf(stderr, " path %d", read_item_path(pid, item_ptr, pathbuf, sizeof(pathbuf)));
                                }
                            }
                        }
                        unsigned long right = read_u64(pid, node + 0x10);
                        if (heap_ptr(right) && right != sentinel && read_u8(pid, right + 0x19) == 0) {
                            node = right;
                            for (int guard = 0; guard < 64; guard++) {
                                unsigned long left = read_u64(pid, node);
                                if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                                node = left;
                            }
                            continue;
                        }
                        int climbed = 0;
                        for (;;) {
                            unsigned long parent = read_u64(pid, node + 8);
                            if (!heap_ptr(parent) || parent == sentinel) { climbed = 1; node = 0; break; }
                            if (read_u64(pid, parent + 0x10) == node) { node = parent; continue; }
                            node = parent;
                            break;
                        }
                        if (climbed) break;
                    }
                    fprintf(stderr, " nodes %d valued %d placed %d filled %d\n", nodes, valued, placed, filled);
                }
                {
                    int again = 0;
                    walk_inventory(pid, image, seen_containers[s], 0, items, &again, MAX_ITEMS);
                    fprintf(stderr, "rewalk %d\n", again);
                    {
                        unsigned long container = seen_containers[s];
                        unsigned long sentinel = read_u64(pid, container + MAP_OFF);
                        unsigned long root = heap_ptr(sentinel) ? read_u64(pid, sentinel + 8) : 0;
                        fprintf(stderr, "map s%d sent %d root %d flag %u leftflag %u", s, heap_ptr(sentinel), heap_ptr(root), heap_ptr(root) ? read_u8(pid, root + 0x19) : 99, heap_ptr(root) ? read_u8(pid, read_u64(pid, root) + 0x19) : 99);
                        unsigned long node = root;
                        int steps = 0;
                        int nodes = 0;
                        int filled = 0;
                        int valued = 0;
                        int placed = 0;
                        for (int guard = 0; guard < 256 && heap_ptr(node) && node != sentinel; guard++) {
                            unsigned long left = read_u64(pid, node);
                            if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                            node = left;
                            steps++;
                        }
                        unsigned long visited[256];
                        int seen_nodes = 0;
                        while (heap_ptr(node) && node != sentinel && read_u8(pid, node + 0x19) == 0 && seen_nodes < 256) {
                            int dup = 0;
                            for (int z = 0; z < seen_nodes; z++) if (visited[z] == node) dup = 1;
                            if (dup) break;
                            visited[seen_nodes++] = node;
                            nodes++;
                            unsigned long value = read_u64(pid, node + 0x28);
                            if (heap_ptr(value)) {
                                valued++;
                                unsigned long item_ptr = read_u64(pid, value);
                                int x = (int)read_u32(pid, value + 8);
                                int y = (int)read_u32(pid, value + 12);
                                int x_end = (int)read_u32(pid, value + 16);
                                int y_end = (int)read_u32(pid, value + 20);
                                int w = x_end - x;
                                int h = y_end - y;
                                int width_now = (int)read_u32(pid, container + GRID_W_OFF);
                                int height_now = (int)read_u32(pid, container + GRID_H_OFF);
                                if (x >= 0 && y >= 0 && x < width_now && y < height_now && w > 0 && h > 0 && x + w <= width_now && y + h <= height_now && heap_ptr(item_ptr)) {
                                    placed++;
                                    LiveItem tmp;
                                    if (fill_item(pid, image, item_ptr, x, y, w, h, 0, 0, &tmp)) filled++;
                                } else if (nodes <= 2) {
                                    fprintf(stderr, " pos %d,%d-%d,%d item %d", x, y, x_end, y_end, heap_ptr(item_ptr));
                                }
                            }
                            unsigned long right = read_u64(pid, node + 0x10);
                            if (heap_ptr(right) && right != sentinel && read_u8(pid, right + 0x19) == 0) {
                                node = right;
                                for (int guard = 0; guard < 64; guard++) {
                                    unsigned long left = read_u64(pid, node);
                                    if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                                    node = left;
                                }
                                continue;
                            }
                            int climbed = 0;
                            for (;;) {
                                unsigned long parent = read_u64(pid, node + 8);
                                if (!heap_ptr(parent) || parent == sentinel) { climbed = 1; node = 0; break; }
                                if (read_u64(pid, parent + 0x10) == node) {
                                    node = parent;
                                    continue;
                                }
                                node = parent;
                                break;
                            }
                            if (climbed) break;
                        }
                        fprintf(stderr, " nodes %d valued %d placed %d filled %d steps %d\n", nodes, valued, placed, filled, steps);
                    }
                }
                if (s == 0) {
                    for (int t = 0; t < index_count; t++) {
                        unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                        fprintf(stderr, "tabid %s", tabs[t].name);
                        if (heap_ptr(tabs[t].inv)) {
                            for (unsigned off = 0; off <= 0x180; off += 4) {
                                uint32_t v = read_u32(pid, tabs[t].inv + off);
                                if (v >= 2 && v < 5000 && v != 957 && v != 958) fprintf(stderr, " i%x:%u", off, v);
                            }
                        }
                        for (unsigned off = 0; off < 0xB0; off += 4) {
                            uint32_t v = read_u32(pid, tabs[t].record + off);
                            if (v >= 2 && v < 5000) fprintf(stderr, " r%x:%u", off, v);
                        }
                        fprintf(stderr, "\n");
                        fprintf(stderr, "kindptr %s %lx", tabs[t].name, tabs[t].kind_ptr);
                        if (heap_ptr(tabs[t].kind_ptr) || (tabs[t].kind_ptr >= image && tabs[t].kind_ptr < image + IMAGE_SIZE)) {
                            for (unsigned off = 0; off <= 0x40; off += 4) {
                                uint32_t v = read_u32(pid, tabs[t].kind_ptr + off);
                                if (v < 64) fprintf(stderr, " %x:%u", off, v);
                            }
                        }
                        fprintf(stderr, "\n");
                        fprintf(stderr, "btn %s %d", tabs[t].name, heap_ptr(button));
                        if (heap_ptr(button)) {
                            for (unsigned off = 0; off <= 0x40; off += 4) {
                                uint32_t v = read_u32(pid, button + off);
                                if (v < 16) fprintf(stderr, " %x:%u", off, v);
                            }
                        }
                        fprintf(stderr, "\n");
                    }
                    unsigned char mem[16][0x120];
                    memset(mem, 0, sizeof(mem));
                    int have = 0;
                    for (int t = 0; t < index_count && t < 16; t++) {
                        unsigned long button = tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0;
                        if (heap_ptr(button) && read_mem(pid, button, mem[t], 0x120)) have++;
                    }
                    for (unsigned off = 0; off < 0x120; off++) {
                        int best = 0;
                        unsigned char mode = 0;
                        for (int t = 0; t < index_count && t < 16; t++) {
                            if (!heap_ptr(tabs[t].record) || !heap_ptr(read_u64(pid, tabs[t].record + 0xA8))) continue;
                            int n = 0;
                            for (int u = 0; u < index_count && u < 16; u++) {
                                if (!heap_ptr(tabs[u].record) || !heap_ptr(read_u64(pid, tabs[u].record + 0xA8))) continue;
                                if (mem[u][off] == mem[t][off]) n++;
                            }
                            if (n > best) { best = n; mode = mem[t][off]; }
                        }
                        if (best >= have - 1 && best > 0) {
                            for (int t = 0; t < index_count && t < 16; t++) {
                                if (!heap_ptr(tabs[t].record) || !heap_ptr(read_u64(pid, tabs[t].record + 0xA8))) continue;
                                if (mem[t][off] != mode) fprintf(stderr, "btndiff %s +%02x %u vs %u\n", tabs[t].name, off, mem[t][off], mode);
                            }
                        }
                    }
                }
                if (s == 0 || probe_n > 0) {
                    unsigned long container = seen_containers[s];
                    FILE *lf = fopen(path, "r");
                    unsigned char *lb = malloc(1 << 20);
                    char ll[1024];
                    int lh = 0;
                    while (lf && lb && lh < 6 && fgets(ll, sizeof(ll), lf)) {
                        if (strstr(ll, "/") || strstr(ll, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(ll, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && lh < 6; off += (1 << 20) - 8) {
                            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, lb, want)) continue;
                            for (size_t i = 0; i + 8 <= want && lh < 6; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, lb + i, 8);
                                if (value != container) continue;
                                unsigned long at = a + off + i;
                                unsigned long nextp = read_u64(pid, at + 0x18);
                                unsigned long prevp = at >= 0x18 ? read_u64(pid, at - 0x18) : 0;
                                int linked = 0;
                                int next_page = -1;
                                for (int p = 0; p < seen_count; p++) {
                                    if (nextp == seen_containers[p] || prevp == seen_containers[p]) {
                                        linked = 1;
                                        if (nextp == seen_containers[p]) next_page = p;
                                    }
                                }
                                if (!linked) continue;
                                fprintf(stderr, "list s%d id %u next %d", s, read_u32(pid, at + 0x10), next_page);
                                unsigned long second = read_u64(pid, at + 8);
                                if (heap_ptr(second)) {
                                    for (unsigned o2 = 0; o2 <= 0x120; o2 += 8) {
                                        unsigned long v = read_u64(pid, second + o2);
                                        for (int t = 0; t < index_count; t++) {
                                            if (tabs[t].inv && v == tabs[t].inv) fprintf(stderr, " inv %s", tabs[t].name);
                                            if (tabs[t].record && v == tabs[t].record) fprintf(stderr, " rec %s", tabs[t].name);
                                        }
                                        char nm[96];
                                        if (read_wstring(pid, second + o2, nm, sizeof(nm))) {
                                            for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s", tabs[t].name);
                                        }
                                    }
                                }
                                fprintf(stderr, "\n");
                                lh++;
                            }
                        }
                    }
                    if (lf) fclose(lf);
                    free(lb);
                    fprintf(stderr, "lists s%d %d\n", s, lh);
                    fprintf(stderr, "ids s%d", s);
                    for (unsigned off = 0; off <= 0x1F0; off += 4) {
                        uint32_t v = read_u32(pid, container + off);
                        if (v >= 32 && v < 5000) fprintf(stderr, " %x:%u", off, v);
                    }
                    fprintf(stderr, "\n");
                    {
                        uint32_t kind = read_u32(pid, container + 0x1e8);
                        fprintf(stderr, "kindmatch s%d %u", s, kind);
                        for (int t = 0; t < index_count; t++) {
                            unsigned long roots[3] = {tabs[t].record, tabs[t].inv, tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0};
                            for (int r = 0; r < 3; r++) {
                                if (!heap_ptr(roots[r]) && r != 0) continue;
                                if (r == 0 && !tabs[t].record) continue;
                                unsigned span = r == 0 ? 0xB0 : 0x200;
                                for (unsigned off = 0; off < span; off += 4) {
                                    if (read_u32(pid, roots[r] + off) == kind) fprintf(stderr, " %s r%d +%x", tabs[t].name, r, off);
                                }
                            }
                        }
                        fprintf(stderr, "\n");
                    }
                    fprintf(stderr, "small s%d", s);
                    for (unsigned off = 0; off <= 0x1F0; off += 4) {
                        uint32_t v = read_u32(pid, container + off);
                        if (v > 0 && v < 32) fprintf(stderr, " %x:%u", off, v);
                    }
                    fprintf(stderr, "\n");
                    FILE *hf = fopen(path, "r");
                    unsigned char *hb = malloc(1 << 20);
                    char hl[1024];
                    int hh = 0;
                    int named = 0;
                    while (hf && hb && hh < 24 && fgets(hl, sizeof(hl), hf)) {
                        if (strstr(hl, "/") || strstr(hl, "[")) continue;
                        unsigned long a = 0, baddr = 0;
                        char perms[8];
                        if (sscanf(hl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                        if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                        unsigned long size = baddr - a;
                        if (size < 0x10000 || size > 0x40000000UL) continue;
                        for (unsigned long off = 0; off < size && hh < 24; off += (1 << 20) - 8) {
                            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                            if (!read_mem(pid, a + off, hb, want)) continue;
                            for (size_t i = 0; i + 8 <= want && hh < 24; i += 8) {
                                unsigned long value = 0;
                                memcpy(&value, hb + i, 8);
                                if (value != container) continue;
                                unsigned long at = a + off + i;
                                if (at >= container && at < container + 0x200) continue;
                                hh++;
                                for (int d = -0x80; d <= 0x80; d += 8) {
                                    unsigned long p = read_u64(pid, at + d);
                                    for (int t = 0; t < index_count; t++) {
                                        if (tabs[t].record && p == tabs[t].record) {
                                            fprintf(stderr, "holder rec %s s%d\n", tabs[t].name, s);
                                            named++;
                                        }
                                        if (tabs[t].inv && p == tabs[t].inv) {
                                            fprintf(stderr, "holder inv %s s%d\n", tabs[t].name, s);
                                            named++;
                                        }
                                    }
                                    if (!heap_ptr(p) || in_image(image, p)) continue;
                                    char nm[96];
                                    if (read_wstring(pid, p, nm, sizeof(nm))) {
                                        for (int t = 0; t < index_count; t++) {
                                            if (strcmp(nm, tabs[t].name) == 0) {
                                                fprintf(stderr, "holder name %s s%d\n", tabs[t].name, s);
                                                named++;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (hf) fclose(hf);
                    free(hb);
                    fprintf(stderr, "holders s%d %d named %d\n", s, hh, named);
                    {
                        unsigned long queue[256];
                        int depthq[256];
                        unsigned long seenq[256];
                        int qh = 0, qt = 0, ns = 0;
                        queue[qt] = seen_view_at[s];
                        depthq[qt++] = 0;
                        queue[qt] = container;
                        depthq[qt++] = 0;
                        fprintf(stderr, "deep s%d", s);
                        while (qh < qt && ns < 240) {
                            unsigned long cur = queue[qh];
                            int d = depthq[qh++];
                            int already = 0;
                            for (int z = 0; z < ns; z++) if (seenq[z] == cur) already = 1;
                            if (already) continue;
                            seenq[ns++] = cur;
                            for (int t = 0; t < index_count; t++) {
                                if (cur == tabs[t].record || (tabs[t].inv && cur == tabs[t].inv)) fprintf(stderr, " hit %s d%d", tabs[t].name, d);
                            }
                            char nm[96];
                            if (read_wstring(pid, cur, nm, sizeof(nm))) {
                                for (int t = 0; t < index_count; t++) if (strcmp(nm, tabs[t].name) == 0) fprintf(stderr, " name %s d%d", tabs[t].name, d);
                            }
                            if (d >= 6) continue;
                            for (unsigned off = 0; off <= 0x180; off += 8) {
                                unsigned long next = read_u64(pid, cur + off);
                                if (!heap_ptr(next) || in_image(image, next) || qt >= 256) continue;
                                queue[qt] = next;
                                depthq[qt++] = d + 1;
                            }
                        }
                        fprintf(stderr, " nodes %d\n", ns);
                    }
                    if (probe_n > 0 || height >= 11) {
                        unsigned long item_ptrs[8];
                        int nitems_here = 0;
                        unsigned long sentinel = read_u64(pid, container + MAP_OFF);
                        unsigned long root = heap_ptr(sentinel) ? read_u64(pid, sentinel + 8) : 0;
                        unsigned long node = root;
                        for (int guard = 0; guard < 256 && heap_ptr(node) && node != sentinel; guard++) {
                            unsigned long left = read_u64(pid, node);
                            if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                            node = left;
                        }
                        unsigned long visited[256];
                        int seen_nodes = 0;
                        while (heap_ptr(node) && node != sentinel && read_u8(pid, node + 0x19) == 0 && seen_nodes < 256 && nitems_here < 8) {
                            int dup = 0;
                            for (int z = 0; z < seen_nodes; z++) if (visited[z] == node) dup = 1;
                            if (dup) break;
                            visited[seen_nodes++] = node;
                            unsigned long value = read_u64(pid, node + 0x28);
                            unsigned long item_ptr = heap_ptr(value) ? read_u64(pid, value) : 0;
                            if (heap_ptr(item_ptr)) item_ptrs[nitems_here++] = item_ptr;
                            unsigned long right = read_u64(pid, node + 0x10);
                            if (heap_ptr(right) && right != sentinel && read_u8(pid, right + 0x19) == 0) {
                                node = right;
                                for (int guard = 0; guard < 64; guard++) {
                                    unsigned long left = read_u64(pid, node);
                                    if (!heap_ptr(left) || left == sentinel || read_u8(pid, left + 0x19) != 0) break;
                                    node = left;
                                }
                                continue;
                            }
                            int climbed = 0;
                            for (;;) {
                                unsigned long parent = read_u64(pid, node + 8);
                                if (!heap_ptr(parent) || parent == sentinel) { climbed = 1; node = 0; break; }
                                if (read_u64(pid, parent + 0x10) == node) {
                                    node = parent;
                                    continue;
                                }
                                node = parent;
                                break;
                            }
                            if (climbed) break;
                        }
                        fprintf(stderr, "itemown s%d n %d", s, nitems_here);
                        for (int t = 0; t < index_count; t++) {
                            unsigned long roots[4] = {
                                tabs[t].record,
                                tabs[t].inv,
                                tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0,
                                tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0
                            };
                            unsigned spans[4] = {0xB0, 0x400, 0x200, 0x200};
                            for (int r = 0; r < 4; r++) {
                                if (r == 0 && !tabs[t].record) continue;
                                if (r != 0 && !heap_ptr(roots[r])) continue;
                                for (unsigned off = 0; off < spans[r]; off += 8) {
                                    unsigned long v = read_u64(pid, roots[r] + off);
                                    for (int k = 0; k < nitems_here; k++) {
                                        if (v == item_ptrs[k]) fprintf(stderr, " %s r%d +%x", tabs[t].name, r, off);
                                    }
                                    if (!heap_ptr(v) || in_image(image, v)) continue;
                                    for (unsigned o2 = 0; o2 < 0x80; o2 += 8) {
                                        unsigned long w = read_u64(pid, v + o2);
                                        for (int k = 0; k < nitems_here; k++) {
                                            if (w == item_ptrs[k]) fprintf(stderr, " %s r%d +%x +%x", tabs[t].name, r, off, o2);
                                        }
                                    }
                                }
                            }
                        }
                        fprintf(stderr, "\n");
                        if (height >= 11) {
                            FILE *pf = fopen(path, "r");
                            unsigned char *pb = malloc(1 << 20);
                            char pl[1024];
                            int ph = 0;
                            fprintf(stderr, "itemhold s%d", s);
                            while (pf && pb && ph < 20 && fgets(pl, sizeof(pl), pf)) {
                                if (strstr(pl, "/") || strstr(pl, "[")) continue;
                                unsigned long a = 0, baddr = 0;
                                char perms[8];
                                if (sscanf(pl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                                if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                                unsigned long size = baddr - a;
                                if (size < 0x10000 || size > 0x40000000UL) continue;
                                for (unsigned long off = 0; off < size && ph < 20; off += (1 << 20) - 8) {
                                    size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                                    if (!read_mem(pid, a + off, pb, want)) continue;
                                    for (size_t i = 0; i + 8 <= want && ph < 20; i += 8) {
                                        unsigned long value = 0;
                                        memcpy(&value, pb + i, 8);
                                        if (value != item_ptrs[0]) continue;
                                        unsigned long at = a + off + i;
                                        if (at >= item_ptrs[0] && at < item_ptrs[0] + 0x40) continue;
                                        ph++;
                                        fprintf(stderr, " h%d", ph);
                                        for (int d = -0x40; d <= 0x40; d += 8) {
                                            unsigned long p = read_u64(pid, at + d);
                                            if (p == container) fprintf(stderr, " box@%d", d);
                                            if (p == seen_view_at[s]) fprintf(stderr, " view@%d", d);
                                            for (int t = 0; t < index_count; t++) {
                                                if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " rec %s@%d", tabs[t].name, d);
                                                if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " inv %s@%d", tabs[t].name, d);
                                            }
                                        }
                                        unsigned long obj = 0;
                                        for (unsigned back = 0; back <= 0x80; back += 8) {
                                            unsigned long vt = read_u64(pid, at - back);
                                            if (vt >= image && vt < image + IMAGE_SIZE) {
                                                fprintf(stderr, " vt-%x/%lx", back, vt - image);
                                                obj = at - back;
                                                break;
                                            }
                                        }
                                        if (obj) {
                                            for (int t = 0; t < index_count; t++) {
                                                unsigned long roots[4] = {
                                                    tabs[t].record,
                                                    tabs[t].inv,
                                                    tabs[t].record ? read_u64(pid, tabs[t].record + 0x20) : 0,
                                                    tabs[t].record ? read_u64(pid, tabs[t].record + 0xA8) : 0
                                                };
                                                for (int r = 0; r < 4; r++) {
                                                    if (!heap_ptr(roots[r]) && r != 0) continue;
                                                    if (r == 0 && !tabs[t].record) continue;
                                                    unsigned span = r == 0 ? 0xB0 : 0x280;
                                                    for (unsigned off = 0; off < span; off += 8) {
                                                        unsigned long v = read_u64(pid, roots[r] + off);
                                                        if (v == obj || v == at) fprintf(stderr, " owned %s r%d +%x", tabs[t].name, r, off);
                                                        if (!heap_ptr(v) || in_image(image, v)) continue;
                                                        for (unsigned o2 = 0; o2 < 0x100; o2 += 8) {
                                                            unsigned long w = read_u64(pid, v + o2);
                                                            if (w == obj || w == at) fprintf(stderr, " owned2 %s r%d +%x +%x", tabs[t].name, r, off, o2);
                                                        }
                                                    }
                                                }
                                            }
                                            for (unsigned off = 0; off <= 0x180; off += 8) {
                                                unsigned long p = read_u64(pid, obj + off);
                                                if (p == container) fprintf(stderr, " objbox +%x", off);
                                                if (p == seen_view_at[s]) fprintf(stderr, " objview +%x", off);
                                                for (int t = 0; t < index_count; t++) {
                                                    if (tabs[t].record && p == tabs[t].record) fprintf(stderr, " objrec %s +%x", tabs[t].name, off);
                                                    if (tabs[t].inv && p == tabs[t].inv) fprintf(stderr, " objinv %s +%x", tabs[t].name, off);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            if (pf) fclose(pf);
                            free(pb);
                            fprintf(stderr, " n %d\n", ph);
                            {
                                FILE *vf = fopen(path, "r");
                                unsigned char *vb = malloc(1 << 20);
                                char vl[1024];
                                int vh = 0;
                                while (vf && vb && vh < 8 && fgets(vl, sizeof(vl), vf)) {
                                    if (strstr(vl, "/") || strstr(vl, "[")) continue;
                                    unsigned long a = 0, baddr = 0;
                                    char perms[8];
                                    if (sscanf(vl, "%lx-%lx %7s", &a, &baddr, perms) != 3) continue;
                                    if (strcmp(perms, "rw-p") || a < HEAP_LO || baddr > HEAP_HI || baddr <= a) continue;
                                    unsigned long size = baddr - a;
                                    if (size < 0x10000 || size > 0x40000000UL) continue;
                                    for (unsigned long off = 0; off < size && vh < 8; off += (1 << 20) - 8) {
                                        size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                                        if (!read_mem(pid, a + off, vb, want)) continue;
                                        for (size_t i = 0; i + 8 <= want && vh < 8; i += 8) {
                                            unsigned long value = 0;
                                            memcpy(&value, vb + i, 8);
                                            if (value != container) continue;
                                            unsigned long at = a + off + i;
                                            if (at >= container && at < container + 0x200) continue;
                                            unsigned long start = at;
                                            int back = 0;
                                            for (; back < 32; back++) {
                                                unsigned long prev = read_u64(pid, start - 8);
                                                int pageish = prev == 0;
                                                for (int p = 0; p < seen_count; p++) if (prev == seen_containers[p]) pageish = 1;
                                                if (!pageish && heap_ptr(prev)) {
                                                    uint32_t gw = read_u32(pid, prev + GRID_W_OFF);
                                                    uint32_t gh = read_u32(pid, prev + GRID_H_OFF);
                                                    if (gw == 12 && gh >= 5 && gh <= 16) pageish = 1;
                                                }
                                                if (!pageish) break;
                                                start -= 8;
                                            }
                                            int slots = 0;
                                            int pages_in = 0;
                                            for (int d = 0; d < 40; d++) {
                                                unsigned long p = read_u64(pid, start + (unsigned)d * 8);
                                                int pageish = p == 0;
                                                for (int q = 0; q < seen_count; q++) if (p == seen_containers[q]) { pageish = 1; pages_in++; }
                                                if (!pageish && heap_ptr(p)) {
                                                    uint32_t gw = read_u32(pid, p + GRID_W_OFF);
                                                    uint32_t gh = read_u32(pid, p + GRID_H_OFF);
                                                    if (gw == 12 && gh >= 5 && gh <= 16) pageish = 1;
                                                }
                                                if (!pageish) break;
                                                slots++;
                                            }
                                            if (slots < 8 || pages_in < 1) continue;
                                            fprintf(stderr, "vec s%d slots %d pages %d idx %d\n", s, slots, pages_in, (int)((at - start) / 8));
                                            vh++;
                                        }
                                    }
                                }
                                if (vf) fclose(vf);
                                free(vb);
                                fprintf(stderr, "vecs s%d %d\n", s, vh);
                            }
                            fprintf(stderr, "itemfields s%d", s);
                            for (unsigned off = 0; off <= 0x80; off += 4) {
                                uint32_t first = read_u32(pid, item_ptrs[0] + off);
                                int same = 1;
                                for (int k = 1; k < nitems_here; k++) {
                                    if (read_u32(pid, item_ptrs[k] + off) != first) same = 0;
                                }
                                if (same && first != 0 && first < 100000) fprintf(stderr, " %x:%u", off, first);
                            }
                            fprintf(stderr, "\n");
                        }
                    }
                }
            }
            int tab = tab_from_view(pid, seen_view_at[s], tabs, index_count);
            for (int e = 0; tab < 0 && e < extra_view_n[s]; e++) tab = tab_from_view(pid, extra_view_at[s][e], tabs, index_count);
            if (tab < 0) continue;
            tab = page_for_container(pid, tabs, index_count, tab, seen_containers[s], seen_view_at[s]);
            if (strcmp(tabs[tab].kind, "folder") == 0) continue;
            if (!tabs[tab].folder[0] && is_boss_folder(tabs[tab].name)) continue;
            if (seen_views[s] > chosen_views[tab]) {
                chosen[tab] = s;
                chosen_views[tab] = seen_views[s];
            }
        }
        assign_by_inventory_key(pid, image, tabs, index_count, seen_containers, seen_count, chosen);
        assign_loaded_pages(pid, image, tabs, index_count, seen_containers, seen_count, chosen);
        assign_by_tab_panel(pid, image, tabs, index_count, seen_containers, seen_count, chosen);
        assign_unlinked_pages(pid, image, tabs, index_count, seen_containers, seen_count, chosen);
        for (int s = 0; s < seen_count; s++) {
            uint32_t gw = read_u32(pid, seen_containers[s] + GRID_W_OFF);
            uint32_t gh = read_u32(pid, seen_containers[s] + GRID_H_OFF);
            if (gw <= 12 || gw > 512 || gh < 1 || gh > 16) continue;
            int family = listed_page_family(pid, image, seen_containers[s]);
            const char *want = family == 1 ? "Runes" : family == 2 ? "Currency" : NULL;
            if (!want) continue;
            {
                LiveItem *probe = calloc(16, sizeof(LiveItem));
                int probe_n = 0;
                char section[24];
                char page_name[32];
                if (probe) {
                    walk_inventory(pid, image, seen_containers[s], 0, probe, &probe_n, 16);
                    if (probe_n > 0 && classify_page(probe, probe_n, section, sizeof(section), page_name, sizeof(page_name))) {
                        free(probe);
                        continue;
                    }
                    free(probe);
                }
            }
            int tab = tab_named(tabs, index_count, want);
            if (tab < 0) continue;
            for (int i = 0; i < index_count; i++) {
                if (i != tab && chosen[i] == s) {
                    chosen[i] = -1;
                    chosen_views[i] = -1;
                }
            }
            if (chosen[tab] >= 0 && chosen[tab] != s) {
                uint32_t held_w = read_u32(pid, seen_containers[chosen[tab]] + GRID_W_OFF);
                uint32_t held_n = read_u32(pid, seen_containers[chosen[tab]] + 0x190);
                uint32_t new_n = read_u32(pid, seen_containers[s] + 0x190);
                if (held_w > 12 && held_n >= new_n) continue;
                chosen[tab] = -1;
                chosen_views[tab] = -1;
            }
            if (chosen[tab] < 0) {
                chosen[tab] = s;
                chosen_views[tab] = seen_views[s];
            }
        }
        for (int i = 0; i < index_count; i++) {
            if (chosen[i] < 0) continue;
            int width = 0;
            int height = 0;
            if (!wide_grid(pid, seen_containers[chosen[i]], &width, &height)) {
                width = 12;
                height = 12;
            }
            tabs[i].cols = width;
            tabs[i].rows = height;
            tabs[i].container = seen_containers[chosen[i]];
            int before = nitems;
            walk_inventory(pid, image, seen_containers[chosen[i]], i, items, &nitems, MAX_ITEMS);
            tabs[i].item_count = nitems - before;
            uint32_t stored = read_u32(pid, seen_containers[chosen[i]] + 0x190);
            int empty_page = stored == 0 && ((width == 12 && height >= 11 && height <= 12) || (width > 12 && width <= 512 && height >= 1 && height <= 16));
            if (tabs[i].item_count > 0 || empty_page) tabs[i].scanned = 1;
        }
        int tab_total = index_count;
        attach_boss_pages(pid, image, tabs, &tab_total, seen_containers, seen_view_at, seen_count, frag_extra, frag_extra_n, items, &nitems);
        int emitted = emit_snapshot(pid, tabs, tab_total, items, nitems);
        free(items);
        free(tabs);
        return emitted;
    }
    free(items);
    free(tabs);
    return 0;
}

static int emit_inventory_meta(int stash_ui, int in_map_known, int in_map, LiveTab *tab, LiveItem *items, int nitems) {
    char when[32];
    time_t now = time(NULL);
    struct tm tm;
    gmtime_r(&now, &tm);
    strftime(when, sizeof(when), "%Y-%m-%dT%H:%M:%SZ", &tm);
    char *json = NULL;
    size_t json_len = 0;
    FILE *out = open_memstream(&json, &json_len);
    if (!out) return 0;
    fprintf(out, "{\"state\":\"inventory\",\"stashUiOpen\":%s,\"inMap\":", stash_ui ? "true" : "false");
    if (!in_map_known) fputs("null", out);
    else fputs(in_map ? "true" : "false", out);
    fputs(",\"snapshot\":{\"id\":\"inventory\",\"league\":\"\",\"capturedAt\":", out);
    json_string(out, when);
  fputs(",\"tabs\":[{\"id\":\"inv-main\",\"name\":\"Inventory\",\"path\":[],\"cols\":", out);
    fprintf(out, "%d,\"rows\":%d,\"color\":\"#6b6258\",\"kind\":\"page\",\"scanned\":true}],\"items\":[",
            tab->cols, tab->rows);
    for (int i = 0; i < nitems; i++) {
        LiveItem *item = &items[i];
        if (i) fputc(',', out);
        fputs("{\"instanceId\":", out);
        json_string(out, item->id);
        fputs(",\"priceKey\":\"\",\"tabId\":\"inv-main\",\"tabName\":\"Inventory\",\"tabPath\":[],\"x\":", out);
        fprintf(out, "%d,\"y\":%d,\"w\":%d,\"h\":%d,\"name\":", item->x, item->y, item->w, item->h);
        json_string(out, item->name);
        fputs(",\"baseType\":", out);
        json_string(out, item->base);
        fputs(",\"rarity\":", out);
        json_string(out, item->rarity);
        fputs(",\"itemClass\":", out);
        json_string(out, item->item_class);
        fprintf(out, ",\"ilvl\":%d,\"stackSize\":%d,\"identified\":%s,\"corrupted\":%s,\"implicits\":[",
                item->ilvl, item->stack, item->identified ? "true" : "false", item->corrupted ? "true" : "false");
        emit_mod_array(out, item, 1);
        fputs("],\"lines\":[", out);
        emit_mod_array(out, item, 0);
        fputs("],\"icon\":", out);
        json_string(out, item->icon);
        if (item->area_level > 0) fprintf(out, ",\"areaLevel\":%d", item->area_level);
        if (item->trials > 0) fprintf(out, ",\"trials\":%d", item->trials);
        if (item->hint[0]) {
            fputs(",\"ultimatumHint\":", out);
            json_string(out, item->hint);
        }
        fputc('}', out);
    }
    fputs("]}}", out);
    fclose(out);
    if (!json) return 0;
    emit(json);
    free(json);
    return 1;
}

static int zone_skip(const char *name) {
    static const char *skip[] = {
        "MapPin", "MapButton", "MapDevice", "MapMod", "MapWindow", "MapIcon", "MapFrame",
        "MapOverlay", "MapCheck", "MapHover", "MapTab", "MapSlot", "MapCraft", "MapStash",
        "MapAddon", "MapBorder", "MapPanel", "MapHud", "MapMarker", "MapFragment", "MapKey",
        "MapComplete", "MapObjective", "MapConsole", "MapBackground",
    };
    for (size_t i = 0; i < sizeof(skip) / sizeof(skip[0]); i++) {
        if (strncmp(name, skip[i], strlen(skip[i])) == 0) return 1;
    }
    return 0;
}

static int zone_token(const unsigned char *buf, size_t n, size_t i, char *out) {
    if (i + 8 > n || buf[i] != 'M' || buf[i + 1] || buf[i + 2] != 'a' || buf[i + 3] || buf[i + 4] != 'p' || buf[i + 5]) return 0;
    if (i >= 2) {
        unsigned int prev = (unsigned int)buf[i - 2] | ((unsigned int)buf[i - 1] << 8);
        if (prev >= 48 && prev < 127) return 0;
    }
    unsigned int head = (unsigned int)buf[i + 6] | ((unsigned int)buf[i + 7] << 8);
    if (head < 'A' || head > 'Z') return 0;
    size_t len = 0;
    out[len++] = 'M';
    out[len++] = 'a';
    out[len++] = 'p';
    for (size_t k = i + 6; k + 1 < n && len + 1 < 40; k += 2) {
        unsigned int c = (unsigned int)buf[k] | ((unsigned int)buf[k + 1] << 8);
        if (c == 0) {
            out[len] = '\0';
            return len >= 6;
        }
        int letter = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
        if (!letter) return 0;
        out[len++] = (char)c;
    }
    return 0;
}

static int detect_zone(pid_t pid, int *known, int *in_map) {
    enum { ZONE_SLOTS = 512, ZONE_HITS = 40 };
    *known = 0;
    *in_map = 0;
    typedef struct {
        char name[40];
        int count;
    } ZoneSlot;
    ZoneSlot *slots = calloc(ZONE_SLOTS, sizeof(ZoneSlot));
    if (!slots) return 0;
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    if (!maps) {
        free(slots);
        return 0;
    }
    int timed_out = 0;
    int found = 0;
    char line[1024];
    while (!found && fgets(line, sizeof(line), maps)) {
        if (past_deadline(&start)) {
            timed_out = 1;
            break;
        }
        if (strstr(line, "/") || strstr(line, "[")) continue;
        unsigned long start_addr = 0;
        unsigned long end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (strcmp(perms, "rw-p") != 0) continue;
        if (start_addr < HEAP_LO || end_addr <= start_addr || end_addr > HEAP_HI) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x10000 || size > 0x40000000UL) continue;
        unsigned char *buf = malloc(1 << 20);
        if (!buf) break;
        for (unsigned long off = 0; !found && off < size; off += (1 << 20) - 64) {
            if (past_deadline(&start)) {
                timed_out = 1;
                break;
            }
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            for (size_t i = 0; i + 8 <= want; i += 2) {
                char name[40];
                if (buf[i] != 'M' || !zone_token(buf, want, i, name) || zone_skip(name)) continue;
                int slot = -1;
                int empty = -1;
                int lowest = 0;
                for (int s = 0; s < ZONE_SLOTS; s++) {
                    if (!slots[s].name[0]) {
                        if (empty < 0) empty = s;
                        continue;
                    }
                    if (strcmp(slots[s].name, name) == 0) slot = s;
                    if (slots[s].count < slots[lowest].count) lowest = s;
                }
                if (slot < 0) slot = empty >= 0 ? empty : lowest;
                if (slot != empty && empty < 0 && strcmp(slots[slot].name, name) != 0) {
                    slots[slot].name[0] = '\0';
                    slots[slot].count = 0;
                }
                if (!slots[slot].name[0]) snprintf(slots[slot].name, sizeof(slots[slot].name), "%s", name);
                slots[slot].count++;
                if (slots[slot].count >= ZONE_HITS) found = 1;
            }
        }
        free(buf);
    }
    fclose(maps);
    free(slots);
    if (found) {
        *known = 1;
        *in_map = 1;
        return 1;
    }
    if (!timed_out) {
        *known = 1;
        *in_map = 0;
        return 1;
    }
    return 0;
}

static int decode_player_inventory(pid_t pid, unsigned long image) {
    LiveItem *items = calloc(MAX_ITEMS, sizeof(LiveItem));
    if (!items) return 0;
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    if (!maps) {
        free(items);
        return 0;
    }
    unsigned long chosen = 0;
    int chosen_count = 0;
    char line[1024];
    while (fgets(line, sizeof(line), maps)) {
        if (past_deadline(&start)) break;
        if (strstr(line, "/") || strstr(line, "[")) continue;
        unsigned long start_addr = 0;
        unsigned long end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (strcmp(perms, "rw-p") != 0) continue;
        if (start_addr < HEAP_LO || end_addr <= start_addr || end_addr > HEAP_HI) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x10000 || size > 0x40000000UL) continue;
        unsigned char *buf = malloc(1 << 20);
        if (!buf) break;
        for (unsigned long off = 0; off < size; off += (1 << 20) - 8) {
            if (past_deadline(&start)) break;
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            for (size_t i = 0; i + 8 <= want; i += 4) {
                uint32_t width = 0;
                uint32_t height = 0;
                memcpy(&width, buf + i, 4);
                memcpy(&height, buf + i + 4, 4);
                if (width != 12 || height != 5) continue;
                unsigned long container = start_addr + off + i - GRID_W_OFF;
                if (!heap_ptr(container) || container == chosen) continue;
                unsigned long sentinel = read_u64(pid, container + MAP_OFF);
                if (!heap_ptr(sentinel)) continue;
                unsigned long root = read_u64(pid, sentinel + 8);
                if (!heap_ptr(root)) continue;
                int mark = 0;
                int added = walk_inventory(pid, image, container, 0, items, &mark, MAX_ITEMS);
                if (added > chosen_count) {
                    chosen = container;
                    chosen_count = added;
                }
            }
        }
        free(buf);
    }
    fclose(maps);
    if (!chosen || chosen_count <= 0) {
        free(items);
        return 0;
    }
    LiveTab tab;
    memset(&tab, 0, sizeof(tab));
    snprintf(tab.name, sizeof(tab.name), "Inventory");
    tab.cols = 12;
    tab.rows = 5;
    tab.scanned = 1;
    snprintf(tab.kind, sizeof(tab.kind), "page");
    int nitems = 0;
    walk_inventory(pid, image, chosen, 0, items, &nitems, MAX_ITEMS);
    int ok = emit_inventory_meta(0, 0, 0, &tab, items, nitems);
    free(items);
    return ok;
}

static void json_hex(FILE *out, const unsigned char *buf, size_t n) {
    fputc('"', out);
    for (size_t i = 0; i < n; i++) fprintf(out, "%02x", buf[i]);
    fputc('"', out);
}

static int tab_link_hit(pid_t pid, unsigned long node, LiveTab *tabs, int count, int *which, const char **field) {
    for (int i = 0; i < count; i++) {
        if (heap_ptr(tabs[i].inv) && node == tabs[i].inv) { *which = i; *field = "inv"; return 1; }
        if (heap_ptr(tabs[i].record) && node == tabs[i].record) { *which = i; *field = "record"; return 1; }
        if (!heap_ptr(tabs[i].record)) continue;
        unsigned long a0 = read_u64(pid, tabs[i].record + 0xA0);
        if (heap_ptr(a0) && node == a0) { *which = i; *field = "a0"; return 1; }
        unsigned long widget = read_u64(pid, tabs[i].record + 0x20);
        if (heap_ptr(widget) && node == widget) { *which = i; *field = "widget"; return 1; }
    }
    return 0;
}

static int dump_stash(pid_t pid, unsigned long image, const char *out_path) {
    LiveTab *tabs = calloc(MAX_TABS, sizeof(LiveTab));
    if (!tabs) return 0;
    int ntabs = collect_stash_index(pid, image, tabs, MAX_TABS);
    unsigned long containers[256];
    unsigned long views[256];
    int ncontainers = 0;
    int view_hits = 0;
    unsigned long *seen_hash = calloc(8192, sizeof(unsigned long));
    if (!seen_hash) { free(tabs); return 0; }
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    if (!maps) { free(seen_hash); free(tabs); return 0; }
    unsigned long vtable = image + ITEM_VIEW_RVA;
    unsigned char needle[8];
    memcpy(needle, &vtable, 8);
    char line[1024];
    while (fgets(line, sizeof(line), maps)) {
        if (past_budget(&start, 20)) break;
        if (strstr(line, "/") || strstr(line, "[")) continue;
        unsigned long start_addr = 0, end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (strcmp(perms, "rw-p") != 0) continue;
        if (start_addr < HEAP_LO || end_addr <= start_addr || end_addr > HEAP_HI) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x10000 || size > 0x40000000UL) continue;
        unsigned char *buf = malloc(1 << 20);
        if (!buf) break;
        for (unsigned long off = 0; off < size; off += (1 << 20) - 8) {
            if (past_budget(&start, 20)) break;
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            for (size_t i = 0; i + 8 <= want; i += 8) {
                if (i + 0x198 <= want && ncontainers < 256) {
                    unsigned long maybe = 0;
                    memcpy(&maybe, buf + i, 8);
                    if (in_image(image, maybe)) {
                        uint32_t gw = 0, gh = 0, gn = 0;
                        unsigned long map = 0;
                        memcpy(&gw, buf + i + GRID_W_OFF, 4);
                        memcpy(&gh, buf + i + GRID_H_OFF, 4);
                        memcpy(&gn, buf + i + 0x190, 4);
                        memcpy(&map, buf + i + MAP_OFF, 8);
                        int page = (gw == 12 && gh >= 5 && gh <= 16) || (gw > 12 && gw <= 512 && gh >= 1 && gh <= 16);
                        if (page && gn >= 1 && gn <= 2000 && heap_ptr(map) && maybe == image + CONTAINER_VT_RVA) {
                            unsigned long container = start_addr + off + i;
                            unsigned hash = (unsigned)((container >> 4) & 8191);
                            int probes = 0;
                            while (seen_hash[hash] && seen_hash[hash] != container && probes < 8192) {
                                hash = (hash + 1) & 8191;
                                probes++;
                            }
                            if (probes < 8192 && seen_hash[hash] != container) {
                                seen_hash[hash] = container;
                                containers[ncontainers] = container;
                                views[ncontainers] = 0;
                                ncontainers++;
                            }
                        }
                    }
                }
                if (memcmp(buf + i, needle, 8) != 0) continue;
                unsigned long view = start_addr + off + i;
                unsigned long container = read_u64(pid, view + VIEW_CONTAINER_OFF);
                if (!heap_ptr(container)) continue;
                view_hits++;
                unsigned hash = (unsigned)((container >> 4) & 8191);
                int probes = 0;
                while (seen_hash[hash] && seen_hash[hash] != container && probes < 8192) {
                    hash = (hash + 1) & 8191;
                    probes++;
                }
                if (probes >= 8192 || seen_hash[hash] == container) continue;
                seen_hash[hash] = container;
                uint32_t gw = read_u32(pid, container + GRID_W_OFF);
                uint32_t gh = read_u32(pid, container + GRID_H_OFF);
                uint32_t gn = read_u32(pid, container + 0x190);
                if (gw < 1 || gw > 512 || gh < 1 || gh > 64 || gn > 2000) continue;
                if (!heap_ptr(read_u64(pid, container + MAP_OFF))) continue;
                if (ncontainers >= 256) continue;
                containers[ncontainers] = container;
                views[ncontainers] = view;
                ncontainers++;
            }
        }
        free(buf);
    }
    fclose(maps);
    unsigned long *reach_seen = calloc(16384, sizeof(unsigned long));
    unsigned long reach_q[4096];
    unsigned char reach_d[4096];
    int rq = 0;
    if (reach_seen) {
        for (int i = 0; i < ntabs; i++) {
            unsigned long seeds[3] = {tabs[i].inv, tabs[i].record ? read_u64(pid, tabs[i].record + 0x20) : 0, tabs[i].record ? read_u64(pid, tabs[i].record + 0xA0) : 0};
            for (int s = 0; s < 3; s++) {
                unsigned long p = seeds[s];
                if (!heap_ptr(p) || in_image(image, p) || rq >= 4096) continue;
                unsigned hash = (unsigned)((p >> 4) & 16383);
                int probes = 0;
                while (reach_seen[hash] && reach_seen[hash] != p && probes < 16384) { hash = (hash + 1) & 16383; probes++; }
                if (probes >= 16384 || reach_seen[hash] == p) continue;
                reach_seen[hash] = p;
                reach_q[rq] = p;
                reach_d[rq] = 0;
                rq++;
            }
        }
        for (int qi = 0; qi < rq && qi < 4096; qi++) {
            if (reach_d[qi] >= 5) continue;
            unsigned char body[0x1c0];
            if (!read_mem(pid, reach_q[qi], body, sizeof(body))) continue;
            uint32_t gw = 0, gh = 0, gn = 0;
            memcpy(&gw, body + GRID_W_OFF, 4);
            memcpy(&gh, body + GRID_H_OFF, 4);
            memcpy(&gn, body + 0x190, 4);
            unsigned long map = 0;
            unsigned long bvt = 0;
            memcpy(&map, body + MAP_OFF, 8);
            memcpy(&bvt, body, 8);
            if (gw >= 1 && gw <= 512 && gh >= 1 && gh <= 64 && gn <= 2000 && heap_ptr(map) && bvt == image + CONTAINER_VT_RVA && ncontainers < 256) {
                int known = 0;
                for (int c = 0; c < ncontainers; c++) if (containers[c] == reach_q[qi]) known = 1;
                if (!known) {
                    containers[ncontainers] = reach_q[qi];
                    views[ncontainers] = 0;
                    ncontainers++;
                }
            }
            for (unsigned off = 0; off + 8 <= sizeof(body) && rq < 4096; off += 8) {
                unsigned long child = 0;
                memcpy(&child, body + off, 8);
                if (!heap_ptr(child) || in_image(image, child)) continue;
                unsigned hash = (unsigned)((child >> 4) & 16383);
                int probes = 0;
                while (reach_seen[hash] && reach_seen[hash] != child && probes < 16384) { hash = (hash + 1) & 16383; probes++; }
                if (probes >= 16384 || reach_seen[hash] == child) continue;
                reach_seen[hash] = child;
                reach_q[rq] = child;
                reach_d[rq] = (unsigned char)(reach_d[qi] + 1);
                rq++;
            }
        }
    }
    free(reach_seen);
    unsigned long ref_at[256][8];
    int ref_n[256];
    memset(ref_n, 0, sizeof(ref_n));
    maps = fopen(path, "r");
    if (maps && ncontainers > 0) {
        while (fgets(line, sizeof(line), maps)) {
            if (strstr(line, "/") || strstr(line, "[")) continue;
            unsigned long start_addr = 0, end_addr = 0;
            char perms[8];
            if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
            if (strcmp(perms, "rw-p") != 0) continue;
            if (start_addr < HEAP_LO || end_addr <= start_addr || end_addr > HEAP_HI) continue;
            unsigned long size = end_addr - start_addr;
            if (size < 0x10000 || size > 0x40000000UL) continue;
            unsigned char *buf = malloc(1 << 20);
            if (!buf) break;
            for (unsigned long off = 0; off < size; off += (1 << 20) - 8) {
                size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
                if (!read_mem(pid, start_addr + off, buf, want)) continue;
                for (size_t i = 0; i + 8 <= want; i += 8) {
                    unsigned long value = 0;
                    memcpy(&value, buf + i, 8);
                    for (int c = 0; c < ncontainers; c++) {
                        if (value != containers[c] || ref_n[c] >= 8) continue;
                        ref_at[c][ref_n[c]++] = start_addr + off + i;
                    }
                }
            }
            free(buf);
        }
        fclose(maps);
    }
    FILE *out = fopen(out_path, "w");
    if (!out) { free(seen_hash); free(tabs); return 0; }
    fprintf(out, "{\"pid\":%d,\"image\":\"%lx\",\"viewHits\":%d,\"pages\":%d,\"tabs\":[", (int)pid, image, view_hits, ncontainers);
    for (int i = 0; i < ntabs; i++) {
        if (i) fputc(',', out);
        fputs("{\"name\":", out);
        json_string(out, tabs[i].name);
        fprintf(out, ",\"kind\":");
        json_string(out, tabs[i].kind);
        fprintf(out, ",\"inv\":\"%lx\",\"record\":\"%lx\",\"a0\":\"%lx\",\"widget\":\"%lx\",\"raw\":",
                tabs[i].inv, tabs[i].record,
                heap_ptr(tabs[i].record) ? read_u64(pid, tabs[i].record + 0xA0) : 0,
                heap_ptr(tabs[i].record) ? read_u64(pid, tabs[i].record + 0x20) : 0);
        unsigned char raw[0xE0];
        memset(raw, 0, sizeof(raw));
        if (heap_ptr(tabs[i].record) && tabs[i].record >= 0x20) read_mem(pid, tabs[i].record - 0x20, raw, sizeof(raw));
        json_hex(out, raw, sizeof(raw));
        fputc('}', out);
    }
    fputs("],\"containers\":[", out);
    LiveItem *items = calloc(800, sizeof(LiveItem));
    for (int c = 0; c < ncontainers; c++) {
        if (c) fputc(',', out);
        unsigned long container = containers[c];
        unsigned long view = views[c];
        uint32_t gw = read_u32(pid, container + GRID_W_OFF);
        uint32_t gh = read_u32(pid, container + GRID_H_OFF);
        uint32_t gn = read_u32(pid, container + 0x190);
        unsigned long vt = read_u64(pid, container);
        int linked = tab_from_view(pid, view, tabs, ntabs);
        fprintf(out, "{\"at\":\"%lx\",\"w\":%u,\"h\":%u,\"n\":%u,\"vt\":\"%lx\",\"linked\":%d,\"refs\":[", container, gw, gh, gn, in_image(image, vt) ? vt - image : 0, linked);
        for (int r = 0; r < ref_n[c]; r++) fprintf(out, "%s\"%lx\"", r ? "," : "", ref_at[c][r]);
        fputs("],\"owners\":[", out);
        for (int r = 0; r < ref_n[c]; r++) {
            unsigned char win[0xC0];
            memset(win, 0, sizeof(win));
            if (ref_at[c][r] >= 0x40) read_mem(pid, ref_at[c][r] - 0x40, win, sizeof(win));
            if (r) fputc(',', out);
            json_hex(out, win, sizeof(win));
        }
        fputs("],\"chain\":[", out);
        unsigned long node = view ? view_object(pid, view) : container;
        for (int depth = 0; depth < 16 && heap_ptr(node); depth++) {
            int which = -1;
            const char *field = "";
            tab_link_hit(pid, node, tabs, ntabs, &which, &field);
            unsigned long next = read_u64(pid, node + 0xB8);
            unsigned long nvt = read_u64(pid, node);
            if (depth) fputc(',', out);
            fprintf(out, "{\"d\":%d,\"vt\":\"%lx\",\"tab\":%d,\"field\":", depth, in_image(image, nvt) ? nvt - image : 0, which);
            json_string(out, field);
            unsigned char head[0x40];
            memset(head, 0, sizeof(head));
            read_mem(pid, node, head, sizeof(head));
            fputs(",\"head\":", out);
            json_hex(out, head, sizeof(head));
            fputc('}', out);
            if (!heap_ptr(next) || next == node) break;
            node = next;
        }
        fputs("],\"items\":[", out);
        int nitems = 0;
        if (items) walk_inventory(pid, image, container, 0, items, &nitems, 800);
        for (int i = 0; i < nitems; i++) {
            if (i) fputc(',', out);
            fputs("{\"base\":", out);
            json_string(out, items[i].base);
            fputs(",\"name\":", out);
            json_string(out, items[i].name);
            fputs(",\"class\":", out);
            json_string(out, items[i].item_class);
            fprintf(out, ",\"stack\":%d,\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d}", items[i].stack, items[i].x, items[i].y, items[i].w, items[i].h);
        }
        fputs("]}", out);
    }
    fputs("]}\n", out);
    fclose(out);
    free(items);
    free(seen_hash);
    free(tabs);
    fprintf(stderr, "dump tabs %d views %d pages %d reach %d -> %s\n", ntabs, view_hits, ncontainers, rq, out_path);
    return 1;
}

int main(int argc, char **argv) {
    int inventory_mode = 0;
    int area_mode = 0;
    const char *dump_path = NULL;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--inventory") == 0) inventory_mode = 1;
        if (strcmp(argv[i], "--area") == 0) area_mode = 1;
        if (strcmp(argv[i], "--dump") == 0 && i + 1 < argc) dump_path = argv[++i];
    }
    int pid = find_game_pid();
    if (!pid) {
        emit("{\"state\":\"closed\",\"reason\":\"game_not_running\"}");
        return 0;
    }
    unsigned long base = module_base((pid_t)pid);
    if (!base) {
        printf("{\"state\":\"error\",\"message\":\"Found Path of Exile (pid %d) but not its executable mapping.\"}\n", pid);
        return 0;
    }
    if (!can_read((pid_t)pid, base)) {
        if (errno == EPERM || errno == EACCES) {
            printf("{\"state\":\"error\",\"message\":\"Read-only attach was denied for pid %d (ptrace_scope). See the SteamOS section of README.md. Nothing was clicked or changed in game.\"}\n", pid);
            return 0;
        }
        printf("{\"state\":\"error\",\"message\":\"Could not read the game process (pid %d, errno %d).\"}\n", pid, errno);
        return 0;
    }
    char comm[64];
    if (!read_comm((pid_t)pid, comm, sizeof(comm))) snprintf(comm, sizeof(comm), "game");
    if (area_mode) {
        int known = 0;
        int in_map = 0;
        detect_zone((pid_t)pid, &known, &in_map);
        if (!known) emit("{\"state\":\"area\",\"inMap\":null}");
        else printf("{\"state\":\"area\",\"inMap\":%s}\n", in_map ? "true" : "false");
        return 0;
    }
    if (dump_path) {
        if (!dump_stash((pid_t)pid, base, dump_path)) {
            printf("{\"state\":\"error\",\"message\":\"Could not write the stash snapshot.\"}\n");
            return 1;
        }
        printf("{\"state\":\"dumped\"}\n");
        return 0;
    }
    if (inventory_mode) {
        if (decode_player_inventory((pid_t)pid, base)) return 0;
        printf("{\"state\":\"probe\",\"message\":\"Could not read the main inventory grid. Stand in-game with your bags visible, then try Force check.\"}\n");
        return 0;
    }
    if (decode_stash((pid_t)pid, base)) return 0;
    printf("{\"state\":\"probe\",\"message\":\"Read-only attach succeeded for pid %d (%s) at 0x%lx. The personal stash was not found in memory. Open it in game, then scan again. Nothing was clicked or changed.\"}\n",
           pid, comm, base);
    return 0;
}
