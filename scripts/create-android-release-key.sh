#!/usr/bin/env bash
set -euo pipefail

ROOT=${MFC_ANDROID_RELEASE_ROOT:-/Users/toonbox/MFCoin-Android-Release}
PUBLIC_KEY=${MFC_ANDROID_RECOVERY_PUBLIC_KEY:-../.founder-export/public.pem}
EXPORT=${MFC_ANDROID_RELEASE_EXPORT:-.visual-check/android-release-export}
KEYTOOL=${KEYTOOL:-$PWD/.android-tools/jdk/Contents/Home/bin/keytool}
if [[ -e "$ROOT" ]]; then
  echo "Refusing to overwrite an existing Android release directory" >&2
  exit 1
fi
for required in "$PUBLIC_KEY" "$KEYTOOL"; do
  [[ -f "$required" ]] || { echo "Required input is missing: $required" >&2; exit 1; }
done
umask 077
mkdir -p "$ROOT" "$EXPORT"
chmod 700 "$ROOT" "$EXPORT"
STORE_PASSWORD="$ROOT/store-password"
KEY_PASSWORD="$STORE_PASSWORD"
openssl rand -hex 32 > "$STORE_PASSWORD"
"$KEYTOOL" -genkeypair -v \
  -keystore "$ROOT/mfcoin-wallet-release.jks" \
  -storepass:file "$STORE_PASSWORD" \
  -keypass:file "$KEY_PASSWORD" \
  -alias mfcoin-wallet \
  -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=MFCoin Wallet, O=MF Life, C=CY"
"$KEYTOOL" -exportcert -rfc \
  -keystore "$ROOT/mfcoin-wallet-release.jks" \
  -storepass:file "$STORE_PASSWORD" \
  -alias mfcoin-wallet \
  -file "$ROOT/certificate.pem"
"$KEYTOOL" -list -v \
  -keystore "$ROOT/mfcoin-wallet-release.jks" \
  -storepass:file "$STORE_PASSWORD" \
  -alias mfcoin-wallet \
  | perl -ne 'if (/SHA256:\s*([0-9A-F:]+)/) { print "$1\n"; exit }' > "$ROOT/certificate-sha256.txt"
chmod 600 "$ROOT"/*
WORK=$(mktemp -d)
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT
chmod 700 "$WORK"
tar -C "$ROOT" -cf "$WORK/android-release.tar" .
PLAIN_HASH=$(sha256sum "$WORK/android-release.tar" | cut -d' ' -f1)
printf '%s\n' "$PLAIN_HASH" > "$EXPORT/android-release-plain.sha256"
openssl rand -out "$WORK/aes-key.bin" 32
openssl rand -out "$EXPORT/android-release-aes.iv" 16
openssl pkeyutl -encrypt -pubin -inkey "$PUBLIC_KEY" \
  -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
  -in "$WORK/aes-key.bin" -out "$EXPORT/android-release-aes-key.enc"
KEY_HEX=$(od -An -v -tx1 "$WORK/aes-key.bin" | tr -d ' \n')
IV_HEX=$(od -An -v -tx1 "$EXPORT/android-release-aes.iv" | tr -d ' \n')
openssl enc -aes-256-cbc -K "$KEY_HEX" -iv "$IV_HEX" \
  -in "$WORK/android-release.tar" -out "$EXPORT/android-release.tar.enc"
cp "$ROOT/certificate-sha256.txt" "$EXPORT/"
chmod 600 "$EXPORT"/*
gh api --method PUT repos/PavelMuntyan/mfcoin-wallet/environments/production >/dev/null
gh secret set MFC_ANDROID_KEYSTORE_BASE64 --repo PavelMuntyan/mfcoin-wallet --env production < <(base64 < "$ROOT/mfcoin-wallet-release.jks" | tr -d '\n')
gh secret set MFC_ANDROID_STORE_PASSWORD --repo PavelMuntyan/mfcoin-wallet --env production < "$STORE_PASSWORD"
gh secret set MFC_ANDROID_KEY_PASSWORD --repo PavelMuntyan/mfcoin-wallet --env production < "$KEY_PASSWORD"
gh secret set MFC_ANDROID_KEY_ALIAS --repo PavelMuntyan/mfcoin-wallet --env production <<< 'mfcoin-wallet'
printf 'Android release key created, encrypted for offsite backup and stored in GitHub Environment. Certificate SHA-256: %s\n' "$(cat "$ROOT/certificate-sha256.txt")"
