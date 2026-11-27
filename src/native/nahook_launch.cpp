// na-hook launcher (nahook_launch.exe)
// Starts the game suspended, loads nahook_rt.dll (from the launcher's own folder,
// outside the game) into it, then lets the game run. Nothing is written to the game folder.
//   nahook_launch.exe "C:\Games\X\Game.exe" [game args...]
#define _CRT_SECURE_NO_WARNINGS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdio>
#include <string>

static int fail(const wchar_t* what, HANDLE proc = nullptr) {
  DWORD e = GetLastError();
  fwprintf(stderr, L"na-hook launcher: %ls (error %lu)\n", what, e);
  if (proc) TerminateProcess(proc, 1);
  return 1;
}
static std::wstring quote(const std::wstring& a) {
  if (!a.empty() && a.find_first_of(L" \t\"") == std::wstring::npos) return a;
  std::wstring r = L"\"";
  for (wchar_t c : a) { if (c == L'"') r += L'\\'; r += c; }
  return r + L"\"";
}

int wmain(int argc, wchar_t** argv) {
  if (argc < 2) { fwprintf(stderr, L"usage: nahook_launch.exe <game.exe> [args...]\n"); return 2; }
  wchar_t me[MAX_PATH * 4];
  DWORD n = GetModuleFileNameW(nullptr, me, MAX_PATH * 4);
  std::wstring dir(me, n); dir = dir.substr(0, dir.find_last_of(L"\\/"));
  std::wstring dll = dir + L"\\nahook_rt.dll";
  if (GetFileAttributesW(dll.c_str()) == INVALID_FILE_ATTRIBUTES) return fail(L"nahook_rt.dll not found next to the launcher");

  std::wstring exe = argv[1];
  std::wstring cmd = quote(exe);
  for (int i = 2; i < argc; i++) cmd += L" " + quote(argv[i]);
  std::wstring cwd = exe.substr(0, exe.find_last_of(L"\\/"));

  STARTUPINFOW si = { sizeof si }; PROCESS_INFORMATION pi = {};
  std::wstring cmdBuf = cmd;
  if (!CreateProcessW(exe.c_str(), &cmdBuf[0], nullptr, nullptr, FALSE, CREATE_SUSPENDED, nullptr, cwd.empty() ? nullptr : cwd.c_str(), &si, &pi))
    return fail(L"cannot start the game");

  BOOL meWow = FALSE, gameWow = FALSE;
  IsWow64Process(GetCurrentProcess(), &meWow); IsWow64Process(pi.hProcess, &gameWow);
  if (meWow != gameWow) { SetLastError(0); return fail(gameWow ? L"the game is 32-bit: use the x86 build of the launcher" : L"the game is 64-bit: use the x64 build of the launcher", pi.hProcess); }

  size_t bytes = (dll.size() + 1) * sizeof(wchar_t);
  LPVOID remote = VirtualAllocEx(pi.hProcess, nullptr, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  if (!remote || !WriteProcessMemory(pi.hProcess, remote, dll.c_str(), bytes, nullptr)) return fail(L"cannot write into the game process", pi.hProcess);
  LPTHREAD_START_ROUTINE load = (LPTHREAD_START_ROUTINE)(void*)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW");
  HANDLE t = CreateRemoteThread(pi.hProcess, nullptr, 0, load, remote, 0, nullptr);
  if (!t) return fail(L"cannot create the loader thread", pi.hProcess);
  if (WaitForSingleObject(t, 30000) != WAIT_OBJECT_0) return fail(L"timeout while loading nahook_rt.dll", pi.hProcess);
  DWORD code = 0; GetExitCodeThread(t, &code); CloseHandle(t);
  VirtualFreeEx(pi.hProcess, remote, 0, MEM_RELEASE);
  if (!code) { SetLastError(0); return fail(L"LoadLibraryW failed inside the game (see nahook.log)", pi.hProcess); }

  ResumeThread(pi.hThread);
  wprintf(L"na-hook: game started with translations (pid %lu). Log: %ls\\nahook.log\n", pi.dwProcessId, dir.c_str());
  CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
  return 0;
}
