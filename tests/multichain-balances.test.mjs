import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Fixtures in tests/fixtures/multichain are answers recorded from the endpoints in
// src/background/multichain/endpoints.json on 2026-12-26 (public addresses with known balances).
const balances = await import(`${process.env.MFC_TEST_BUILD}/balances.cjs`);
const fixture = (name) => readFileSync(new URL(`./fixtures/multichain/${name}.txt`, import.meta.url), 'utf8');
const endpoint = (chain, index = 0) => balances.ENDPOINTS[chain][index];
// The key the recorded Hedera answer belongs to; the other parsers do not use the address.
const HEDERA_KEY = '7ccac88d96fac1e47147f2861483b9133b6a1c225b078299ce68f7c84d43d6c2';
const parse = (chain, index, name) => {
  const ep = endpoint(chain, index);
  return balances.parsers[ep.kind](fixture(name), ep, HEDERA_KEY);
};

test('recorded answers parse to exact base units', () => {
  const cases = [
    ['bitcoin', 0, 'esplora-mempool', 3974393n],
    ['bitcoin', 1, 'esplora-blockstream', 0n],
    ['litecoin', 0, 'esplora-litecoinspace', 189476n],
    ['litecoin', 1, 'blockcypher-ltc', 189476n],
    ['dogecoin', 0, 'blockcypher-doge', 6223540467666n],
    ['dogecoin', 1, 'bitcore-doge', 6223540467666n],
    ['ethereum', 0, 'evm-ethereum', 12643216856716521614206n],
    ['bsc', 0, 'evm-bsc', 18150339588650980326951975n],
    ['solana', 0, 'solana', 1948619857061n],
    ['cosmos', 0, 'cosmos', 347940216345352n],
    ['tron', 0, 'tron', 2589774031982424n],
    ['tron', 0, 'tron-unactivated', 0n],
    ['ton', 0, 'toncenter', 1593484656126613n],
    ['ton', 1, 'tonapi', 1593484656126613n],
    ['near', 0, 'near', 69275457582523329944268221650n],
    ['near', 0, 'near-implicit', 99917433850000008388608n],
    ['near', 0, 'near-unknown', 0n],
    ['aptos', 0, 'aptos', 11120868786n],
    ['sui', 0, 'sui', 32018584912n],
    ['sui', 0, 'sui-empty', 0n],
    ['hedera', 0, 'hedera', 736933284932n],
    ['hedera', 0, 'hedera-none', 0n],
    ['polkadot', 0, 'substrate-assethub', 214853105505165134n],
    ['polkadot', 0, 'substrate-empty', 0n]
  ];
  for (const [chain, index, name, amount] of cases) assert.equal(parse(chain, index, name).amount, amount, name);
  assert.equal(parse('bitcoin', 0, 'esplora-mempool').pending, 0n);
  assert.equal(parse('dogecoin', 0, 'blockcypher-doge').pending, 0n);
  assert.deepEqual(parse('hedera', 0, 'hedera').accountIds, ['0.0.3000003']);
  assert.deepEqual(parse('hedera', 0, 'hedera-none').accountIds, []);
  assert.equal(parse('near', 0, 'near').details.locked, 0n);
  const dot = parse('polkadot', 0, 'substrate-assethub');
  assert.equal(typeof dot.details.reserved, 'bigint');
  assert.equal(typeof dot.details.frozen, 'bigint');
});

test('amounts above 2^53 stay exact; floats and junk are refused', () => {
  const big = '{"balance": 1152921504606846977, "unconfirmed_balance": -5}';
  assert.equal(balances.parsers.blockcypher(big).amount, 1152921504606846977n);
  assert.equal(balances.parsers.blockcypher(big).pending, -5n);
  assert.deepEqual(balances.parseJsonLossless('{"a":"1.5e3","b":[1.5e3,-2],"c":"x\\"1"}'), { a: '1.5e3', b: ['1.5e3', '-2'], c: 'x"1' });
  assert.throws(() => balances.parsers.blockcypher('{"balance": 1.5, "unconfirmed_balance": 0}'), /Unexpected/);
  assert.throws(() => balances.parsers.blockcypher('{"balance": 1e18, "unconfirmed_balance": 0}'), /Unexpected/);
  assert.throws(() => balances.parsers.tonapi('{"balance": -1}'), /Unexpected/);
  assert.throws(() => balances.parsers.toncenter('{"ok":false,"error":"rate limit"}'), /error/);
  assert.throws(() => balances.parsers.aptos('{"message":"not found","error_code":"account_not_found"}'), /Unexpected/);
  assert.throws(() => balances.parsers.substrate('[{"jsonrpc":"2.0","id":1,"result":"0x68d56f15f85d3136970ec16946040bc1752654e906147f7e43e9d539d7c3de2f"},{"jsonrpc":"2.0","id":2,"result":"0x00"}]', endpoint('polkadot')), /layout/);
});

