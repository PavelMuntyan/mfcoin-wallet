export interface BalanceView {
  free: string;
  existentialDeposit: string;
  /** The node's newest block right after it gave the balance: that block already contains it. */
  block?: number;
}

export type ProvenBalanceView =
  | { status: 'proven'; free: string; block: number }
  /** `update`: the validators changed in a way this release cannot follow; a newer wallet is needed. */
  | { status: 'unproven'; reason: string; update?: boolean }
  | { status: 'alarm' }
  | { status: 'unavailable' };

/** Decimals and symbol come from the chain too: with other decimals the same balance is another amount. */
export type ProvenAssetView =
  | { status: 'proven'; balance: string; decimals: number; symbol: string; block: number }
  | Exclude<ProvenBalanceView, { status: 'proven' }>;

/** Nobody holds the key of the all-zero account: MFC sent there is destroyed for good. */
export const ZERO_ACCOUNT = `0x${'00'.repeat(32)}`;
export const isBurn = (accountId: string | null | undefined): boolean => accountId?.toLowerCase() === ZERO_ACCOUNT;
export const BURN_WORD = 'BURN';

/** A review signs once, for the account and the network it was made for. */
export interface ReviewStamp {
  reviewId: string;
  /** Account ID (hex) of the account that pays. */
  sender: string;
  genesis: string;
}
export const REVIEW_OVER = 'This review was already used or has expired. Check History first, then review the payment again';

/** What the user typed on the burn review, with that review and its amount. Without it the wallet page sends nothing to the zero account. */
export interface BurnConfirmation {
  word: string;
  amount: string;
  reviewId: string;
}

export interface TransferPreview {
  /** The recipient is the zero account: the MFC is destroyed. */
  burn?: true;
  /** Account ID (hex) of the recipient the preview was made for. */
  recipient: string;
  amount: string;
  fee: string;
  total: string;
  free: string;
  remaining: string;
}

export type TransferStatus = 'pending' | 'finalized' | 'failed' | 'dropped';
export type AssetTransferStatus = TransferStatus | 'metadataRequired';

export interface TransferResult extends TransferPreview {
  hash: string;
  blockHash: string | null;
  status: TransferStatus;
  error?: string;
}

/** A signed transaction that a node did not accept. Another node may still include it, so its blocks are checked. */
export interface RefusedCheck {
  /** `notSent`: only the first of two transactions was included. */
  state: 'checking' | 'notIncluded' | 'included' | 'failed' | 'notSent';
  /** What the node said, in short. */
  answer: string;
  hint?: string;
  /** The RPC endpoint that refused: the last check goes through another one. */
  endpoint?: string;
  /** The user closed the final card. */
  closed?: boolean;
  /** Batch sends: the rows as they were signed. */
  rows?: Array<{ address: string; accountId: string; amount: string }>;
  rowStatus?: MultisendRowStatus[];
}

/** A refused transaction as the wallet shows it. */
export interface CheckView extends Omit<RefusedCheck, 'endpoint' | 'closed'> {
  kind: 'transfer' | 'multisend' | 'asset' | 'document' | 'certificate' | 'digital';
  hash: string;
  timestamp: number;
  checked: number;
  total: number;
  /** The blocks cannot be read now; the check goes on when they can. */
  offline: boolean;
  blockNumber?: number;
  error?: string;
  /** Account ID (hex). */
  recipient?: string | null;
  /** In base units of MFC, or of the asset if there is one. */
  amount: string;
  recipients?: number;
  operation?: AssetOperation;
  stage?: AssetHistoryEntry['stage'];
  assetId?: number;
  name?: string;
  symbol?: string;
  decimals?: number;
  /** The account signed something later, so this one is not offered again. */
  superseded?: boolean;
}

