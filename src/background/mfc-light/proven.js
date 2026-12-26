// What a wallet needs from mfc-light: proven answers, the last proven block kept between starts,
// several nodes, the pinned genesis, and an alarm that stays. Copy this file into the wallet.
import { LightError, balance, balances, head, payment, storage } from "./mfc-light.js";

/**
 * Part of the wallet release, never loaded at run time: whoever can change `start` or `layouts` decides what
 * is "proven". After a change of the validator set, release the wallet with a newer `start`
 * (`0xHASH:SET` from the release manifest of mfcoin-2). `nodes` may be set to the address the wallet was built with:
 * answers are proven, whoever gives them. It must be an archive node.
 */
export const NETWORKS = {
  // wss, not https: the node sends no CORS headers, and with https the extension would need `host_permissions`.
  mainnet: {
    genesis: "0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e",
    start: "0x4df1e21eb8e45045d4cf72420b6780f0fa052a9685142dd7531c268205875d1d:0",
    nodes: ["wss://mf.life/mainnet-ws"],
    layouts: [],
  },
  testnet: {
    genesis: "0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a",
    start: "0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a:0",
    nodes: ["wss://mf.life/ws"],
    layouts: [],
  },
};

/** System.BlockHash of block 0. The chain keeps it for ever. */
const GENESIS_KEY = "0x26aa394eea5630e07c48ae0c9558cef7a44704b568d21667356a5a050c118746b4def25cfda6ef3a00000000";

/** The same hash, in capital letters or not. Two values that are no hashes are never the same. */
export const sameHash = (a, b) =>
  [a, b].every((hash) => typeof hash === "string" && /^0x[0-9a-f]{64}$/i.test(hash)) && a.toLowerCase() === b.toLowerCase();

/** For each node. Chrome may stop a service worker that waits for 30 s, and no other node is asked then. */
const TIMEOUT = 20_000;

// A new `start` begins a new record, so an old one cannot get in the way of a new release.
const place = (network) => `mfc-light.${network}.${NETWORKS[network].start}`;
// The alarm has its own record, so that nothing else can write over it.
const alarmPlace = (network) => `${place(network)}.alarm`;
// Also here, for the case that the storage does not accept it.
const alarms = {};

// With callbacks and one key at a time, because the web version of the wallet has only that.
const store = (method, ...values) =>
  new Promise((resolve, reject) =>
    chrome.storage.local[method](...values, (found) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(found);
    }),
  );
const load = async (key) => (await store("get", key))[key];

async function read(network) {
  const { genesis, checkpoint } = (await load(place(network))) ?? {};
  return {
    genesis,
    // A damaged record is as good as none: the start of the release is always there.
    checkpoint: /^0x[0-9a-f]{64}:\d+$/.test(checkpoint) ? checkpoint : NETWORKS[network].start,
    alarm: alarms[network] ?? (await load(alarmPlace(network))),
  };
}

/** An answer is proven even if it cannot be saved. The next one then only takes longer. */
const save = (key, value) =>
  store("set", { [key]: value }).catch((error) => console.warn("mfc-light: not saved", error));

// The node that answered last is asked first, so that a silent one costs time only once.
const answered = {};
const inOrder = (network) => {
  const { nodes } = NETWORKS[network];
  const first = answered[network];
  return nodes.includes(first) ? [first, ...nodes.filter((node) => node !== first)] : nodes;
};

/** The alarm of this network, or nothing. Ask before the wallet signs anything. */
export const alarm = async (network) => (await read(network)).alarm;

// One question at a time for each network, so that a slow answer cannot put an older block over a newer one.
const queues = {};
const inTurn = (network, run) => (queues[network] = (queues[network] ?? Promise.resolve()).catch(() => {}).then(run));

function proven(network, question) {
  if (!Object.hasOwn(NETWORKS, network)) return Promise.reject(new LightError("request", "unknown network"));
  return inTurn(network, async () => {
    const { layouts, genesis } = NETWORKS[network];
    const saved = await read(network);
    // Two proven histories: no more answers until a person has looked at it.
    if (saved.alarm !== undefined) throw new LightError("fork", String(saved.alarm));
    const options = { network, layouts, checkpoint: saved.checkpoint, timeout: TIMEOUT };
    try {
      if (!sameHash(saved.genesis, genesis)) {
        // Once: the start of this release belongs to the pinned network.
        const first = await storage(GENESIS_KEY, { ...options, nodes: inOrder(network), next: true });
        if (!sameHash(first.result, genesis)) throw new LightError("proof", "the start belongs to another network");
        answered[network] = first.node;
        // The way from the start to this block is proven now. The question need not go it again.
        options.checkpoint = first.next?.checkpoint ?? options.checkpoint;
      }
      const answer = await question({ ...options, nodes: inOrder(network), next: true });
      answered[network] = answer.node;
      // Without `checkpoint` a validator change is under way. The older one stays good.
      await save(place(network), { genesis, checkpoint: answer.next?.checkpoint ?? options.checkpoint });
      return answer;
    } catch (error) {
      if (error.kind === "fork") {
        alarms[network] = error.message;
        await save(alarmPlace(network), error.message);
      }
      throw error;
    }
  });
}

/** `result[0]`: `{address, nonce, free, reserved, frozen}` in base units, as text. */
export const provenBalance = (network, address) => proven(network, (options) => balance(address, options));
/** `result[0].balance`: base units of the token, as text. */
export const provenToken = (network, address, token) => proven(network, (options) => balance(address, { ...options, token }));
/** MFC and all these tokens from one block, with one proof of that block: `result.mfc[0]`, `result.tokens` in the order asked. */
export const provenBalances = (network, address, tokens) => proven(network, (options) => balances(address, tokens, options));
/**
 * `result.transfers`: everything the address received in this block. An empty list is proven too.
 * Show only those with `kind` transfer or approved as payments.
 */
export const provenPayment = (network, address, block) => proven(network, (options) => payment(address, block, options));
export const provenHead = (network) => proven(network, (options) => head(options));

/** Only after a person has looked at the alarm. The next answer starts from the release again. */
export const clearAlarm = (network) =>
  inTurn(network, async () => {
    await store("remove", place(network));
    await store("remove", alarmPlace(network));
    delete alarms[network];
  });
