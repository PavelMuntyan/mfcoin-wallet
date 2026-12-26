import type { Answer, Balance, Payment, TokenBalance } from "./mfc-light.js";

export type Network = "mainnet" | "testnet";
export const NETWORKS: Record<Network, { genesis: string; start: string; nodes: string[]; layouts: object[] }>;
export function sameHash(a: unknown, b: unknown): boolean;
export function alarm(network: Network): Promise<string | undefined>;
export function clearAlarm(network: Network): Promise<void>;
export function provenBalance(network: Network, address: string): Promise<Answer<Balance[]>>;
export function provenToken(network: Network, address: string, token: number): Promise<Answer<TokenBalance[]>>;
export function provenBalances(
  network: Network,
  address: string,
  tokens: number[],
): Promise<Answer<{ mfc: Balance[]; tokens: TokenBalance[] }>>;
export function provenPayment(network: Network, address: string, block: number): Promise<Answer<Payment>>;
export function provenHead(network: Network): Promise<Answer<null>>;