export interface HistoryEntry {
  id?: string;
  sender: string | null;
  recipient: string | null;
  amount: string;
  fee: string;
  hash: string;
  /** On a pending entry: the final block that has the transaction, while its result could not be read yet. */
  blockHash: string | null;
  blockNumber?: number;
  kind?: string;
  status: TransferStatus;
  timestamp: number;
  error?: string;
  /** The blocks that can include the transaction, both ends counted. */
  firstBlock?: number;
  expiresAfter?: number;
  lastCheckedNumber?: number;
  refused?: RefusedCheck;
  /** A signature or record requested by a site. */
  request?: 'document' | 'certificate' | 'digital';
  /** Batch sends (kind 'multisend'): number of recipients and the token, if not MFC. */
  recipients?: number;
  assetId?: number;
  assetAmount?: string;
  assetSymbol?: string;
  assetDecimals?: number;
}

/**
 * The money of this payment has moved: a transfer of the same transaction, from the same account, to the same recipient (any
 * recipient for a batch). The hash alone proves nothing: the Explorer also lists the fee, and a failed payment has one too.
 */
export function provesPayment(movement: HistoryEntry, { hash, sender, recipient, kind }: Pick<HistoryEntry, 'hash' | 'sender' | 'recipient' | 'kind'>): boolean {
  return movement.kind === 'transfer' && movement.hash === hash && movement.sender === sender && (kind === 'multisend' || movement.recipient === recipient);
}

export interface HistoryPage {
  balanceEvents: HistoryEntry[];
  nextCursor: string | null;
  previousCursor: string | null;
  hasOlder: boolean;
  hasNewer: boolean;
  source: 'explorer' | 'local';
}

export type HistoryDirection = 'before' | 'after';

export interface CommunityAsset {
  assetId: number;
  name: string;
  symbol: string;
  decimals: number;
  owner: string;
  ownerAddress: string;
  issuer?: string | null;
  issuerAddress?: string | null;
  admin: string;
  adminAddress?: string;
  supply: string;
  minBalance: string;
  destroyed: boolean;
  balance?: string;
}

export interface AssetBalances {
  assets: CommunityAsset[];
  supported: boolean;
  truncated: boolean;
}

export type AssetOperation = 'create' | 'transfer' | 'mint' | 'burn' | 'destroy' | 'lockMint' | 'projectMetadata' | 'freeze' | 'thaw';

export interface AssetOperationInput {
  operation: AssetOperation;
  assetId?: string;
  amount?: string;
  recipient?: string;
  name?: string;
  symbol?: string;
  decimals?: number;
  logoMime?: string;
  logoData?: string;
  website?: string;
  xHandle?: string;
}

export interface AssetPreview {
  operation: AssetOperation;
  assetId: number;
  amount: string;
  fee: string;
  nativeTotal: string;
  remaining: string;
  name: string;
  symbol: string;
  decimals: number;
  /** Roles that stay as they are when additional mint is turned off. */
  admin?: string;
  freezer?: string;
  recipient?: string;
  zeroTouchRequired?: boolean;
  recipientTouchRequired?: boolean;
  projectMetadataSupported?: boolean;
  logoMime?: string;
  logoData?: string;
  website?: string;
  xHandle?: string;
}

export interface AssetResult {
  operation: AssetOperation;
  assetId: number;
  historyId?: string;
  hash: string;
  blockHash: string | null;
  status: AssetTransferStatus;
  fee: string;
  stage: 'create' | 'metadata' | 'operation';
  error?: string;
}

export interface AssetHistoryEntry {
  id?: string;
  walletId?: string;
  accountId: string;
  operation: AssetOperation;
  kind?: string;
  stage: 'create' | 'metadata' | 'operation';
  assetId: number;
  recipient?: string;
  amount?: string;
  name?: string;
  symbol?: string;
  decimals?: number;
  fee: string;
  maxFee: string;
  previousFee?: string;
  hash: string;
  createHash?: string;
  /** The first of two transactions, which only opens the recipient's token balance: the operation itself comes after it. */
  preparatory?: boolean;
  /** On a pending entry: the final block that has the transaction, while its result could not be read yet. */
  blockHash: string | null;
  blockNumber?: number;
  status: AssetTransferStatus;
  timestamp: number;
  error?: string;
  /** The blocks that can include the transaction, both ends counted. */
  firstBlock?: number;
  expiresAfter?: number;
  lastCheckedNumber?: number;
  refused?: RefusedCheck;
}

