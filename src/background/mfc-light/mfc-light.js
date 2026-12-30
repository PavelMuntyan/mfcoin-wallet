// Checks MFCoin 2.0 balances and payments in the browser, without trusting the node.
//
// All checks are in mfc_light_web.wasm. This file only carries text between it and a node.

/**
 * Tried in order. Replace or extend: any archive node, by https or wss. A page of another site can use https only if the
 * node sends CORS headers. wss works without them.
 */
export const NODES = {
  mainnet: ["https://mf.life/mainnet-ws"],
  testnet: ["https://mf.life/ws"],
};

// The limits of the module, so that nothing is loaded that it would refuse.
const MAX_REPLY = 2 << 20;
/** For all replies of one node together. */
const MAX_REPLIES = 8 << 20;

/** Milliseconds. An HTTP request for which nothing has arrived in this time is sent once more, over a new connection. */
const PATIENCE = 6_000;

/** `kind`: request, rpc, malformed, finality, proof, runtime, stale or fork. */
export class LightError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "LightError";
    this.kind = kind;
  }
}

/** Latest final block. */
export const head = (options) => ask({ command: "head" }, options);

/** Balances of one address or a list, in MFC or, with `options.token`, in a token. */
export const balance = (addresses, options = {}) =>
  ask({ command: "balance", items: [addresses].flat(), token: options.token }, options);

/** Balances in MFC and in all these tokens (numbers), proven together from one block: `{mfc, tokens}`. */
export const balances = (addresses, tokens, options) =>
  ask({ command: "balances", items: [addresses].flat(), tokens }, options);

/** What an address received in a block. An empty list is proven too. Only `kind` transfer and approved are payments. */
export const payment = (address, block, options) => ask({ command: "payment", items: [address], block }, options);

/**
 * Looks for payments: `{amount, token, blocks}`, the amount in base units as text, the last 14,400 blocks (a day) if nothing is
 * said. Every payment found is proven. That there are no others is not: a node can hide one.
 */
export const find = (address, { amount, blocks, token, ...options } = {}) =>
  ask({ command: "find", items: [address], amount, blocks, token }, options);

/** A raw storage value. */
export const storage = (key, options) => ask({ command: "storage", items: [key] }, options);

let compiled;

