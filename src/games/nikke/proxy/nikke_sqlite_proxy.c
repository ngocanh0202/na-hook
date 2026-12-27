/*
 * na-hook: sqlite3.dll proxy for NIKKE PC.
 *
 * NIKKE signs its locale tables (.nds, Ed25519) and refuses an edited one, so na-hook leaves them
 * alone. This DLL takes the place of the game's sqlite3.dll. When the game opens
 * saus/raw/<hash>.lsc and na-hook-vi/<hash>.db exists next to this DLL, that translated database is
 * opened instead. Every other call goes to the original library, kept as sqlite3_orig.dll.
 *
 * Files in raw/ are named after their content: after a game update a changed table has another name,
 * no longer matches, and the game shows its own English instead of an outdated translation.
 *
 * It only reads files and writes one log. It does not touch other modules or hide itself.
 * Build: node src/games/nikke/proxy/build.js (see that file). Exports: nikke_sqlite_proxy.def.
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <string.h>
#include <wchar.h>

#define PATHS 2048
#define SQLITE_OK 0
#define SQLITE_CANTOPEN 14
#define OPEN_READONLY 0x1
#define OPEN_MUTEX_FLAGS 0x18000 /* NOMUTEX | FULLMUTEX */

typedef struct sqlite3 sqlite3;
typedef int (*open_fn)(const char *, sqlite3 **);
typedef int (*open16_fn)(const void *, sqlite3 **);
typedef int (*open_v2_fn)(const char *, sqlite3 **, int, const char *);
typedef int (*close_fn)(sqlite3 *);

static open_fn real_open;
static open16_fn real_open16;
static open_v2_fn real_open_v2;
static close_fn real_close;
static wchar_t folder[PATHS]; /* folder of this DLL */
static wchar_t log_file[PATHS];
static SRWLOCK log_lock = SRWLOCK_INIT;

static void note(DWORD disposition, const char *text, const char *detail) {
    char line[256];
    DWORD written;
    HANDLE file;
    int size;
    if (!log_file[0]) return;
    size = snprintf(line, sizeof line, "%s %s\r\n", text, detail);
    if (size <= 0 || size >= (int)sizeof line) return;
    AcquireSRWLockExclusive(&log_lock);
    file = CreateFileW(log_file, FILE_APPEND_DATA, FILE_SHARE_READ, NULL, disposition, FILE_ATTRIBUTE_NORMAL, NULL);
    if (file != INVALID_HANDLE_VALUE) {
        WriteFile(file, line, (DWORD)size, &written, NULL);
        CloseHandle(file);
    }
    ReleaseSRWLockExclusive(&log_lock);
}

/* "ndb:C:\...\<32 hex digits>.lsc" -> the 32 digits; 0 for any other name. */
static int table_hash(const char *name, char hash[33]) {
    const char *base = name, *p;
    int i;
    if (!name) return 0;
    for (p = name; *p; p++)
        if (*p == '/' || *p == '\\' || *p == ':') base = p + 1;
    for (i = 0; i < 32; i++) {
        char c = base[i];
        if (c >= 'A' && c <= 'F') c = (char)(c + 32);
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return 0;
        hash[i] = c;
    }
    hash[32] = 0;
    return strncmp(base + 32, ".lsc", 4) == 0 && (base[36] == 0 || base[36] == '?');
}

/* Opens the translated database for this name. 0 = there is none (or it does not open): use the original. */
static int open_translated(const char *name, sqlite3 **db, int flags) {
    char hash[33], utf8[PATHS * 3];
    wchar_t path[PATHS];
    if (!db || !real_open_v2 || !table_hash(name, hash)) return 0;
    if (_snwprintf(path, PATHS - 1, L"%ls\\na-hook-vi\\%hs.db", folder, hash) < 0) return 0;
    path[PATHS - 1] = 0;
    if (GetFileAttributesW(path) == INVALID_FILE_ATTRIBUTES) return 0;
    if (!WideCharToMultiByte(CP_UTF8, 0, path, -1, utf8, sizeof utf8, NULL, NULL)) return 0;
    if (real_open_v2(utf8, db, OPEN_READONLY | (flags & OPEN_MUTEX_FLAGS), NULL) != SQLITE_OK) {
        if (*db && real_close) real_close(*db);
        *db = NULL;
        note(OPEN_ALWAYS, "failed", hash);
        return 0;
    }
    note(OPEN_ALWAYS, "opened", hash);
    return 1;
}

int sqlite3_open_v2(const char *name, sqlite3 **db, int flags, const char *vfs) {
    if (open_translated(name, db, flags)) return SQLITE_OK;
    return real_open_v2 ? real_open_v2(name, db, flags, vfs) : SQLITE_CANTOPEN;
}

int sqlite3_open(const char *name, sqlite3 **db) {
    if (open_translated(name, db, 0)) return SQLITE_OK;
    return real_open ? real_open(name, db) : SQLITE_CANTOPEN;
}

int sqlite3_open16(const void *name, sqlite3 **db) {
    char utf8[PATHS * 3];
    if (name && WideCharToMultiByte(CP_UTF8, 0, name, -1, utf8, sizeof utf8, NULL, NULL) &&
        open_translated(utf8, db, 0)) return SQLITE_OK;
    return real_open16 ? real_open16(name, db) : SQLITE_CANTOPEN;
}

BOOL WINAPI DllMain(HINSTANCE self, DWORD reason, LPVOID reserved) {
    wchar_t path[PATHS], *slash;
    HMODULE original;
    DWORD size;
    (void)reserved;
    if (reason != DLL_PROCESS_ATTACH) return TRUE;
    DisableThreadLibraryCalls(self);
    size = GetModuleFileNameW(self, folder, PATHS);
    if (!size || size >= PATHS || !(slash = wcsrchr(folder, L'\\'))) return FALSE;
    *slash = 0;
    /* Loaded by full path before any export is resolved: the forwarders in the .def file then find
       it by name, whatever the DLL search order of the process is. It only imports system DLLs. */
    if (_snwprintf(path, PATHS - 1, L"%ls\\sqlite3_orig.dll", folder) < 0) return FALSE;
    path[PATHS - 1] = 0;
    original = LoadLibraryW(path);
    if (!original) return FALSE;
    real_open = (open_fn)(void *)GetProcAddress(original, "sqlite3_open");
    real_open16 = (open16_fn)(void *)GetProcAddress(original, "sqlite3_open16");
    real_open_v2 = (open_v2_fn)(void *)GetProcAddress(original, "sqlite3_open_v2");
    real_close = (close_fn)(void *)GetProcAddress(original, "sqlite3_close");
    size = GetEnvironmentVariableW(L"LOCALAPPDATA", path, PATHS);
    if (size && size < PATHS - 40) {
        wcscat(path, L"\\na-hook");
        CreateDirectoryW(path, NULL);
        _snwprintf(log_file, PATHS - 1, L"%ls\\nikke-proxy.log", path);
        note(CREATE_ALWAYS, "loaded", "na-hook NIKKE proxy 1");
    }
    return TRUE;
}
