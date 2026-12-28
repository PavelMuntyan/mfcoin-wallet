import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Smoke test of the Android bridge: what the page calls and what the app exposes are written in two languages, and
// nothing else compares them. The page side is the TypeScript interface (tsc checks every call against it).
const require = createRequire(import.meta.url);
const JAVA = 'android/app/src/main/java/life/mf/wallet';
const read = (path) => readFileSync(path, 'utf8');
const uncommented = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const TYPES = { String: 'string', boolean: 'boolean', int: 'number', long: 'number', double: 'number', void: 'void' };
const signature = (name, parameters, result) => `${name}(${parameters.join(', ')}): ${result}`;

/** Every @JavascriptInterface method of a Java class, as a TypeScript signature. */
function nativeMethods(source) {
  const code = uncommented(source);
  const found = [...code.matchAll(/@JavascriptInterface\s+(?:@\w+\s+)*public\s+(\w+)\s+(\w+)\s*\(([^)]*)\)/g)].map(([, result, name, parameters]) => signature(
    name, parameters.split(',').map((item) => item.trim()).filter(Boolean).map((item) => TYPES[item.replace(/^final\s+/, '').split(/\s+/)[0]] ?? `unsupported ${item}`), TYPES[result] ?? `unsupported ${result}`
  ));
  assert.equal(found.length, code.split('@JavascriptInterface').length - 1, 'every exposed method is understood by this test');
  return found.sort();
}

/** The methods of the named TypeScript interfaces, together. */
function pageMethods(source, ...names) {
  const file = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true);
  const found = [];
  for (const name of names) {
    const declaration = file.statements.find((item) => ts.isInterfaceDeclaration(item) && item.name.text === name);
    assert.ok(declaration, `interface ${name}`);
    for (const member of declaration.members) {
      assert.ok(ts.isMethodSignature(member), `${name}: only methods cross the bridge`);
      found.push(signature(member.name.getText(file), member.parameters.map((item) => item.type.getText(file)), member.type.getText(file)));
    }
  }
  return found.sort();
}

const activity = uncommented(read(`${JAVA}/MainActivity.java`));
const biometricJava = read(`${JAVA}/BiometricUnlock.java`);
const shellJava = read(`${JAVA}/AndroidShell.java`);
const biometricTs = read('src/web/biometric.ts');
const shellTs = read('src/web/android-shell.ts');
const clipboardTs = read('src/ui/clipboard.ts');

test('the app exposes exactly the bridge objects the page reads', () => {
  const objects = [...activity.matchAll(/addJavascriptInterface\((\w+), "(\w+)"\)/g)].map(([, field, name]) => [name, activity.match(new RegExp(`\\b${field} = new (\\w+)\\(`))?.[1]]);
  assert.deepEqual(Object.fromEntries(objects), { MFCoinBiometric: 'BiometricUnlock', MFCoinAndroid: 'AndroidShell' });
  assert.ok(/var MFCoinBiometric: NativeBiometricBridge \| undefined;/.test(biometricTs));
  assert.ok(/var MFCoinAndroid: AndroidShellBridge \| undefined;/.test(shellTs));
  assert.ok(/interface AndroidShellBridge extends NativeClipboard \{/.test(shellTs));
});

test('bridge methods have the same names, arguments and results in the page and in the app', () => {
  assert.deepEqual(pageMethods(biometricTs, 'NativeBiometricBridge'), nativeMethods(biometricJava));
  assert.deepEqual(pageMethods(clipboardTs + shellTs, 'NativeClipboard', 'AndroidShellBridge'), nativeMethods(shellJava));
});

test('the comparison notices a renamed, missing, extra or changed method', () => {
  const page = pageMethods(biometricTs, 'NativeBiometricBridge');
  for (const [from, to] of [
    ['void unlock(String callbackId)', 'void unlockWallet(String callbackId)'],
    ['void unlock(String callbackId)', 'void unlock()'],
    ['void enable(String password, String callbackId)', 'void enable(String password, int callbackId)'],
    ['String getStatus()', 'boolean getStatus()'],
    ['@JavascriptInterface\n    public void cancel()', 'public void cancel()'],
    ['@JavascriptInterface\n    public void cancel()', '@JavascriptInterface\n    public void extra() {}\n    @JavascriptInterface\n    public void cancel()']
  ]) {
    assert.ok(biometricJava.includes(from), from);
    assert.notDeepEqual(nativeMethods(biometricJava.replace(from, to)), page, to);
  }
});

test('the app calls back into functions the page defines, with the ids and values both sides accept', async () => {
  const calls = [...(activity + uncommented(biometricJava) + uncommented(shellJava)).matchAll(/(?:globalThis|window)\.(\w+)\(/g)].map(([, name]) => name);
  assert.deepEqual([...new Set(calls)].sort(), ['MFCoinBiometricCallback', 'mfcoinBackgroundLock']);
  assert.ok(/\.mfcoinBackgroundLock = lockWallet;/.test(read('src/web.ts')));
  assert.ok(/MFCoinBiometricCallback\(" \+ JSONObject\.quote\(callbackId\) \+ "," \+ JSONObject\.quote\(result\.toString\(\)\) \+ "\)"/.test(biometricJava));

  // The app ignores a request whose id it does not recognise, so the page would wait for nothing.
  const accepted = new RegExp(`^(?:${biometricJava.match(/callbackId\.matches\("([^"]+)"\)/)[1]})$`);
  const previous = globalThis.MFCoinBiometric;
  const biometric = require(`${process.env.MFC_TEST_BUILD}/biometric.cjs`);
  assert.equal(globalThis.MFCoinBiometricCallback.length, 2);
  const seen = [];
  const answer = (id, result) => { seen.push(id); globalThis.MFCoinBiometricCallback(id, JSON.stringify(result)); };
  try {
    globalThis.MFCoinBiometric = {
      getStatus: () => '{}', disable() {}, cancel() {},
      enable: (_password, id) => answer(id, { ok: true }),
      unlock: (id) => answer(id, { ok: true, password: 'from the app' })
    };
    await biometric.enableBiometric('correct horse battery');
    assert.equal(await biometric.requestBiometricUnlock(), 'from the app');
  } finally {
    globalThis.MFCoinBiometric = previous;
  }
  assert.equal(seen.length, 2);
  for (const id of seen) assert.match(id, accepted);

  // Fields of the JSON answers, and the two theme names.
  for (const field of ['available', 'enabled', 'ok', 'password', 'error']) assert.ok(biometricJava.includes(`result.put("${field}", `), field);
  assert.deepEqual([...new Set([...shellJava.matchAll(/"(\w+)"\.equals\(theme\)/g)].map(([, name]) => name))].sort(), ['dark', 'light']);
  assert.ok(/theme: 'light' \| 'dark'/.test(shellTs));
});

test('a release build keeps the bridge method names', () => {
  assert.ok(/minifyEnabled false/.test(read('android/app/build.gradle')), 'with minification on, the @JavascriptInterface methods need keep rules');
});