/** Loads the module early, or from another place: a URL or the bytes. */
export function load(source = new URL("mfc_light_web.wasm", import.meta.url)) {
  const bytes = async () => {
    if (!(source instanceof URL || typeof source === "string")) return source;
    const response = await fetch(source);
    if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`);
    return response.arrayBuffer();
  };
  const loading = bytes().then((it) => WebAssembly.compile(it));
  compiled = loading;
  // A failed download must not stay for ever.
  loading.catch(() => compiled === loading && (compiled = undefined));
  return loading;
}

async function ask(request, options = {}) {
  const { network, checkpoint, maxAge, next, layouts, nodes, timeout = 60_000, signal, send } = options;
  const module = await (compiled ?? load());
  const input = { request: { ...request, network, checkpoint, maxAge, next, layouts } };
  let failure = new LightError("rpc", "no node to ask");
  for (let index = 0, count = 1; index < count; index++) {
    signal?.throwIfAborted();
    const step = open(module);
    let output = step(input);
    const urls = nodes ?? NODES[output.network] ?? [];
    count = urls.length;
    if (output.send && !count) break;

    // One limit for all requests to one node, so that it cannot keep the caller for ever.
    const stop = new AbortController();
    const abort = () => stop.abort();
    const timer = setTimeout(abort, timeout);
    signal?.addEventListener("abort", abort);
    let room = MAX_REPLIES;
    const connect = () => send ?? (/^wss?:/i.test(urls[index]) ? dial(urls[index], stop.signal) : post);
    let carry = connect();
    const reply = async (body) => {
      if (room < 0) return null;
      const used = carry;
      // Only the own way over HTTP shows whether a reply is on its way. A WebSocket hands over whole messages: a slow
      // link cannot be told from a lost reply there, and asking again would make it slower.
      const text = await insist(body, stop.signal, used === post, (again, heard) => {
        // One new connection for everything that waits on the old one, and for all that follows.
        if (again && carry === used) carry = connect();
        return carry(urls[index], body, stop.signal, heard);
      });
      room -= text.length;
      return room < 0 ? null : text;
    };
    try {
      while (output.send) {
        const replies = output.send.map((body) => reply(body).catch(() => null));
        const received = await Promise.race([Promise.all(replies), aborted(stop.signal)]);
        if (!received) {
          signal?.throwIfAborted();
          output = { error: { kind: "rpc", message: "time limit reached" } };
          break;
        }
        output = step({ replies: received });
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      stop.abort();
    }
    if (output.answer) return { ...output.answer, node: urls[index] };
    const { kind, message } = output.error;
    failure = new LightError(kind, kind !== "request" ? `${urls[index]}: ${message}` : message);
    // Another node cannot repair a wrong request, and must not hide a second history.
    if (kind === "request" || kind === "fork") break;
  }
  throw failure;
}

/**
 * Asks, and once more if the connection breaks or, with `watch`, nothing arrives for a while. The first answer counts,
 * also a late one to the first question. Asking twice does no harm: questions change nothing.
 */
function insist(body, signal, watch, ask) {
  return new Promise((resolve, reject) => {
    let open = 0;
    let repeated = false;
    let timer;
    // When something arrived last, or a question was sent.
    let last = performance.now();
    const heard = () => (last = performance.now());
    const end = (settle, value) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      settle(value);
    };
    const stop = () => end(reject, new Error("stopped"));
    const attempt = async () => {
      open++;
      try {
        end(resolve, await ask(repeated, heard));
      } catch (error) {
        open--;
        // A refusal would be the same again.
        if (!repeated && !error?.refused && !signal.aborted) repeat();
        else if (!open) end(reject, error);
      }
    };
    const repeat = () => {
      if (repeated) return;
      repeated = true;
      heard();
      attempt();
    };
    signal.addEventListener("abort", stop);
    const check = () => {
      if (performance.now() - last >= PATIENCE) {
        if (!repeated) repeat();
        // A silent batch is given up after its repetition: its requests can still be sent one by one.
        else if (body.startsWith("[")) return stop();
        else return;
      }
      timer = setTimeout(check, last + PATIENCE - performance.now() + 1);
    };
    attempt();
    if (watch) check();
  });
}

const aborted = (signal) =>
  new Promise((resolve) => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve())));

/** A new instance of the module, as a function from JSON to JSON. */
function open(module) {
  const { memory, input, output, step } = new WebAssembly.Instance(module, {}).exports;
  return (message) => {
    // The clock of this moment, so that a slow node cannot make an old block look recent.
    const bytes = new TextEncoder().encode(JSON.stringify({ ...message, nowMs: Date.now() }));
    let length;
    try {
      const place = input(bytes.length);
      new Uint8Array(memory.buffer, place, bytes.length).set(bytes);
      length = step();
    } catch (error) {
      // The module stopped, for example for lack of memory. This instance is not used again.
      return { error: { kind: "malformed", message: `the reply could not be processed (${error.message})` } };
    }
    return JSON.parse(new TextDecoder().decode(new Uint8Array(memory.buffer, output(), length)));
  };
}

async function post(url, body, signal, heard) {
  const headers = { "content-type": "application/json" };
  // A node must not send the page to another address.
  const response = await fetch(url, { method: "POST", headers, body, signal, credentials: "omit", redirect: "error" });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { refused: true });
  heard?.();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    heard?.();
    text += decoder.decode(value, { stream: true });
    if (text.length > MAX_REPLY) {
      await reader.cancel();
      return text; // The module sees that it is too long, and does without this reply if it can.
    }
  }
}

/** More than the module puts into one body. */
const IDS = 1000;

/** One WebSocket for all requests to one node, closed together with the signal. */
function dial(url, signal) {
  const waiting = new Map();
  let count = 0;
  let opened;

  const open = () =>
    new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      signal.addEventListener("abort", () => socket.close());
      socket.onopen = () => resolve(socket);
      socket.onclose = () => {
        const error = new Error("the connection was closed");
        // Without effect if it was open before. If not, nobody is there, and a second attempt would only be the same.
        reject(Object.assign(new Error(error.message), { refused: true }));
        for (const one of waiting.values()) one.reject(error);
        waiting.clear();
      };
      socket.onmessage = ({ data }) => {
        try {
          if (data.length > MAX_REPLY) {
            // Too long to read, but its number is at the start or, for a node of another kind, unknown.
            let number = Math.floor(/^\[?\{"jsonrpc":"2\.0","id":(\d+)/.exec(data.slice(0, 60))?.[1] / IDS);
            if (!waiting.has(number)) [number] = waiting.keys();
            waiting.get(number)?.resolve(data.slice(0, MAX_REPLY + 1));
            waiting.delete(number);
            return;
          }
          const reply = JSON.parse(data);
          const answers = [reply].flat();
          // Replies come in any order. A refusal may be without a number: then it is for the oldest request.
          let number = Math.floor(answers.find((it) => Number.isInteger(it?.id))?.id / IDS);
          if (!waiting.has(number)) [number] = waiting.keys();
          for (const it of answers) if (Number.isInteger(it?.id)) it.id -= number * IDS;
          waiting.get(number)?.resolve(JSON.stringify(reply));
          waiting.delete(number);
        } catch {
          socket.close();
        }
      };
    });

  return async (_, body) => {
    const socket = await (opened ??= open());
    if (socket.readyState !== WebSocket.OPEN) throw new Error("the connection was closed");
    const number = ++count;
    const calls = JSON.parse(body);
    // Every body counts its calls from 0 or 1, but here they share one connection.
    for (const call of [calls].flat()) call.id += number * IDS;
    return new Promise((resolve, reject) => {
      waiting.set(number, { resolve, reject });
      socket.send(JSON.stringify(calls));
    });
  };
}
