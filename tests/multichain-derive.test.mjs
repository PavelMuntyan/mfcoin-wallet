import test from 'node:test';
import assert from 'node:assert/strict';

// Published test vectors. Sources (pinned to the commits that were read):
//  [BIP84]  bitcoin/bips bip-0084.mediawiki, «Test vectors» (79c931ea252c154f3afee2e2ca2c174f329e97cc)
//  [SLIP10] satoshilabs/slips slip-0010.md, «Test vector 1 for ed25519» (07252a959b14c9892a5c48935a00f06dce25df0f)
//  [TWC-SWIFT] trustwallet/wallet-core swift/Tests/CoinAddressDerivationTests.swift, testDerive():
//           mnemonic «shoot island position soft burden budget tooth cruel issue economy destroy above», each
//           coin at Trust Wallet's default path (71059267f03eaf5f4024da36aa9717857ebdadc7)
//  [TWC-KEY] same commit, tests/common/Keystore/StoredKeyTests.cpp: gMnemonic «team engine square letter hero
//           song dizzy scrub tornado fabric divert saddle» → expectedBtc1/expectedBtc2/expectedSol1 and the
//           TWDerivationSolanaSolana (m/44'/501'/0'/0') account
//  [TWC-TON] same commit, tests/chains/TheOpenNetwork/TWAnyAddressTests.cpp (TWTheOpenNetwork.Address)
//  [TWC-COIN] same commit, tests/common/CoinAddressDerivationTests.cpp: private key 0x4646…46 → address per coin
//  [HARDHAT] Hardhat Network default accounts: «test test test test test test test test test test test junk»,
//           account #0 at m/44'/60'/0'/0/0 (hardhat.org docs, «Hardhat Network reference / accounts»)
//  [HIERO] hiero-ledger/hiero-sdk-js test/unit/Mnemonic.js (bc4bc7e836f96a1bc097365e06c97586d733be40),
//           MNEMONIC_12_WORD_STRING, toStandardEd25519PrivateKey("", 0) = m/44'/3030'/0'/0'/0'
//  [SUBKEY] paritytech/polkadot-sdk substrate/bin/utils/subkey/README.md (e7a14dc004d2ad9e4be2faea85d134503c3b04cf):
//           «hotel forest jar hover kite …» sr25519 public key; `subkey vanity --network polkadot` 1bob… address

const derive = await import(`${process.env.MFC_TEST_BUILD}/derive.cjs`);
const { secp256k1 } = await import('@noble/curves/secp256k1');
const { ed25519 } = await import('@noble/curves/ed25519');
const { Keyring } = await import('@polkadot/keyring');
const { cryptoWaitReady } = await import('@polkadot/util-crypto');

const SHOOT = 'shoot island position soft burden budget tooth cruel issue economy destroy above';
const TEAM = 'team engine square letter hero song dizzy scrub tornado fabric divert saddle';
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ANY_ACCOUNT = `0x${'00'.repeat(32)}`;
const byChain = (addresses) => Object.fromEntries(addresses.map((entry) => [entry.chain, entry]));
const hexBytes = (value) => Uint8Array.from(value.match(/../g), (pair) => parseInt(pair, 16));

