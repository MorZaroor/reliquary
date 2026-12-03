#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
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
        if (!strstr(line, "PathOfExile") && !strstr(line, "Path of Exile")) continue;
        if (!strstr(line, "r-xp") && !strstr(line, "r--p") && !strstr(line, "rwxp")) continue;
        if (strstr(line, "Path of Exile") && !strstr(line, "PathOfExile") && !strstr(line, ".exe")) continue;
        base = strtoul(line, NULL, 16);
        if (base) break;
    }
    fclose(file);
    return base;
}

#define HEAP_LO 0x10000000000UL
#define HEAP_HI 0x800000000000UL
#define IMAGE_SIZE 0x4cba000UL
#define PREFERRED_BASE 0x140000000UL
#define ITEM_VIEW_RVA 0x33CAF50UL
#define PARENT_OFF 0xB8UL
#define VIEW_CONTAINER_OFF 0x740UL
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

static int past_deadline(const struct timespec *start) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    long sec = now.tv_sec - start->tv_sec;
    return sec > 12;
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

static void class_from_path(const char *path, char *out, size_t out_len) {
    if (strstr(path, "TowerAugment") || strstr(path, "Tablet")) {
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
    if (strstr(path, "/Currency/")) return "currency";
    if (strstr(path, "/Gems/")) return "gem";
    if (strstr(path, "Tablet") || strstr(path, "TowerAugment")) return "tablet";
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
    if (strstr(path, "/Currency/")) snprintf(out->rarity, sizeof(out->rarity), "Currency");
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
    return 1;
}

static int walk_inventory(pid_t pid, unsigned long image, unsigned long container, int tab, LiveItem *items, int *count, int max_items) {
    int width = (int)read_u32(pid, container + GRID_W_OFF);
    int height = (int)read_u32(pid, container + GRID_H_OFF);
    if (width <= 0 || height <= 0 || width > 256 || height > 256) {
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
        fputc('}', out);
    }
    fputs("]}}", out);
    fclose(out);
    if (!json) return 0;
    emit(json);
    free(json);
    return 1;
}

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
    return *w > 0 && *h > 0 && *w <= 256 && *h <= 256;
}

#define SIDEBAR_STRIDE 0x90UL
#define FOLDER_LINK_OFF 0xB80UL

static void tab_color(pid_t pid, unsigned long at, char *out, size_t out_len) {
    uint32_t bgra = read_u32(pid, at + 0x20);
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
    if (!heap_ptr(at) || read_u64(pid, at + 0x28) != marker) return 0;
    return read_wstring(pid, at, name, name_len);
}

static int fill_sidebar(pid_t pid, unsigned long anchor, LiveTab *tabs, int max_tabs) {
    unsigned long marker = read_u64(pid, anchor + 0x28);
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
        tab->kind_ptr = read_u64(pid, at + 0x30);
        tab->inv = read_u64(pid, at + 0x80);
        tab->link = heap_ptr(tab->inv) ? tab->inv + FOLDER_LINK_OFF : 0;
    }
    return count;
}

typedef struct {
    unsigned char bytes[80];
    size_t nbytes;
    unsigned len;
    unsigned long addrs[8];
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

static int scan_containing(pid_t pid, unsigned long needle, int (*fn)(unsigned char *, unsigned long, size_t, void *), void *ctx) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/maps", (int)pid);
    FILE *maps = fopen(path, "r");
    if (!maps) return 0;
    char line[1024];
    int stop = 0;
    while (!stop && fgets(line, sizeof(line), maps)) {
        unsigned long start_addr = 0;
        unsigned long end_addr = 0;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &start_addr, &end_addr, perms) != 3) continue;
        if (needle < start_addr || needle >= end_addr) continue;
        unsigned long size = end_addr - start_addr;
        if (size < 0x1000 || size > 0x40000000UL) break;
        unsigned char *buf = malloc(1 << 20);
        if (!buf) break;
        for (unsigned long off = 0; off < size && !stop; off += (1 << 20) - 8) {
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            stop = fn(buf, start_addr + off, want, ctx);
        }
        free(buf);
        break;
    }
    fclose(maps);
    return stop;
}