test('an endpoint that serves another chain is not believed', () => {
  // BSC answer given to the Ethereum endpoint, relay-chain genesis given for Asset Hub, Sui testnet id.
  assert.throws(() => balances.parsers.evm(fixture('evm-bsc'), endpoint('ethereum')), /another chain/);
  assert.throws(() => balances.parsers.substrate('[{"jsonrpc":"2.0","id":1,"result":"0x91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3"},{"jsonrpc":"2.0","id":2,"result":null}]', endpoint('polkadot')), /another chain/);
  assert.throws(() => balances.parsers.suiGraphql('{"data":{"chainIdentifier":"69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD","address":null}}', endpoint('sui')), /another chain/);
  assert.throws(() => balances.parsers.solana('[{"jsonrpc":"2.0","id":1,"result":"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"},{"jsonrpc":"2.0","id":2,"result":{"value":5}}]', endpoint('solana')), /another chain/);
  assert.throws(() => balances.parsers.cosmos('{"balance":{"denom":"uosmo","amount":"5"}}', endpoint('cosmos')), /denom/);
});

test('System.Account storage key (Substrate docs: Alice)', () => {
  assert.equal(
    balances.systemAccountKey('5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'),
    '0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9de1e86a9a8c739864cf3cc5ec2bea59fd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d'
  );
});

test('addresses are checked per chain before any URL is built', () => {
  for (const [chain, address] of [
    ['bitcoin', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'],
    ['ethereum', '0x8f348F300873Fd5DA36950B2aC75a26584584feE'],
    ['ton', 'UQDgEMqToTacHic7SnvnPFmvceG5auFkCcAw0mSCvzvKUaT4'],
    ['polkadot', '1bobYxBPjZWRPbVo35aSwci1u5Zmq8P6J2jpa4kkudBZMqE'],
    ['polkadot', '11WerYeaSuf8XNDpK17obhza7t8vuHTiQF1Y2h2ffKVLeF'], // a shorter one, about 1 in 10,000
    ['hedera', '49eba62f64d0d941045595d9433e65d84ecc46bcdb1421de55e05fcf2d8357d5']
  ]) assert.doesNotThrow(() => balances.assertAddressFormat(chain, address), chain);
  for (const [chain, address] of [
    ['bitcoin', '../address/x'],
    ['ethereum', '0x8f348F300873Fd5DA36950B2aC75a26584584feE?x'],
    ['cosmos', 'osmo1abc'],
    ['polkadot', '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'],
    ['near', 'alice.near'],
    ['nope', 'x']
  ]) assert.throws(() => balances.assertAddressFormat(chain, address), /Unsupported/, `${chain} ${address}`);
});

test('every endpoint is https and its origin is in the build connect-src list', () => {
  const origins = balances.endpointOrigins();
  assert.ok(origins.length >= 20);
  for (const origin of origins) assert.match(origin, /^https:\/\/[a-z0-9.-]+$/);
  assert.ok(readFileSync('scripts/build.mjs', 'utf8').includes("readFileSync('src/background/multichain/endpoints.json', 'utf8')"));
});

function fakeDeps(handler) {
  const calls = [];
  let clock = 1_000_000;
  const slept = [];
  return {
    calls,
    slept,
    deps: {
      now: () => clock,
      sleep: async (ms) => { slept.push(ms); clock += ms; },
      fetch: async (url, init) => {
        calls.push({ url, init });
        const [status, body] = handler(url, init, calls.length);
        return { ok: status >= 200 && status < 300, status, text: async () => body };
      }
    }
  };
}

test('fetch: first endpoint answers; request carries no credentials or referrer', async () => {
  balances.resetBalanceState();
  const { calls, deps } = fakeDeps(() => [200, fixture('evm-ethereum')]);
  const result = await balances.fetchNativeBalance('ethereum', '0x8f348F300873Fd5DA36950B2aC75a26584584feE', deps);
  assert.deepEqual({ ...result, fetchedAt: 0 }, {
    chain: 'ethereum', address: '0x8f348F300873Fd5DA36950B2aC75a26584584feE', amount: '12643216856716521614206',
    decimals: 18, symbol: 'ETH', source: 'https://ethereum-rpc.publicnode.com', fetchedAt: 0
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.referrerPolicy, 'no-referrer');
  assert.equal(calls[0].init.redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].init.body).map((call) => call.method), ['eth_chainId', 'eth_getBalance']);
});

