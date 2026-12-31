#!/bin/sh
# ios-setup.sh — prepare the iPhone app on a Mac, then open it in Xcode.
#
#   scripts/ios-setup.sh <app-id> [server-url]
#
#   app-id      an ID of your own, such as com.yourname.metic. Kept for next time.
#   server-url  your MeticAI server. The app then shows the server's pages, so it has everything
#               the web app has, and web changes need no new build. Use an address the phone can
#               reach: plain http works only for a one-word host name, .local, or an IP address.
#               Over Tailscale, use https://<name>.<tailnet>.ts.net (see TAILSCALE.md).
#               Leave it out for upstream's stand-alone app, which talks to the machine directly.
#
# Run it again without arguments after pulling changes. NO_OPEN=1 leaves Xcode closed. Exit 0 ready, 1 failed, 2 called wrong.
set -eu
self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/.."
conf=ios/local.xcconfig
case "${1:-}" in -h|--help) sed -n '2,13p' "$self" | cut -c3-; exit 0 ;; esac

if [ $# -gt 0 ]; then
    echo "$1" | grep -Eq '^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$' || { echo "not an app ID: $1" >&2; exit 2; }
    url=${2:-}
    [ -z "$url" ] || echo "$url" | grep -Eq '^https?://[A-Za-z0-9.:-]+/?$' || { echo "not a server URL: $url" >&2; exit 2; }
    case "$url" in http://*.ts.net|http://*.ts.net[:/]*) echo "iOS blocks http for this address, use https: $url" >&2; exit 2 ;; esac
    {
        echo "// Personal, ignored by git. Written by scripts/ios-setup.sh."
        echo "METIC_APP_ID = $1"
        [ -z "$url" ] || echo "METIC_SERVER_URL = ${url%/}"
    } > "$conf"
elif [ ! -f "$conf" ]; then
    sed -n '2,13p' "$self" | cut -c3- >&2; exit 2
fi

# The Apple team goes in the private file too: choosing it in Xcode would write it into the project.
if [ "$(uname)" = Darwin ] && ! grep -q '^DEVELOPMENT_TEAM' "$conf"; then
    # Only a valid identity: expired certificates, perhaps of another team, stay in the keychain.
    id=$(security find-identity -v -p codesigning | sed -nE 's/.* ([0-9A-F]{40}) "Apple Development.*/\1/p' | head -1)
    team=$(security find-certificate -a -c "Apple Development" -Z -p 2>/dev/null |
        awk -v id="$id" '/^SHA-1 hash:/ { hit = ($NF == id) } hit' |
        openssl x509 -noout -subject 2>/dev/null | sed -nE 's/.*OU ?= ?([A-Z0-9]{10}).*/\1/p')
    if [ -z "$team" ]; then
        echo "No Apple Development certificate yet. In Xcode: Settings > Accounts, add your Apple" >&2
        echo "Account, Manage Certificates, +, Apple Development. Then run this again." >&2
        exit 1
    fi
    echo "DEVELOPMENT_TEAM = $team" >> "$conf"
fi

command -v bun >/dev/null || { echo "Bun is missing: brew install oven-sh/bun/bun" >&2; exit 1; }
command -v node >/dev/null || { echo "Node.js is missing: brew install node" >&2; exit 1; }
bun install --frozen-lockfile
sh scripts/patch-capacitor-spm.sh # also a postinstall step, whose failure goes unnoticed

url=$(sed -n 's/^METIC_SERVER_URL = //p' "$conf")
if [ -n "$url" ]; then
    mkdir -p ios/shell
    echo '<!doctype html><title>Metic</title>' > ios/shell/index.html
    cat > ios/shell/offline.html <<HTML
<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Metic</title>
<style>body{margin:0;height:100vh;display:flex;flex-direction:column;gap:20px;align-items:center;justify-content:center;
background:#030202;color:#eee;font:17px -apple-system;text-align:center}a{color:#030202;background:#f5a623;padding:12px 28px;
border-radius:10px;text-decoration:none;font-weight:600}</style>
<p>Can't reach the MeticAI server.<br>Check your connection or VPN.</p><a href="$url">Try again</a>
HTML
else
    VITE_MACHINE_MODE=capacitor bun run build
fi
npx cap sync ios
[ "$(uname)" = Darwin ] || { echo "synced; open the project on a Mac"; exit 0; }
[ -z "${NO_OPEN:-}" ] || { echo "Ready to build with xcodebuild, scheme Metic."; exit 0; }
open ios/App/App.xcodeproj
echo "Ready. In Xcode: scheme Metic, your iPhone, then Run."
