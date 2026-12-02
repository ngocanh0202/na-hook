// na-hook runtime as a proxy DLL (e.g. version.dll) placed next to the game executable.
// Windows loads it instead of the system DLL; every export is forwarded to the real
// System32 DLL (exports.inc, generated per DLL by `na-hook proxy template`), and DllMain
// starts the same translation runtime as nahook_rt.dll (Unity UI text, Lua).
// Reads nahook.cfg + na-hook-translations.tsv from its own folder. In this build nothing
// is written to the game folder unless nahook.cfg sets log=1 / untranslated=1.
#define NAHOOK_PROXY 1
#include "nahook_rt.cpp"
#include "exports.inc"
