#!/usr/bin/env bash
# na-hook installer (macOS / Linux)
# One-liner (sau khi host repo len GitHub):
#   curl -fsSL https://raw.githubusercontent.com/<YOU>/na-hook/main/install.sh | bash
set -euo pipefail

# ---- SUA 2 DONG NAY 1 LAN ------------------------------------------
REPO="ngocanh0202/na-hook"     # GitHub owner/repo cua ban (PHAI la repo Public)
ZIP_URL=""                       # (tu chon) URL zip truc tiep, ghi che $REPO
# ---------------------------------------------------------------------

command -v node >/dev/null 2>&1 || { echo "Can Node.js 18+ (https://nodejs.org)."; exit 1; }

if [ -z "$ZIP_URL" ]; then
  api="https://api.github.com/repos/$REPO/releases/latest"
  ZIP_URL=$(curl -fsSL -H 'User-Agent: na-hook-installer' "$api" \
            | grep -o '"browser_download_url":"[^"]*"' | sed 's/.*:"//; s/"$//' \
            | { grep '/na-hook.zip$' || grep 'na-hook.*\.zip$'; } | head -1)
fi
[ -n "$ZIP_URL" ] || { echo "Khong tim thay asset .zip trong Release moi nhat cua $REPO."; exit 1; }
echo "Dang tai: $ZIP_URL"

INSTALL="${XDG_DATA_HOME:-$HOME/.local/share}/na-hook"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
ex="$tmp/extract"; mkdir -p "$ex"
curl -fsSL "$ZIP_URL" -o "$tmp/na-hook.zip"
command -v unzip >/dev/null 2>&1 || { echo "Can ung dung unzip."; exit 1; }
unzip -q "$tmp/na-hook.zip" -d "$ex"

if [ -f "$ex/package.json" ]; then src="$ex"; else
  pj="$(find "$ex" -mindepth 2 -maxdepth 2 -name package.json | head -1)"
  [ -n "$pj" ] || { echo "Khong tim thay package.json."; exit 1; }
  src="${pj%/package.json}"
fi

mkdir -p "$INSTALL"
cp -R "$src"/. "$INSTALL"/
echo "Dang cai frida + thuvien ..."
( cd "$INSTALL" && npm install --no-audit --no-fund )

# shim lenh `na-hook` vao ~/.local/bin
BINDIR="${XDG_BIN_HOME:-$HOME/.local/bin}"
mkdir -p "$BINDIR"
cat > "$BINDIR/na-hook" <<EOF
#!/usr/bin/env bash
exec node "$INSTALL/bin/na-hook.js" "\$@"
EOF
chmod +x "$BINDIR/na-hook"
case ":$PATH:" in *":$BINDIR:"*) ;; *) echo "Them '$BINDIR' vao PATH neu chua co.";; esac

echo ""
echo "Da cai na-hook thanh cong vao: $INSTALL"
echo "Thuc thu:  na-hook"
