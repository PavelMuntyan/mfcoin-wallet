#!/usr/bin/env bash
set -euo pipefail

RUN_ID=${1:-}
PRIVATE_KEY=${MFC_ANDROID_RECOVERY_PRIVATE_KEY:-../.founder-export/private.pem}
EXPECTED_CERT=${MFC_ANDROID_EXPECTED_CERT:-/Users/toonbox/MFCoin-Android-Release/certificate-sha256.txt}
KEYTOOL=${KEYTOOL:-$PWD/.android-tools/jdk/Contents/Home/bin/keytool}
if [[ ! "$RUN_ID" =~ ^[0-9]+$ ]]; then
  echo "Usage: bash scripts/verify-android-release-recovery.sh RUN_ID" >&2
  exit 1
fi
for required in "$PRIVATE_KEY" "$EXPECTED_CERT" "$KEYTOOL"; do
  [[ -f "$required" ]] || { echo "Required input is missing: $required" >&2; exit 1; }
done
WORK=$(mktemp -d)
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT
chmod 700 "$WORK"
gh run download "$RUN_ID" --repo PavelMuntyan/mf-life --name android-wallet-release-key-encrypted --dir "$WORK/artifact"
openssl pkeyutl -decrypt -inkey "$PRIVATE_KEY" \
  -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
  -in "$WORK/artifact/android-release-aes-key.enc" -out "$WORK/aes-key.bin"
KEY_HEX=$(od -An -v -tx1 "$WORK/aes-key.bin" | tr -d ' \n')
IV_HEX=$(od -An -v -tx1 "$WORK/artifact/android-release-aes.iv" | tr -d ' \n')
openssl enc -d -aes-256-cbc -K "$KEY_HEX" -iv "$IV_HEX" \
  -in "$WORK/artifact/android-release.tar.enc" -out "$WORK/android-release.tar"
printf '%s  %s\n' "$(cat "$WORK/artifact/android-release-plain.sha256")" "$WORK/android-release.tar" | sha256sum -c -
mkdir "$WORK/restored"
chmod 700 "$WORK/restored"
tar -xf "$WORK/android-release.tar" -C "$WORK/restored"
"$KEYTOOL" -list -v \
  -keystore "$WORK/restored/mfcoin-wallet-release.jks" \
  -storepass:file "$WORK/restored/store-password" \
  -alias mfcoin-wallet \
  | perl -ne 'if (/SHA256:\s*([0-9A-F:]+)/) { print "$1\n"; exit }' > "$WORK/restored-certificate-sha256.txt"
cmp "$EXPECTED_CERT" "$WORK/restored-certificate-sha256.txt"
printf 'Android release key recovery restored and certificate verified.\n'