export interface AssetHistoryPage {
  assetEvents: AssetHistoryEntry[];
  nextCursor: string | null;
  previousCursor: string | null;
  hasOlder: boolean;
  hasNewer: boolean;
  source: 'explorer' | 'local';
}

export interface MultisendPreviewRow {
  address: string;
  accountId: string;
  amount: string;
  /** Recipient has no MFC account yet (MFC batches: it is opened by this payment). */
  newAccount?: boolean;
}

export interface MultisendPreview {
  /** null = MFC. */
  assetId: number | null;
  symbol: string;
  decimals: number;
  count: number;
  /** Sum of all rows in the batch asset's base units. */
  total: string;
  fee: string;
  /** MFC leaving the account: total + fee for MFC batches, fee for token batches. */
  nativeTotal: string;
  free: string;
  remaining: string;
  tokenBalance?: string;
  tokenRemaining?: string;
  encodedLength: number;
  weight: string;
  rows: MultisendPreviewRow[];
  warnings: string[];
}

export type MultisendRowStatus = 'paid' | 'notPaid' | 'unknown';

export interface MultisendResult extends MultisendPreview {
  hash: string;
  blockHash: string | null;
  status: TransferStatus;
  error?: string;
  itemsCompleted: number;
  rowStatus: MultisendRowStatus[];
}

export interface MultisendRequestInput {
  assetId: number | null;
  rows: Array<{ address: string; amount: string; asset?: string; line?: number }>;
}

export type ChainRequest =
  | { type: 'chain.balance'; request: { accountId: string } }
  | { type: 'chain.accountBalances'; request: Record<string, never> }
  | { type: 'chain.provenBalance'; request: { accountId: string } }
  | { type: 'chain.provenAssets'; request: { accountId: string; assetIds: number[] } }
  | { type: 'chain.allowOnePayment'; request: Record<string, never> }
  | { type: 'chain.preview'; request: { sender: string; recipient: string; amount: string } }
  /** The review was left: nothing can be signed with it any more. */
  | { type: 'chain.dropReview'; request: { reviewId: string } }
  | { type: 'chain.maxTransfer'; request: { sender: string } }
  | { type: 'chain.transfer'; request: { accountId: string; recipient: string; amount: string; maxFee: string; confirmedPreview: TransferPreview & ReviewStamp; burn?: BurnConfirmation; password: string } }
  | { type: 'chain.history'; request: { accountId: string; direction?: HistoryDirection; cursor?: string } }
  | { type: 'chain.checks'; request: { accountId: string } }
  | { type: 'chain.closeCheck'; request: { accountId: string; hash: string } }
  | { type: 'chain.assets'; request: { accountId: string } }
  | { type: 'chain.assetPreview'; request: { sender: string; input: AssetOperationInput } }
  | { type: 'chain.assetSubmit'; request: { accountId: string; input: AssetOperationInput; maxFee: string; confirmedPreview: AssetPreview & ReviewStamp; burn?: BurnConfirmation; password: string } }
  | { type: 'chain.assetMetadataPreview'; request: { accountId: string; historyId: string } }
  | { type: 'chain.assetMetadataSubmit'; request: { accountId: string; historyId: string; maxFee: string; confirmedPreview: AssetPreview & ReviewStamp; password: string } }
  | { type: 'chain.assetHistory'; request: { accountId: string; direction?: HistoryDirection; cursor?: string } }
  | { type: 'chain.digitalAssets'; request: { accountId: string; cursor?: string } }
  | { type: 'chain.multisendPreview'; request: { sender: string; input: MultisendRequestInput } }
  | { type: 'chain.multisendSubmit'; request: { accountId: string; input: MultisendRequestInput; maxFee: string; confirmedPreview: MultisendPreview & ReviewStamp; password: string } };

export type ChainResponse<T> = { ok: true; data: T } | { ok: false; error: string };