static int on_locator_chunk(unsigned char *buf, unsigned long base, size_t len, void *ctx) {
    LocatorScan *scan = ctx;
    for (int n = 0; n < scan->nlocs; n++) {
        Locator *loc = &scan->locs[n];
        if (loc->naddrs >= 8 || len < loc->nbytes) continue;
        for (size_t i = 0; i + loc->nbytes <= len && loc->naddrs < 8; i += 2) {
            if (memcmp(buf + i, loc->bytes, loc->nbytes) != 0) continue;
            unsigned long addr = base + i;
            int seen = 0;
            for (int a = 0; a < loc->naddrs; a++) {
                if (loc->addrs[a] == addr) seen = 1;
            }
            if (!seen) loc->addrs[loc->naddrs++] = addr;
        }
    }
    return 0;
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
        unsigned long marker = read_u64(scan->pid, header + 0x28);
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
    char name[96];
} FoundChild;

typedef struct {
    pid_t pid;
    unsigned long objects[64];
    int owners[64];
    int nobjects;
    FoundChild children[64];
    int nchildren;
} ChildHunt;

static int all_digits(const char *text) {
    if (!text || !text[0]) return 0;
    for (const char *p = text; *p; p++) {
        if (*p < '0' || *p > '9') return 0;
    }
    return 1;
}