test('[BIP84] abandon…about → BTC native segwit m/84\'/0\'/0\'/0/0', async () => {
  const addresses = byChain(await derive.deriveAddresses(ABANDON, ANY_ACCOUNT));
  assert.equal(addresses.bitcoin.address, 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  assert.equal(addresses.bitcoin.path, "m/84'/0'/0'/0/0");
});

test('[TWC-SWIFT] shoot island… → every chain at the popular-wallet default path', async () => {
  const addresses = byChain(await derive.deriveAddresses(SHOOT, ANY_ACCOUNT));
  assert.equal(addresses.bitcoin.address, 'bc1quvuarfksewfeuevuc6tn0kfyptgjvwsvrprk9d');
  assert.equal(addresses.litecoin.address, 'ltc1qhd8fxxp2dx3vsmpac43z6ev0kllm4n53t5sk0u');
  assert.equal(addresses.dogecoin.address, 'DJRFZNg8jkUtjcpo2zJd92FUAzwRjitw6f');
  for (const chain of ['ethereum', 'bsc', 'polygon', 'arbitrum', 'base', 'avalanche']) {
    assert.equal(addresses[chain].address, '0x8f348F300873Fd5DA36950B2aC75a26584584feE', chain);
  }
  assert.equal(addresses.cosmos.address, 'cosmos142j9u5eaduzd7faumygud6ruhdwme98qsy2ekn');
  assert.equal(addresses.tron.address, 'TQ5NMqJjhpQGK7YJbESKtNCo86PJ89ujio');
  assert.equal(addresses.ton.address, 'UQDgEMqToTacHic7SnvnPFmvceG5auFkCcAw0mSCvzvKUaT4');
  assert.equal(addresses.near.address, '0c91f6106ff835c0195d5388565a2d69e25038a7e23d26198f85caf6594117ec');
  assert.equal(addresses.aptos.address, '0x07968dab936c1bad187c60ce4082f307d030d780e91e694ae03aef16aba73f30');
  assert.equal(addresses.sui.address, '0xada112cfb90b44ba889cc5d39ac2bf46281e4a91f7919c693bcd9b8323e81ed2');
  // Hedera is not compared here: Trust Wallet uses m/44'/3030'/0'/0'/0 (last index not hardened), while the
  // Hedera SDK, HashPack and this wallet use m/44'/3030'/0'/0'/0' — see the [HIERO] test.
  // Trust Wallet's Solana default is m/44'/501'/0'; we show it as the «also check» address.
  assert.equal(addresses.solana.alternates[0].address, '2bUBiBNZyD29gP1oV6de7nxowMLoDBtopMMTGgMvjG5m');
});

test('[TWC-KEY] team engine… → BTC BIP84 + BIP44 legacy, Solana Phantom m/44\'/501\'/0\'/0\' and m/44\'/501\'/0\'', async () => {
  const addresses = byChain(await derive.deriveAddresses(TEAM, ANY_ACCOUNT));
  assert.equal(addresses.bitcoin.address, 'bc1qturc268v0f2srjh4r2zu4t6zk4gdutqd5a6zny');
  assert.deepEqual(addresses.bitcoin.alternates.map((entry) => [entry.path, entry.address]), [["m/44'/0'/0'/0/0", '1NyRyFewhZcWMa9XCj3bBxSXPXyoSg8dKz']]);
  assert.equal(addresses.solana.address, 'CgWJeEWkiYqosy1ba7a3wn9HAQuHyK48xs3LM4SSDc1C');
  assert.equal(addresses.solana.path, "m/44'/501'/0'/0'");
  assert.equal(addresses.solana.alternates[0].address, 'HiipoCKL8hX2RVmJTz3vaLy34hS2zLhWWMkUWtw85TmZ');
  // The same file gives the private key at m/44'/501'/0'/0'; SLIP-0010 must reproduce it exactly.
  const { mnemonicToSeedSync } = await import('@scure/bip39');
  const key = derive.slip10Ed25519(mnemonicToSeedSync(TEAM), "m/44'/501'/0'/0'");
  assert.equal(Buffer.from(key.privateKey).toString('hex'), 'd49a5fa7f77593534c7afd2ba8dc8e9d8b007bc6ec65fe8df25ffe6fafc57151');
});

test('[TWC-TON] stuff diamond… → TON v4R2 at m/44\'/607\'/0\'', async () => {
  const addresses = byChain(await derive.deriveAddresses('stuff diamond cycle federal scan spread pigeon people engage teach snack grain', ANY_ACCOUNT));
  assert.equal(addresses.ton.address, 'UQDYW_1eScJVxtitoBRksvoV9cCYo4uKGWLVNIHB1JqRRyQx');
  assert.equal(addresses.ton.forms.wallet, 'v4R2');
  assert.match(addresses.ton.forms.bounceable, /^EQ/);
  assert.match(addresses.ton.forms.raw, /^0:[0-9a-f]{64}$/);
});

test('[HARDHAT] test…junk → EVM m/44\'/60\'/0\'/0/0 (MetaMask path)', async () => {
  const addresses = byChain(await derive.deriveAddresses('test test test test test test test test test test test junk', ANY_ACCOUNT));
  assert.equal(addresses.ethereum.address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
});

test('[HIERO] finish furnace… → Hedera ed25519 m/44\'/3030\'/0\'/0\'/0\' (Hedera SDK standard)', async () => {
  const addresses = byChain(await derive.deriveAddresses('finish furnace tomorrow wine mass goose festival air palm easy region guilt', ANY_ACCOUNT));
  assert.equal(addresses.hedera.address, '2d047ff02a2091f860633f849ea2024b23e7803cfd628c9bdd635010cbd782d3');
  assert.equal(addresses.hedera.forms.alias, '0.0.302a300506032b65700321002d047ff02a2091f860633f849ea2024b23e7803cfd628c9bdd635010cbd782d3');
  const { mnemonicToSeedSync } = await import('@scure/bip39');
  const key = derive.slip10Ed25519(mnemonicToSeedSync('finish furnace tomorrow wine mass goose festival air palm easy region guilt'), "m/44'/3030'/0'/0'/0'");
  assert.equal(Buffer.from(key.privateKey).toString('hex'), '020487611f3167a68482b0f4aacdeb02cc30c52e53852af7b73779f67eeca3c5');
  assert.equal(Buffer.from(key.chainCode).toString('hex'), '48c89d67e9920e443f09d2b14525213ff83b245c8b98d63747ea0801e6d0ff3f');
});

test('[SLIP10] ed25519 test vector 1', () => {
  const seed = hexBytes('000102030405060708090a0b0c0d0e0f');
  const cases = [
    ["m/0'", '68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3', '8b59aa11380b624e81507a27fedda59fea6d0b779a778918a2fd3590e16e9c69', '8c8a13df77a28f3445213a0f432fde644acaa215fc72dcdf300d5efaa85d350c'],
    ["m/0'/1'/2'/2'/1000000000'", '8f94d394a8e8fd6b1bc2f3f49f5c47e385281d5c17e65324b0f62483e37e8793', '68789923a0cac2cd5a29172a475fe9e0fb14cd6adb5ad98a3fa70333e7afa230', '3c24da049451555d51a7014a37337aa4e12d41e485abccfa46b47dfb2af54b7a']
  ];
  for (const [path, privateKey, chainCode, publicKey] of cases) {
    const key = derive.slip10Ed25519(seed, path);
    assert.equal(Buffer.from(key.privateKey).toString('hex'), privateKey, path);
    assert.equal(Buffer.from(key.chainCode).toString('hex'), chainCode, path);
    assert.equal(Buffer.from(ed25519.getPublicKey(key.privateKey)).toString('hex'), publicKey, path);
  }
  assert.throws(() => derive.slip10Ed25519(seed, "m/44'/501'/0'/0"), /hardened/);
});

test('[TWC-COIN] private key 0x4646…46 → address encodings per chain', () => {
  const privateKey = hexBytes('46'.repeat(32));
  const secp = secp256k1.getPublicKey(privateKey, true);
  const ed = ed25519.getPublicKey(privateKey);
  assert.equal(derive.segwitAddress('bc', secp), 'bc1qhkfq3zahaqkkzx5mjnamwjsfpq2jk7z00ppggv');
  assert.equal(derive.segwitAddress('ltc', secp), 'ltc1qhkfq3zahaqkkzx5mjnamwjsfpq2jk7z0tamvsu');
  assert.equal(derive.p2pkhAddress(0x1e, secp), 'DNRTC6GZ5evmM7BZWwPqF54fyDqUqULMyu');
  assert.equal(derive.evmAddress(secp), '0x9d8A62f656a8d1615C1294fd71e9CFb3E4855A4F');
  assert.equal(derive.cosmosAddress(secp), 'cosmos1hkfq3zahaqkkzx5mjnamwjsfpq2jk7z0emlrvp');
  assert.equal(derive.tronAddress(secp), 'TQLCsShbQNXMTVCjprY64qZmEA4rBarpQp');
  assert.equal(derive.solanaAddress(ed), 'H4JcMPicKkHcxxDjkyyrLoQj7Kcibd9t815ak4UvTr9M');
  assert.equal(derive.nearImplicitAccount(ed), 'ee93a4f66f8d16b819bb9beb9ffccdfcdc1412e87fee6a324c2a99a1e0e67148');
  assert.equal(derive.tonV4R2Address(ed).nonBounceable, 'UQAoYT8nMLfeNh6h0uIoK_wLm9JkvxiGxJDr6GRXJGu2Zked');
  assert.equal(derive.aptosAddress(ed), '0xce2fd04ac9efa74f17595e5785e847a2399d7e637f5e8179244f76191f653276');
  assert.equal(derive.suiAddress(ed), '0x870deb25d5c0a4d7250d52d5cd58dacca2d51eb2a120a979b13384cd52e21e1b');
  assert.equal(derive.hederaAlias(ed), '0.0.302a300506032b6570032100ee93a4f66f8d16b819bb9beb9ffccdfcdc1412e87fee6a324c2a99a1e0e67148');
});

test('[SUBKEY] Polkadot: the MFC sr25519 key (no path) in SS58 format 0', async () => {
  await cryptoWaitReady();
  // The wallet derives the MFC account exactly like this (src/background/accounts.ts).
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri('hotel forest jar hover kite book view eight stuff angle legend defense');
  assert.equal(Buffer.from(pair.publicKey).toString('hex'), 'fec70cfbf1977c6965b5af10a4534a6a35d548eb14580594d0bc543286892515');
  assert.equal(derive.polkadotAddress('0x1a8b32e95c1f571118ea0b84801264c3c70f823e320d099e5de31b9b1f18f843'), '1bobYxBPjZWRPbVo35aSwci1u5Zmq8P6J2jpa4kkudBZMqE');
  const addresses = byChain(await derive.deriveAddresses('hotel forest jar hover kite book view eight stuff angle legend defense', `0x${Buffer.from(pair.publicKey).toString('hex')}`));
  assert.equal(addresses.polkadot.curve, 'sr25519');
  assert.equal(addresses.polkadot.address, derive.polkadotAddress('0xfec70cfbf1977c6965b5af10a4534a6a35d548eb14580594d0bc543286892515'));
});

test('only a plain English BIP-39 phrase is accepted; derivation suffixes are refused', async () => {
  assert.equal(derive.isPlainBip39Phrase(ABANDON), true);
  assert.equal(derive.isPlainBip39Phrase(`${ABANDON}//polkadot`), false);
  assert.equal(derive.isPlainBip39Phrase(`${ABANDON}/1`), false);
  assert.equal(derive.isPlainBip39Phrase(`${ABANDON}///password`), false);
  assert.equal(derive.isPlainBip39Phrase(ABANDON.replace('about', 'abandon')), false); // checksum
  assert.equal(derive.isPlainBip39Phrase(`0x${'11'.repeat(32)}`), false);
  await assert.rejects(derive.deriveAddresses(`${ABANDON}//1`, ANY_ACCOUNT), /plain BIP-39/);
});

test('derived output has public data only', async () => {
  const addresses = await derive.deriveAddresses(ABANDON, ANY_ACCOUNT);
  assert.equal(addresses.length, 18);
  const text = JSON.stringify(addresses);
  assert.ok(!/abandon/.test(text));
  for (const entry of addresses) assert.deepEqual(Object.keys(entry).filter((key) => /priv|secret|seed|mnemonic/i.test(key)), []);
});
