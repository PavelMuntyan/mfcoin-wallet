export type Kind = "request" | "rpc" | "malformed" | "finality" | "proof" | "runtime" | "stale" | "fork";

/** The message may repeat words of the node: show it as text, not as HTML. */
export class LightError extends Error {
  kind: Kind;
}

export interface Options {
  /** Default: from the address, otherwise mainnet. */
  network?: "mainnet" | "testnet";
  /** Node addresses (https, http, wss or ws), tried in order. Default: NODES. */
  nodes?: string[];
  /** Start from `0xHASH:SET` instead of the built-in block, such as `next.checkpoint` of an earlier answer. */
  checkpoint?: string;
  /** Also prove a checkpoint for the next request. */
  next?: boolean;
  /**
   * Event layouts of runtimes this version does not know, for `payment`: contents of the files made by
   * tools/event-layout. They need the same trust as this module. Never take them from a node.
   */
  layouts?: object[];
  /** Refuse a latest block older than this many seconds. Default 600. */
  maxAge?: number;
  /** Milliseconds for all requests to one node. Default 60000. */
  timeout?: number;
  signal?: AbortSignal;
  /**
   * Own transport: sends a JSON-RPC body and resolves to the text of the reply. The same body is sent once more after
   * an error, unless the error has `refused: true`.
   */
  send?: (url: string, body: string, signal: AbortSignal) => Promise<string>;
}

/** Amounts are whole numbers of base units as text: 1 MFC is "1000000000000". */
export interface Answer<Result> {
  node: string;
  block: number;
  hash: string;
  stateRoot: string;
  timeMs: number;
  setId: number;
  validators: number;
  signedWeight: number;
  neededWeight: number;
  next?: { checkpoint: string } | { problem: string };
  /** What it took: requests to the node (at most 10000) and bytes of its replies (at most 8 MB). */
  requests: number;
  bytes: number;
  result: Result;
}

/** Chosen by the creator of the token: prove nothing, and must be escaped before showing. */
export interface About {
  name: string;
  symbol: string;
  decimals: number;
}

export interface Balance {
  address: string;
  nonce: number;
  free: string;
  reserved: string;
  frozen: string;
}

export interface TokenBalance {
  address: string;
  token: number;
  about: About | null;
  balance: string;
  /** null: no account. Frozen: cannot send. Blocked: cannot send or receive. */
  status: "liquid" | "frozen" | "blocked" | null;
}

export interface Payment {
  block: number;
  hash: string;
  timeMs: number;
  transfers: {
    /**
     * Only `transfer` and `approved` (sent by another account with the permission of the owner) are payments.
     * `issued`: new units of a token, made by its issuer. `deposit`: MFC from the runtime. Without `extrinsic` it is a
     * reward, with it a reward or a returned part of a fee.
     */
    kind: "transfer" | "approved" | "issued" | "deposit";
    /** null for `issued` and `deposit`: nobody sent them. */
    from: string | null;
    amount: string;
    /** null: MFC. */
    token: number | null;
    about: About | null;
    extrinsic: number | null;
  }[];
}

export interface Found {
  /** The search looked at the blocks after `from`, up to `to`. It ends early after 20 blocks with a payment or 200 changes. */
  from: number;
  to: number;
  /** Proven, the newest first. An empty list is NOT proven: a node can hide a payment. */
  blocks: Payment[];
  /** Blocks too long to be read. A payment can be in them. */
  unread: number[];
  /** The balance changes very often: where it grew by less than the amount, nobody has looked. */
  skipped: boolean;
  /**
   * At some compared blocks the address had no account. The chain removes an account that is emptied, so a payment that
   * was sent on completely can be missing here, also with an honest node. Tell this to the user if nothing was found.
   */
  noAccount: boolean;
}

export const NODES: { mainnet: string[]; testnet: string[] };
export function load(source?: URL | string | BufferSource): Promise<WebAssembly.Module>;
export function head(options?: Options): Promise<Answer<null>>;
export function balance(addresses: string | string[], options: Options & { token: number }): Promise<Answer<TokenBalance[]>>;
export function balance(addresses: string | string[], options?: Options): Promise<Answer<Balance[]>>;
export function balances(
  addresses: string | string[],
  tokens: number[],
  options?: Options,
): Promise<Answer<{ mfc: Balance[]; tokens: TokenBalance[] }>>;
export function payment(address: string, block: number, options?: Options): Promise<Answer<Payment>>;
export function find(
  address: string,
  options?: Options & { amount?: string; token?: number; blocks?: number },
): Promise<Answer<Found>>;
export function storage(key: string, options?: Options): Promise<Answer<string | null>>;