static int on_child_chunk(unsigned char *buf, unsigned long base, size_t len, void *ctx) {
    ChildHunt *hunt = ctx;
    for (size_t i = 0; i + 8 <= len && hunt->nchildren < 64; i += 8) {
        unsigned long value = 0;
        memcpy(&value, buf + i, 8);
        int owner = -1;
        for (int o = 0; o < hunt->nobjects; o++) {
            if (hunt->objects[o] == value) {
                owner = hunt->owners[o];
                break;
            }
        }
        if (owner < 0) continue;
        unsigned long child = base + i - 0x38;
        if (!heap_ptr(child)) continue;
        char name[96];
        if (!read_wstring(hunt->pid, child, name, sizeof(name))) continue;
        if (!all_digits(name) || strlen(name) > 4) continue;
        int seen = 0;
        for (int c = 0; c < hunt->nchildren; c++) {
            if (hunt->children[c].parent == owner && strcmp(hunt->children[c].name, name) == 0) seen = 1;
        }
        if (seen) continue;
        FoundChild *out = &hunt->children[hunt->nchildren++];
        out->parent = owner;
        out->addr = child;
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

static int tab_from_view(pid_t pid, unsigned long view, LiveTab *tabs, int count) {
    int parent_hit = -1;
    unsigned long node = view;
    for (int depth = 0; depth < 24 && heap_ptr(node); depth++) {
        for (int i = 0; i < count; i++) {
            int match = (heap_ptr(tabs[i].inv) && node == tabs[i].inv) || (heap_ptr(tabs[i].record) && node == tabs[i].record);
            if (!match) continue;
            if (tabs[i].folder[0]) return i;
            if (parent_hit < 0) parent_hit = i;
        }
        unsigned long next = read_u64(pid, node + 0xB8);
        if (!heap_ptr(next) || next == node) break;
        node = next;
    }
    return parent_hit;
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
    unsigned long node = view;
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
    node = view;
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
    static const char *locators[] = {"Boss/Tablets", "Essences&Currency", "Belts&Jewels", "Trial&Trash", "Frodo shit"};
    Locator locs[5];
    for (int i = 0; i < 5; i++) add_locator(&locs[i], locators[i]);
    LocatorScan located = {.pid = pid, .locs = locs, .nlocs = 5, .image = image, .anchor = 0};
    scan_maps(pid, on_locator_chunk, &located);
    int hits = 0;
    for (int i = 0; i < 5; i++) hits += locs[i].naddrs;
    if (!hits) return 0;
    scan_maps(pid, on_entry_chunk, &located);
    if (!located.anchor) return 0;
    LiveTab parents[MAX_TABS];
    int nparents = fill_sidebar(pid, located.anchor, parents, MAX_TABS);
    if (nparents < 8 || nparents > max_tabs) return 0;

    int folderish[MAX_TABS];
    memset(folderish, 0, sizeof(folderish));
    ChildHunt children_hunt;
    memset(&children_hunt, 0, sizeof(children_hunt));
    children_hunt.pid = pid;
    for (int i = 0; i < nparents; i++) {
        int owned = 0;
        for (int j = 0; j < nparents; j++) {
            if (parents[j].inv == parents[i].link) owned = 1;
        }
        if (owned || !heap_ptr(parents[i].link)) continue;
        folderish[i] = 1;
        unsigned long parent = read_u64(pid, parents[i].link + 0xb8);
        if (!heap_ptr(parent) || children_hunt.nobjects >= 64) continue;
        children_hunt.objects[children_hunt.nobjects] = parent;
        children_hunt.owners[children_hunt.nobjects] = i;
        children_hunt.nobjects++;
    }
    if (children_hunt.nobjects) scan_containing(pid, located.anchor, on_child_chunk, &children_hunt);

    unsigned long folder_kind = majority_kind(parents, nparents, folderish);
    int premium_member[MAX_TABS];
    for (int i = 0; i < nparents; i++) premium_member[i] = !(folder_kind && parents[i].kind_ptr == folder_kind);
    unsigned long premium_kind = majority_kind(parents, nparents, premium_member);
    for (int i = 0; i < nparents; i++) {
        const char *kind = "special";
        if (folder_kind && parents[i].kind_ptr == folder_kind) kind = "folder";
        else if (premium_kind && parents[i].kind_ptr == premium_kind) kind = "premium";
        snprintf(parents[i].kind, sizeof(parents[i].kind), "%s", kind);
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
        qsort(mine, (size_t)nmine, sizeof(mine[0]), cmp_child);
        for (int c = 0; c < nmine && out < max_tabs; c++) {
            LiveTab *child = &tabs[out++];
            memset(child, 0, sizeof(*child));
            snprintf(child->name, sizeof(child->name), "%s", mine[c].name);
            memcpy(child->folder, parents[i].name, sizeof(child->folder));
            snprintf(child->color, sizeof(child->color), "%s", parents[i].color);
            snprintf(child->kind, sizeof(child->kind), "normal");
            child->record = mine[c].addr;
        }
    }
    return out;
}

static int has_text(const char *text, const char *needle) {
    return text && text[0] && needle && strstr(text, needle) != NULL;
}

static int fragment_title(const char *name) {
    return has_text(name, "Fragment") || has_text(name, "Splinter") || has_text(name, "Trialmaster") || has_text(name, "Breachstone") || has_text(name, "Fate");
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
        if (has_text(base, "Tablet") || has_text(title, "Tablet")) {
            const char *kind_title = has_text(base, "Tablet") ? base : title;
            tablet++;
            snprintf(kind, sizeof(kind), "%s", kind_title);
            char *suffix = strstr(kind, " Tablet");
            if (suffix) *suffix = '\0';
        } else if (has_text(base, "Barya") || has_text(title, "Barya")) {
            trial++;
            snprintf(kind, sizeof(kind), "Sekhemas");
        } else if (has_text(base, "Ultimatum") || has_text(title, "Ultimatum")) {
            trial++;
            snprintf(kind, sizeof(kind), "Chaos");
        } else if (fragment_title(base) || fragment_title(title)) {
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

static void attach_boss_pages(pid_t pid, unsigned long image, LiveTab *tabs, int *ntabs, unsigned long *containers, unsigned long *views, int seen_count, LiveItem *items, int *nitems) {
    int boss = -1;
    for (int i = 0; i < *ntabs; i++) {
        if (!tabs[i].folder[0] && strcmp(tabs[i].name, "Boss/Tablets") == 0) boss = i;
    }
    if (boss < 0) return;
    typedef struct {
        int slot, rank, width, height;
        char section[24];
        char name[32];
    } PageCand;
    PageCand cands[24];
    int ncands = 0;
    for (int s = 0; s < seen_count && ncands < 24; s++) {
        int width = 0;
        int height = 0;
        if (!wide_grid(pid, containers[s], &width, &height)) continue;
        if (!((width == 12 && height == 8) || (width == 18 && height == 6))) continue;
        int owner = tab_from_view(pid, views[s], tabs, *ntabs);
        if (owner >= 0 && owner != boss) continue;
        int mark = *nitems;
        walk_inventory(pid, image, containers[s], 0, items, nitems, MAX_ITEMS);
        int added = *nitems - mark;
        char section[24];
        char name[32];
        int ok = added > 0 && classify_page(items + mark, added, section, sizeof(section), name, sizeof(name));
        *nitems = mark;
        if (!ok) continue;
        PageCand *cand = &cands[ncands++];
        cand->slot = s;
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
        snprintf(tab->folder, sizeof(tab->folder), "Boss/Tablets");
        snprintf(tab->group, sizeof(tab->group), "%s", cands[c].section);
        snprintf(tab->kind, sizeof(tab->kind), "page");
        snprintf(tab->color, sizeof(tab->color), "%s", tabs[boss].color);
        tab->cols = cands[c].width;
        tab->rows = cands[c].height;
        tab->container = containers[cands[c].slot];
        int before = *nitems;
        walk_inventory(pid, image, tab->container, page, items, nitems, MAX_ITEMS);
        tab->item_count = *nitems - before;
        if (tab->item_count <= 0) continue;
        tab->scanned = 1;
        (*ntabs)++;
        made++;
    }
    if (made) {
        tabs[boss].scanned = 1;
        tabs[boss].cols = 0;
        tabs[boss].rows = 0;
        tabs[boss].item_count = 0;
    }
}

static int decode_stash(pid_t pid, unsigned long image) {
    unsigned long vtable = image + ITEM_VIEW_RVA;
    unsigned long first = read_u64(pid, vtable);
    if (first < image || first >= image + IMAGE_SIZE) return 0;
    unsigned char needle[8];
    memcpy(needle, &vtable, 8);
    LiveItem *items = calloc(MAX_ITEMS, sizeof(LiveItem));
    LiveTab *tabs = calloc(MAX_TABS, sizeof(LiveTab));
    if (!items || !tabs) {
        free(items);
        free(tabs);
        return 0;
    }
    int index_count = collect_stash_index(pid, image, tabs, MAX_TABS);
    unsigned long stc_begin = 0;
    int visible = -1;
    int tab_count = 0;
    unsigned long open_container = 0;
    unsigned long tablet_container = 0;
    int folder_named = 0;
    static const unsigned char boss_utf16[] = {
        'B', 0, 'o', 0, 's', 0, 's', 0, '/', 0, 'T', 0, 'a', 0, 'b', 0, 'l', 0, 'e', 0, 't', 0, 's', 0, 0, 0
    };
    unsigned long seen_containers[128];
    unsigned long seen_view_at[128];
    int seen_views[128];
    int seen_count = 0;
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
    while (!stc_begin && fgets(line, sizeof(line), maps)) {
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
        for (unsigned long off = 0; off < size && !stc_begin; off += (1 << 20) - 8) {
            if (past_deadline(&start)) break;
            size_t want = (size_t)((size - off) > (1 << 20) ? (1 << 20) : (size - off));
            if (!read_mem(pid, start_addr + off, buf, want)) continue;
            if (!folder_named) {
                for (size_t j = 0; j + sizeof(boss_utf16) <= want; j += 2) {
                    if (memcmp(buf + j, boss_utf16, sizeof(boss_utf16)) != 0) continue;
                    folder_named = 1;
                    break;
                }
            }
            for (size_t i = 0; i + 8 <= want; i += 8) {
                if (memcmp(buf + i, needle, 8) != 0) continue;
                unsigned long view = start_addr + off + i;
                unsigned long container = read_u64(pid, view + VIEW_CONTAINER_OFF);
                if (!heap_ptr(container)) continue;
                int slot = -1;
                for (int s = 0; s < seen_count; s++) {
                    if (seen_containers[s] == container) slot = s;
                }
                if (slot < 0) {
                    if (seen_count >= 128) continue;
                    slot = seen_count++;
                    seen_containers[slot] = container;
                    seen_view_at[slot] = view;
                    seen_views[slot] = 0;
                }
                seen_views[slot]++;
            }
        }
        free(buf);
    }
    fclose(maps);
    for (int s = 0; s < seen_count && !stc_begin; s++) {
        int width = 0;
        int height = 0;
        int known_grid = grid_of(pid, seen_containers[s], &width, &height);
        if (known_grid && width == 12 && height == 8 && seen_views[s] >= 8) tablet_container = seen_containers[s];
    }
    if (index_count >= 8) {
        int nitems = 0;
        int chosen[MAX_TABS];
        int chosen_views[MAX_TABS];
        for (int i = 0; i < index_count; i++) {
            chosen[i] = -1;
            chosen_views[i] = -1;
        }
        for (int s = 0; s < seen_count; s++) {
            int width = 0;
            int height = 0;
            int known_grid = wide_grid(pid, seen_containers[s], &width, &height);
            if (known_grid && ((width == 12 && height == 5) || (width == 5 && height == 2))) continue;
            int tab = tab_from_view(pid, seen_view_at[s], tabs, index_count);
            if (tab < 0) continue;
            tab = page_for_container(pid, tabs, index_count, tab, seen_containers[s], seen_view_at[s]);
            if (strcmp(tabs[tab].kind, "folder") == 0) continue;
            if (!tabs[tab].folder[0] && strcmp(tabs[tab].name, "Boss/Tablets") == 0) continue;
            if (seen_views[s] > chosen_views[tab]) {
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
            if (tabs[i].item_count > 0) tabs[i].scanned = 1;
        }
        int tab_total = index_count;
        attach_boss_pages(pid, image, tabs, &tab_total, seen_containers, seen_view_at, seen_count, items, &nitems);
        int emitted = emit_snapshot(pid, tabs, tab_total, items, nitems);
        free(items);
        free(tabs);
        return emitted;
    }
    if (!stc_begin || visible < 0) {
        if (!tablet_container) {
            free(items);
            free(tabs);
            return 0;
        }
        snprintf(tabs[0].name, sizeof(tabs[0].name), "Tablets");
        if (folder_named) snprintf(tabs[0].folder, sizeof(tabs[0].folder), "Boss/Tablets");
        tabs[0].scanned = 1;
        tabs[0].container = tablet_container;
        int width = 0;
        int height = 0;
        if (!grid_of(pid, tablet_container, &width, &height)) {
            width = 12;
            height = 8;
        }
        tabs[0].cols = width;
        tabs[0].rows = height;
        int nitems = 0;
        int real = walk_inventory(pid, image, tablet_container, 0, items, &nitems, MAX_ITEMS);
        int emitted = real > 0 ? emit_snapshot(pid, tabs, 1, items, nitems) : 0;
        free(items);
        free(tabs);
        return emitted;
    }
    int named = 0;
    for (int i = 0; i < tab_count; i++) {
        unsigned long entry = stc_begin + (unsigned long)i * STC_STRIDE;
        char name[96];
        if (!read_wstring(pid, entry, name, sizeof(name))) snprintf(name, sizeof(name), "Tab %d", i + 1);
        else named++;
        snprintf(tabs[i].name, sizeof(tabs[i].name), "%s", name);
        tabs[i].cols = 12;
        tabs[i].rows = 12;
        unsigned long inv = (i == visible) ? open_container : read_u64(pid, entry + STC_INV_OFF);
        int width = 0;
        int height = 0;
        if (!grid_of(pid, inv, &width, &height) || (width == 12 && height == 5)) continue;
        tabs[i].cols = width;
        tabs[i].rows = height;
        tabs[i].container = inv;
    }
    if (!named) {
        free(items);
        free(tabs);
        return 0;
    }
    int nitems = 0;
    int real = 0;
    for (int i = 0; i < tab_count; i++) {
        if (!tabs[i].container) continue;
        int before = nitems;
        walk_inventory(pid, image, tabs[i].container, i, items, &nitems, MAX_ITEMS);
        tabs[i].item_count = nitems - before;
        real += tabs[i].item_count;
    }
    int emitted = 0;
    if (real > 0) emitted = emit_snapshot(pid, tabs, tab_count, items, nitems);
    free(items);
    free(tabs);
    return emitted;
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
    int in_map_known = 0;
    int in_map = 0;
    detect_zone(pid, &in_map_known, &in_map);
    int ok = emit_inventory_meta(0, in_map_known, in_map, &tab, items, nitems);
    free(items);
    return ok;
}

int main(int argc, char **argv) {
    int inventory_mode = 0;
    int area_mode = 0;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--inventory") == 0) inventory_mode = 1;
        if (strcmp(argv[i], "--area") == 0) area_mode = 1;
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
    if (inventory_mode) {
        if (decode_player_inventory((pid_t)pid, base)) return 0;
        printf("{\"state\":\"probe\",\"message\":\"Could not read the main inventory grid. Stand in-game with your bags visible, then try Force check.\"}\n");
        return 0;
    }
    unsigned long vtable = base + ITEM_VIEW_RVA;
    unsigned long slot = read_u64((pid_t)pid, vtable);
    if (slot < base || slot >= base + IMAGE_SIZE) {
        printf("{\"state\":\"probe\",\"message\":\"Read-only attach succeeded for pid %d (%s) at 0x%lx. This client build does not match the stash layout reference, so tabs were not decoded and nothing in game was changed.\"}\n",
               pid, comm, base);
        return 0;
    }
    if (decode_stash((pid_t)pid, base)) return 0;
    printf("{\"state\":\"probe\",\"message\":\"Read-only attach succeeded for pid %d (%s) at 0x%lx. The personal stash was not found in memory. Open it in game, then scan again. Nothing was clicked or changed.\"}\n",
           pid, comm, base);
    return 0;
}