test('fetch: 429, wrong chain and network errors fall through to the next endpoint; all failing is an error', async () => {
  balances.resetBalanceState();
  const ethereum = fakeDeps((url, init, n) => (n === 1 ? [429, 'slow down'] : n === 2 ? [200, fixture('evm-bsc')] : [200, fixture('evm-ethereum')]));
  const result = await balances.fetchNativeBalance('ethereum', '0x8f348F300873Fd5DA36950B2aC75a26584584feE', ethereum.deps);
  assert.equal(result.source, 'https://1rpc.io');
  assert.equal(ethereum.calls.length, 3);

  balances.resetBalanceState();
  const down = fakeDeps(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(balances.fetchNativeBalance('dogecoin', 'DJRFZNg8jkUtjcpo2zJd92FUAzwRjitw6f', down.deps), /Dogecoin: no endpoint answered/);
  assert.equal(down.calls.length, 2);
});

test('fetch: UTXO pending, Hedera account ids and Polkadot details come back as strings', async () => {
  balances.resetBalanceState();
  const { deps } = fakeDeps((url) => [200, url.includes('mirrornode') ? fixture('hedera') : url.includes('polkadot') ? fixture('substrate-assethub') : fixture('esplora-mempool')]);
  const btc = await balances.fetchNativeBalance('bitcoin', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', deps);
  assert.equal(btc.amount, '3974393');
  assert.equal(btc.pending, '0');
  const hbar = await balances.fetchNativeBalance('hedera', '7ccac88d96fac1e47147f2861483b9133b6a1c225b078299ce68f7c84d43d6c2', deps);
  assert.deepEqual(hbar.accountIds, ['0.0.3000003']);
  assert.equal(hbar.amount, '736933284932');
  const dot = await balances.fetchNativeBalance('polkadot', '1bobYxBPjZWRPbVo35aSwci1u5Zmq8P6J2jpa4kkudBZMqE', deps);
  assert.equal(dot.amount, '214853105505165134');
  assert.equal(typeof dot.details.reserved, 'string');
  assert.equal(dot.decimals, 10);
});

test('fetch: a Hedera account of another key is a wrong answer, never our account', async () => {
  const answer = (key, extra = {}) => JSON.stringify({ accounts: [{ account: '0.0.666', deleted: false, balance: { balance: 5 }, key, ...extra }], links: { next: null } });
  const wrong = [
    { _type: 'ED25519', key: 'ee'.repeat(32) }, { _type: 'ECDSA_SECP256K1', key: HEDERA_KEY }, { _type: 'ProtobufEncoded', key: `2a22${HEDERA_KEY}` },
    { _type: 'ED25519' }, null, undefined
  ];
  for (const key of wrong) {
    balances.resetBalanceState();
    const { calls, deps } = fakeDeps(() => [200, answer(key)]);
    await assert.rejects(balances.fetchNativeBalance('hedera', HEDERA_KEY, deps), /Hedera: no endpoint answered/, JSON.stringify(key));
    assert.equal(calls.length, 2, 'the second mirror is asked too');
  }
  balances.resetBalanceState();
  const { deps } = fakeDeps((url) => [200, url.includes('mainnet-public') ? answer(wrong[0]) : answer({ _type: 'ED25519', key: HEDERA_KEY.toUpperCase() }, { account: '0.0.777' })]);
  assert.deepEqual((await balances.fetchNativeBalance('hedera', HEDERA_KEY, deps)).accountIds, ['0.0.777']);
});

test('fetch: calls to one host are spaced, and an answer is reused for 30 s', async () => {
  balances.resetBalanceState();
  const { calls, slept, deps } = fakeDeps(() => [200, '{"ok":true,"result":"5"}']);
  await Promise.all([
    balances.fetchNativeBalance('ton', 'UQDgEMqToTacHic7SnvnPFmvceG5auFkCcAw0mSCvzvKUaT4', deps),
    balances.fetchNativeBalance('ton', 'UQDYW_1eScJVxtitoBRksvoV9cCYo4uKGWLVNIHB1JqRRyQx', deps)
  ]);
  assert.equal(calls.length, 2);
  assert.ok(slept.some((ms) => ms >= 1100), `toncenter spacing: ${slept}`);
  await balances.fetchNativeBalance('ton', 'UQDgEMqToTacHic7SnvnPFmvceG5auFkCcAw0mSCvzvKUaT4', deps);
  assert.equal(calls.length, 2);
});

test('the balance engine has no timers or background polling of its own', () => {
  const source = readFileSync('src/background/multichain/balances.ts', 'utf8') + readFileSync('src/background/multichain/index.ts', 'utf8');
  assert.ok(!/setInterval|chrome\.alarms|onStartup|onInstalled/.test(source));
  assert.ok(source.includes("if (!(await getMultichainSettings()).balancesOptIn) throw new Error('Balances on other networks are turned off')"));
  assert.ok(source.includes("if (!(await isDerivedAddress(chain, address))) throw new Error('Unknown address')"));
  assert.ok(!/console\./.test(source));
});
